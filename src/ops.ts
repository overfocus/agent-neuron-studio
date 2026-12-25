// What the studio does to a document between two keystrokes: every operation
// here is pure, and takes the same shapes the schemas describe.
//
// The engine is the judge of whether the result is a network (`check_network`),
// so nothing here rejects a value: it only keeps the document coherent (a link
// to a neuron that is gone, an entry that names nothing), and writes the file
// in the schema's own order.
import type { KindSpec } from "./schema.ts";

export type Doc = Record<string, unknown>;
export type NPath = (string | number)[];

export function parseJson(text: string): { ok: true; doc: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, doc: JSON.parse(text) as unknown };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export function getPath(obj: unknown, at: NPath): unknown {
  let cur: any = obj;
  for (const step of at) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = cur[step as never];
  }
  return cur;
}

export function setPath(obj: unknown, at: NPath, value: unknown): void {
  let cur: any = obj;
  for (let i = 0; i < at.length - 1; i++) {
    const step = at[i];
    if (cur[step as never] === undefined || typeof cur[step as never] !== "object") cur[step as never] = typeof at[i + 1] === "number" ? [] : {};
    cur = cur[step as never];
  }
  cur[at[at.length - 1] as never] = value;
}

export function unsetPath(obj: unknown, at: NPath): void {
  let cur: any = obj;
  for (let i = 0; i < at.length - 1; i++) {
    cur = cur?.[at[i] as never];
    if (cur === null || typeof cur !== "object") return;
  }
  const last = at[at.length - 1];
  if (Array.isArray(cur) && typeof last === "number") cur.splice(last, 1);
  else delete cur[last as never];
}

/** Every neuron entry, as objects, skipping anything the file holds that is not one. */
export function neuronsOf(doc: Doc): Doc[] {
  return Array.isArray(doc.neurons) ? (doc.neurons as Doc[]).filter((n) => n && typeof n === "object") : [];
}

export function linksOf(doc: Doc): { from: string; to: string }[] {
  return Array.isArray(doc.links) ? (doc.links as { from: string; to: string }[]).filter((l) => l && typeof l === "object") : [];
}

/** The discriminator key of an entry, from the kinds the schema names. */
export function kindOf(kinds: KindSpec[], entry: Doc): string {
  const discs = kinds.flatMap((k) => k.fields.filter((f) => f.required && f.key !== "id").map((f) => f.key));
  return discs.find((k) => k in entry) ?? discs[0] ?? "run";
}

