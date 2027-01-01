// The field surface, read from the engine's own closed schemas.
//
// The studio does not carry a hand-written list of what a network may say: it
// derives the form from `spec/network.schema.json` (served by the engine as
// `spec://network.schema.json`) and `spec/neuron.schema.json`. A field added
// to the schemas appears in the studio the next time the page loads; a field
// the schema does not name has no control and the engine's `check` refuses it.

export type FieldType =
  | "const"
  | "boolean"
  | "integer"
  | "number"
  | "string"
  | "multiline"
  | "string-list"
  | "number-triple"
  | "units"
  | "object"
  | "string-or-object";

export interface FieldSpec {
  key: string;
  type: FieldType;
  required: boolean;
  /** The const value, for a `const: true` flag (`source`, `human`, `each`, `effect`). */
  const?: unknown;
  description?: string;
  min?: number;
  max?: number;
  pattern?: string;
  /** `object`, and the object form of `string-or-object`: its own fields, in schema order. */
  fields?: FieldSpec[];
  /** `units`: the number every member must be. */
  member?: { type: "integer" | "number"; min?: number; max?: number };
}

export interface KindSpec {
  /** The discriminator's key: `source`, `run`, `serve`, `http`, `human`, `network`, `neuron`. */
  kind: string;
  /** What the studio calls it. */
  label: string;
  fields: FieldSpec[];
}

type Schema = Record<string, any>;

/** A `$ref` resolved inside its own document, and every `allOf` merged. */
export function resolve(root: Schema, node: Schema | undefined, seen: Set<string> = new Set()): Schema {
  if (!node) return {};
  let out: Schema = { ...node };
  if (typeof node.$ref === "string") {
    const ref = node.$ref as string;
    if (seen.has(ref)) return out;
    const next = new Set(seen).add(ref);
    const target = ref.startsWith("#/") ? ref.slice(2).split("/").reduce<any>((acc, k) => acc?.[k], root) : undefined;
    out = { ...resolve(root, target, next), ...out };
    delete out.$ref;
  }
  if (Array.isArray(node.allOf)) {
    let merged: Schema = {};
    for (const part of node.allOf) merged = { ...merged, ...resolve(root, part, seen) };
    out = { ...merged, ...out };
    delete out.allOf;
  }
  return out;
}

function typeOf(node: Schema): FieldType | null {
  if (node.const !== undefined) return typeof node.const === "boolean" ? "boolean" : "const";
  if (node.type === "string") return typeof node.maxLength === "number" && node.maxLength > 300 ? "multiline" : "string";
  if (node.type === "integer") return "integer";
  if (node.type === "number") return "number";
  if (node.type === "array") {
    const items = node.items ?? {};
    if (items.type === "number" || items.type === "integer") return "number-triple";
    return "string-list";
  }
  if (node.type === "object") {
    // Named units (budget, cost): every member a number, names free.
    if (node.propertyNames && node.additionalProperties && node.properties === undefined) return "units";
    return "object";
  }
  if (node.uniqueItems && Array.isArray(node.items)) return "string-list";
  return null;
}

/** A `oneOf` of one plain string and one object: `network` is a file, or a team (decision 0049). */
function eitherOf(root: Schema, node: Schema): { string: Schema; object: Schema } | null {
  if (!Array.isArray(node.oneOf) || node.oneOf.length !== 2) return null;
  const parts: Schema[] = node.oneOf.map((part: Schema) => resolve(root, part));
  const string = parts.find((p) => p.type === "string");
  const object = parts.find((p) => p.type === "object" && p.properties);
  return string && object ? { string, object } : null;
}