export function uniqueId(doc: Doc, base: string): string {
  const taken = new Set(neuronsOf(doc).map((n) => n.id));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}${i}`)) return `${base}${i}`;
}

/** A fresh id from a kind: `human`, `human2`, … */
export function idFor(kinds: KindSpec[], doc: Doc, kind: string): string {
  return uniqueId(doc, kind === "network" ? "composed" : kind === "neuron" ? "neuron" : kind);
}

export function addNeuron(doc: Doc, kinds: KindSpec[], kind: string, blank: Doc): Doc {
  const entry: Doc = { ...blank };
  entry.id = idFor(kinds, doc, kind);
  const next = structuredClone(doc) as Doc;
  next.neurons = [...neuronsOf(next), entry];
  return next;
}

export function removeNeuron(doc: Doc, id: string): Doc {
  const next = structuredClone(doc) as Doc;
  next.neurons = neuronsOf(next).filter((n) => n.id !== id);
  next.links = linksOf(next).filter((l) => l.from !== id && l.to !== id);
  if (next.entry === id) delete next.entry;
  if (next.exit === id) delete next.exit;
  const ground = next.ground as { deposit?: { by?: string; on?: string; add?: string } } | undefined;
  if (ground?.deposit) {
    for (const key of ["by", "on", "add"] as const) if (ground.deposit[key] === id) delete ground.deposit[key];
    if (!ground.deposit.on || !ground.deposit.add) delete next.ground;
  }
  return next;
}

/** A new id on the neuron and on everything that names it: links, entry/exit, ground. */
export function renameNeuron(doc: Doc, from: string, to: string): Doc {
  if (from === to) return doc;
  const next = structuredClone(doc) as Doc;
  for (const n of neuronsOf(next)) if (n.id === from) n.id = to;
  for (const l of linksOf(next)) {
    if (l.from === from) l.from = to;
    if (l.to === from) l.to = to;
  }
  if (next.entry === from) next.entry = to;
  if (next.exit === from) next.exit = to;
  const deposit = (next.ground as { deposit?: { by?: string; on?: string; add?: string } } | undefined)?.deposit;
  if (deposit) {
    for (const key of ["by", "on", "add"] as const) if (deposit[key] === from) deposit[key] = to;
  }
  return next;
}

/**
 * The same neuron, another kind: the kind's own key replaces the old one, and
 * a field the new kind does not carry is dropped (the schema would refuse it).
 */
export function setKind(doc: Doc, kinds: KindSpec[], id: string, kind: string): Doc {
  const next = structuredClone(doc) as Doc;
  const entry = neuronsOf(next).find((n) => n.id === id);
  const spec = kinds.find((k) => k.kind === kind);
  if (!entry || !spec) return doc;
  const keep = new Set(spec.fields.map((f) => f.key));
  const fresh: Doc = {};
  for (const key of Object.keys(entry)) if (keep.has(key)) fresh[key] = entry[key];
  const disc = spec.fields.find((f) => f.required && f.key !== "id");
  if (disc) {
    const current = fresh[disc.key];
    if (current === undefined) fresh[disc.key] = disc.type === "boolean" ? true : disc.type === "string-list" ? [] : "";
    // A command has no empty form the engine accepts; the person fills it in.
  }
  const old = spec.fields.filter((f) => f.required).map((f) => f.key);
  for (const key of old) if (fresh[key] === undefined) fresh[key] = key === "id" ? id : disc && key === disc.key ? fresh[disc.key] : [];
  next.neurons = neuronsOf(next).map((n) => (n.id === id ? fresh : n));
  return next;
}

/**
 * A neuron file, another kind: the file has no id, so this is `setKind` minus
 * the id handling. Fields the new kind does not carry are dropped (the schema
 * would refuse them), and the discriminator is set.
 */
export function setFileKind(doc: Doc, kinds: KindSpec[], kind: string): Doc {
  const spec = kinds.find((k) => k.kind === kind);
  if (!spec) return doc;
  const keep = new Set(spec.fields.map((f) => f.key));
  const out: Doc = { version: doc.version ?? 0 };
  for (const key of Object.keys(doc)) if (keep.has(key) && key !== "version") out[key] = doc[key];
  const disc = spec.fields.find((f) => f.required);
  if (disc && out[disc.key] === undefined) out[disc.key] = disc.type === "boolean" ? true : disc.type === "string-list" ? [] : "";
  return out;
}

/**
 * A copy of a neuron, right after it: the same fields under a new id, and the
 * links that feed it — a second reviewer listening to what the first listens
 * to. The copy's own outgoing links are not made: two paths forward is a
 * change nobody asked for.
 */
export function duplicateNeuron(doc: Doc, id: string): Doc {
  const next = structuredClone(doc) as Doc;
  const list = neuronsOf(next);
  const at = list.findIndex((n) => n.id === id);
  if (at < 0) return doc;
  const copy = structuredClone(list[at]) as Doc;
  copy.id = uniqueId(next, id);
  list.splice(at + 1, 0, copy);
  next.neurons = list;
  const inbound = linksOf(next).filter((l) => l.to === id && l.from !== id);
  if (inbound.length) next.links = [...linksOf(next), ...inbound.map((l) => ({ ...l, to: copy.id as string }))];
  return next;
}

export function addLink(doc: Doc, from: string, to: string): Doc {
  if (!from || !to) return doc;
  const links = linksOf(doc);
  if (links.some((l) => l.from === from && l.to === to)) return doc;
  const next = structuredClone(doc) as Doc;
  // A link to or from a counted entry stands for one per copy (SPEC 2.11).
  const counted = neuronsOf(next).some((n) => (n.id === from || n.id === to) && n.count !== undefined);
  next.links = [...links, counted ? { from, to, group: true } : { from, to }];
  return next;
}

export function removeLink(doc: Doc, index: number): Doc {
  const next = structuredClone(doc) as Doc;
  next.links = linksOf(next).filter((_, i) => i !== index);
  return next;
}

/**
 * `within` is only read with a `threshold` (the schema's dependentRequired):
 * setting one without the other is a check error, so the studio sets both.
 */
export function withDependents(doc: Doc, at: NPath): Doc {
  const next = structuredClone(doc) as Doc;
  if (at.length === 3 && at[0] === "neurons" && at[2] === "within") {
    const neuron = neuronsOf(next)[at[1] as number];
    if (neuron && neuron.threshold === undefined) neuron.threshold = 2;
  }
  return next;
}

/** The network file's own key order, as its schema declares it. */
export function documentOrder(schema: Record<string, any>): string[] {
  return Object.keys(schema.properties ?? {});
}

/** The keys a neuron entry of this kind may hold, in schema order. */
export function entryOrder(kinds: KindSpec[], entry: Doc): string[] {
  const kind = kindOf(kinds, entry);
  const spec = kinds.find((k) => k.kind === kind) ?? kinds[0];
  return spec ? spec.fields.map((f) => f.key) : Object.keys(entry);
}

function orderOne(obj: Doc, order: string[]): Doc {
  const out: Doc = {};
  for (const key of order) if (key in obj) out[key] = obj[key];
  for (const key of Object.keys(obj)) if (!(key in out)) out[key] = obj[key];
  return out;
}

/** The text the studio writes: schema order, two spaces, one final newline. */
export function canonical(doc: Doc, schema: Record<string, any>, kinds: KindSpec[]): string {
  const order = documentOrder(schema);
  const out: Doc = {};
  for (const key of order) {
    if (!(key in doc)) continue;
    if (key === "neurons" && Array.isArray(doc.neurons)) {
      out.neurons = (doc.neurons as Doc[]).map((n) => orderOne(n, entryOrder(kinds, n)));
    } else if (key === "links" && Array.isArray(doc.links)) {
      out.links = (doc.links as Doc[]).map((l) => orderOne(l, ["from", "to"]));
    } else out[key] = doc[key];
  }
  for (const key of Object.keys(doc)) if (!(key in out)) out[key] = doc[key];
  return JSON.stringify(out, null, 2) + "\n";
}

/** A new network file, and a new neuron file: shapes the engine accepts as they stand. */
export function newNetwork(name: string): Doc {
  const id = name.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^[^A-Za-z]+/, "") || "network";
  return { version: 0, name: id, description: "", neurons: [{ id: "in", description: "Where inputs enter.", source: true }], links: [] };
}

export function newNeuronFile(description = ""): Doc {
  return { version: 0, description, run: ["node", "program.mjs"] };
}

/** The inputs a run needs: one `{at, source, payload}` line, the first neuron's id. */
export function newInputs(sourceId: string): Doc {
  return { at: 0, source: sourceId, payload: { type: "json", data: {} } };
}