function fieldOf(key: string, root: Schema, node: Schema | undefined, required: boolean): FieldSpec | null {
  let r = resolve(root, node);
  let type = typeOf(r);
  const either = type ? null : eitherOf(root, r);
  if (either) {
    // The string's own constraints, the object's fields, the property's prose.
    r = { ...either.string, description: r.description, properties: either.object.properties, required: either.object.required };
    type = "string-or-object";
  }
  // A description is prose wherever it sits, whatever the schema's length cap.
  if (key === "description" && type === "string") type = "multiline";
  if (!type) return null;
  const spec: FieldSpec = { key, type, required };
  if (typeof r.description === "string") spec.description = r.description;
  if (typeof r.minimum === "number") spec.min = r.minimum;
  if (typeof r.maximum === "number") spec.max = r.maximum;
  if (typeof r.exclusiveMinimum === "number") spec.min = r.exclusiveMinimum;
  if (typeof r.pattern === "string") spec.pattern = r.pattern;
  if (r.const !== undefined) spec.const = r.const;
  if (type === "object" || type === "string-or-object") {
    const req: string[] = Array.isArray(r.required) ? r.required : [];
    spec.fields = Object.entries<Schema>(r.properties ?? {})
      .map(([k, v]) => fieldOf(k, root, v, req.includes(k)))
      .filter((f): f is FieldSpec => !!f);
  }
  if (type === "units") {
    const a = r.additionalProperties ?? {};
    spec.member = { type: a.type === "number" ? "number" : "integer", min: a.minimum, max: a.maximum };
  }
  if (type === "multiline" && typeof r.maxLength === "number") spec.max = r.maxLength;
  return spec;
}

/** `const 0` is the file's version, not a thing a person sets. */
function skippable(field: FieldSpec): boolean {
  return field.key === "$schema" || field.key === "version" || field.key === "neurons" || field.key === "links";
}

/** The network-level fields: name, description, entry, exit, budget, ground. */
export function networkFields(schema: Schema): FieldSpec[] {
  const required: string[] = Array.isArray(schema.required) ? schema.required : [];
  return Object.entries<Schema>(schema.properties ?? {})
    .filter(([k]) => !skippable({ key: k } as FieldSpec))
    .map(([k, v]) => fieldOf(k, schema, v, required.includes(k)))
    .filter((f): f is FieldSpec => !!f);
}

/** The neuron kinds a network file may hold, each with its own fields. */
export function neuronKinds(schema: Schema): KindSpec[] {
  const variants: Schema[] = schema.$defs?.neuron?.oneOf ?? [];
  const labels: Record<string, string> = {
    source: "source",
    run: "run (a program)",
    serve: "serve (a long-running program)",
    http: "http (an API)",
    human: "human (a person, on the desk)",
    network: "composed (a network inside)",
    neuron: "neuron file (a file of its own)",
  };
  return variants.map((variant) => {
    const required: string[] = variant.required ?? [];
    const fields = Object.entries<Schema>(variant.properties ?? {})
      .map(([k, v]) => fieldOf(k, schema, v, required.includes(k)))
      .filter((f): f is FieldSpec => !!f);
    const kind = fields.find((f) => required.includes(f.key) && f.key !== "id")?.key ?? "run";
    return { kind, label: labels[kind] ?? kind, fields };
  });
}

/** A neuron file's kinds (run, serve, http, human), minus its version. */
export function neuronFileKinds(schema: Schema): KindSpec[] {
  const variants: Schema[] = schema.oneOf ?? [];
  const labels: Record<string, string> = {
    run: "run (a program)",
    serve: "serve (a long-running program)",
    http: "http (an API)",
    human: "human (a person, on the desk)",
  };
  return variants.map((variant) => {
    const required: string[] = variant.required ?? [];
    const fields = Object.entries<Schema>(variant.properties ?? {})
      .filter(([k]) => k !== "version" && k !== "$schema")
      .map(([k, v]) => fieldOf(k, schema, v, required.includes(k)))
      .filter((f): f is FieldSpec => !!f);
    const kind = fields.find((f) => required.includes(f.key) && f.key !== "id")?.key ?? "run";
    return { kind, label: labels[kind] ?? kind, fields };
  });
}

/** The field that says which kind an object is (`source`, `run`, …). */
export function discriminator(kinds: KindSpec[]): string {
  return kinds[0]?.fields.find((f) => f.required && f.key !== "id")?.key ?? "run";
}

/** An empty object of one kind: the discriminator at its const value, the rest absent. */
export function blankOf(kinds: KindSpec[], kind: string, id: string): Record<string, unknown> {
  const spec = kinds.find((k) => k.kind === kind) ?? kinds[0];
  const out: Record<string, unknown> = {};
  if (spec.fields.some((f) => f.key === "id")) out.id = id;
  const disc = spec.fields.find((f) => f.required && f.key !== "id");
  if (disc) out[disc.key] = disc.type === "boolean" ? true : disc.type === "string-list" ? [] : "";
  return out;
}

/** A value that fits a field's type, for a field the form adds on request. */
export function emptyValue(field: FieldSpec): unknown {
  switch (field.type) {
    case "boolean":
      return field.const ?? true;
    case "integer":
    case "number":
      return field.min ?? 0;
    case "string":
    case "multiline":
    case "string-or-object":
      return "";
    case "string-list":
      return [];
    case "number-triple":
      return [0, 0, 0];
    case "units":
      return {};
    case "object":
      return {};
    default:
      return field.const ?? null;
  }
}

/** Whether a value is what a field's own constraints want (the engine decides the rest). */
export function fits(field: FieldSpec, value: unknown): boolean {
  if (value === undefined || value === null) return false;
  switch (field.type) {
    case "boolean":
      return value === (field.const ?? true);
    case "const":
      return value === field.const;
    case "integer":
      return Number.isInteger(value) && within(field, value as number);
    case "number":
      return typeof value === "number" && within(field, value);
    case "string":
    case "multiline": {
      if (typeof value !== "string") return false;
      if (field.pattern && !new RegExp(field.pattern).test(value)) return false;
      if (typeof field.max === "number" && value.length > field.max && field.type === "multiline") return false;
      return true;
    }
    case "string-list":
      return Array.isArray(value) && value.every((v) => typeof v === "string");
    case "number-triple":
      return Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === "number");
    case "units":
      return typeof value === "object" && !Array.isArray(value) && Object.values(value as object).every((v) => typeof v === "number");
    case "object":
      return typeof value === "object" && !Array.isArray(value);
    case "string-or-object":
      if (typeof value === "string") return !field.pattern || new RegExp(field.pattern).test(value);
      return typeof value === "object" && !Array.isArray(value);
    default:
      return true;
  }
}

function within(field: FieldSpec, n: number): boolean {
  if (typeof field.min === "number" && n < field.min) return false;
  if (typeof field.max === "number" && n > field.max) return false;
  return true;
}

/** The keys of an object in the order the schema declares them, unknown keys last. */
export function orderedKeys(specs: FieldSpec[], obj: Record<string, unknown>): string[] {
  const known = specs.map((f) => f.key).filter((k) => k in obj);
  const extra = Object.keys(obj).filter((k) => !known.includes(k) && k !== "$schema");
  return [...known, ...extra];
}

/** A file's text as the studio writes it: schema order, two spaces, a final newline. */
export function canonicalText(
  order: string[],
  obj: Record<string, unknown>,
  neuronOrder?: (n: Record<string, unknown>) => string[],
): string {
  const sorted: Record<string, unknown> = {};
  for (const key of order) {
    if (!(key in obj)) continue;
    const value = obj[key];
    sorted[key] = key === "neurons" && Array.isArray(value) && neuronOrder ? value.map((n) => orderObject(n as Record<string, unknown>, neuronOrder(n as Record<string, unknown>))) : value;
  }
  for (const key of Object.keys(obj)) if (!(key in sorted) && key !== "$schema") sorted[key] = obj[key];
  return JSON.stringify(sorted, null, 2) + "\n";
}

function orderObject(obj: Record<string, unknown>, order: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of order) if (key in obj) out[key] = obj[key];
  for (const key of Object.keys(obj)) if (!(key in out)) out[key] = obj[key];
  return out;
}
