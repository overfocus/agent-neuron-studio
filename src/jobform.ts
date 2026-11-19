// A job's form: the fields its repo says a request needs (bridge/jobs.ts, FORMS), drawn as inputs, and turned into
// the input lines a run carries. The lines are built here, in the page, so the person sees exactly what will run.
import { api } from "./api.ts";

export interface Option {
  value: string;
  label?: string;
}

export interface Field {
  key: string;
  label: string;
  type: "text" | "list" | "choice" | "choices" | "boolean" | "number" | "slug" | "include" | string;
  required?: boolean;
  help?: string;
  default?: unknown;
  placeholder?: string;
  lines?: number;
  options?: Option[];
  many?: boolean;
  each?: boolean;
  join?: string;
  of?: string;
  from?: string;
}

export interface Form {
  source: string;
  about?: string;
  fields: Field[];
  /** What a request carries besides the fields: the job's example line's payload, less the fields' own keys. */
  rest: Record<string, unknown>;
}

export type Values = Record<string, unknown>;

export interface ModelChoice {
  channel: string;
  model: string;
  label?: string;
  dataClassMax?: string;
}

/** The job's model neurons and what each may run on instead of its role's model (the repo's form command). */
export interface Models {
  mode: string;
  offer: ModelChoice[];
  neurons: {
    key: string;
    id: string;
    network: string;
    role: string;
    description: string;
    defaults: Record<string, { channel: string; model: string } | null>;
  }[];
}

export type Picks = Record<string, { channel: string; model: string }>;

const pickId = (c: { channel: string; model: string }) => `${c.channel}|${c.model}`;

/** A branch-safe name from a sentence: its first words, lower case, joined by hyphens. */
export function slugify(text: string, words = 5): string {
  return text
    .toLowerCase()
    .replace(/[`'"’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w && !["the", "a", "an", "of", "to", "and", "on", "in", "for", "it", "is"].includes(w))
    .slice(0, words)
    .join("-")
    .slice(0, 48)
    .replace(/-+$/, "");
}

const linesOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String).map((s) => s.trim()).filter(Boolean) : String(v ?? "").split("\n").map((s) => s.trim()).filter(Boolean);

/** One field's value as the payload carries it, or undefined when it carries nothing. */
export function valueOf(field: Field, values: Values): unknown {
  const v = values[field.key];
  switch (field.type) {
    case "list":
      return linesOf(v).length ? linesOf(v) : undefined;
    case "choices": {
      const picked = Array.isArray(v) ? v.map(String).filter(Boolean) : [];
      if (!picked.length) return undefined;
      return field.join !== undefined ? picked.join(field.join) : picked;
    }
    case "boolean":
      return v === true ? true : undefined;
    case "number":
      return v === "" || v === undefined || v === null || Number.isNaN(Number(v)) ? undefined : Number(v);
    case "slug": {
      const typed = String(v ?? "").trim();
      if (typed) return slugify(typed, 12);
      const made = field.from ? slugify(String(values[field.from] ?? "")) : "";
      return made || undefined;
    }
    case "include":
      return undefined;
    default: {
      const s = String(v ?? "").trim();
      return s ? s : undefined;
    }
  }
}

/**
 * The input lines a form makes: one, or one per value of the field marked `each`. `rest` (the request's other
 * keys, editable as JSON) goes under every payload; an `include` field that is off drops its key from it.
 */
export function buildLines(form: Form, values: Values, rest: Record<string, unknown> = form.rest): { lines: unknown[]; errors: string[] } {
  const errors: string[] = [];
  const payload: Record<string, unknown> = { ...rest };
  let each: { key: string; values: unknown[] } | null = null;
  for (const f of form.fields) {
    if (f.type === "include") {
      if (values[f.key] !== true) delete payload[f.key];
      continue;
    }
    const v = valueOf(f, values);
    if (v === undefined) {
      delete payload[f.key];
      if (f.required) errors.push(`${f.label}: needed`);
      continue;
    }
    if (f.each && Array.isArray(v)) each = { key: f.key, values: v };
    else payload[f.key] = v;
  }
  if (errors.length) return { lines: [], errors };
  const line = (p: Record<string, unknown>) => ({ at: 0, source: form.source, payload: p });
  return { lines: each ? each.values.map((v) => line({ ...payload, [each!.key]: v })) : [line(payload)], errors };
}

// -- Drawing it ------------------------------------------------------------------

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const remembered = (key: string): Values => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") as Values;
  } catch {
    return {};
  }
};

/** A job's form on its card: the fields, the rest of the request as JSON, and a preview of the lines. */
export class JobForm {
  values: Values = {};
  private rest: Record<string, unknown>;
  private restError = "";
  private inputs = new Map<string, HTMLElement>();
  private preview = el("pre", "form-preview");
  private problems = el("p", "form-problems");
  private storeKey: string;

  /** This run's model per neuron: only the ones changed from their role's model. */
  chosen: Picks = {};

  constructor(
    private host: HTMLElement,
    private form: Form,
    private job: { root: string; name: string },
    /** Called after every change, with the form (also while it is first drawn). */
    private changed: (form: JobForm) => void,
    private models: Models | null = null,
  ) {
    this.storeKey = `studio.form.${job.root}/${job.name}`;
    this.rest = structuredClone(form.rest);
    // Last time's values, so a second run of the same job starts where the first left off.
    const last = remembered(this.storeKey);
    const lastPicks = remembered(`${this.storeKey}.picks`) as Picks;
    // A remembered pick the repo no longer offers, or for a neuron it no longer has, is dropped.
    for (const n of models?.neurons ?? []) {
      const p = lastPicks[n.key];
      if (p && models!.offer.some((o) => pickId(o) === pickId(p))) this.chosen[n.key] = p;
    }
    for (const f of form.fields) {
      if (last[f.key] !== undefined) this.values[f.key] = last[f.key];
      else if (f.default !== undefined) this.values[f.key] = f.type === "list" && Array.isArray(f.default) ? f.default.join("\n") : f.default;
    }
    this.render();
    for (const f of form.fields) if (f.of && this.values[f.of]) void this.refreshDependents(f.of);
  }

  /** The lines to run, or the reasons there are none yet. */
  result(): { lines: unknown[]; errors: string[] } {
    if (this.restError) return { lines: [], errors: [`everything else: ${this.restError}`] };
    return buildLines(this.form, this.values, this.rest);
  }

  /** Keep what was typed for the next time (after a run starts). */
  remember(): void {
    try {
      localStorage.setItem(this.storeKey, JSON.stringify(this.values));
      localStorage.setItem(`${this.storeKey}.picks`, JSON.stringify(this.chosen));
    } catch {
      /* private window: nothing kept */
    }
  }

  private render(): void {
    this.host.replaceChildren();
    if (this.form.about) this.host.append(el("p", "form-about", this.form.about));
    for (const f of this.form.fields) this.host.append(this.field(f));
    const keys = Object.keys(this.rest);
    if (keys.length) {
      const more = el("details", "form-rest");
      const sum = el("summary", undefined, `Everything else this request carries (${keys.join(", ")})`);
      const ta = el("textarea");
      ta.rows = 8;
      ta.spellcheck = false;
      ta.value = JSON.stringify(this.rest, null, 2);
      ta.oninput = () => {
        try {
          const v = JSON.parse(ta.value) as unknown;
          if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("an object");
          this.rest = v as Record<string, unknown>;
          this.restError = "";
        } catch (e) {
          this.restError = `not JSON yet (${(e as Error).message})`;
        }
        this.update();
      };
      more.append(sum, el("p", "muted small", "From the job's own example line: the site's conventions, rules files and templates. They are the example site's; check them when you pick another site."), ta);
      this.host.append(more);
    }
    if (this.models?.neurons.length) this.host.append(this.modelsBox(this.models));
    const show = el("details", "form-lines");
    show.append(el("summary", undefined, "What will run"), this.preview);
    this.host.append(this.problems, show);
    this.update();
  }

  /** One select per model neuron: its role's model (in each mode), or one of the models the repo offers. */
  private modelsBox(models: Models): HTMLElement {
    const box = el("details", "form-models");
    const count = () => Object.keys(this.chosen).length;
    const sum = el("summary");
    const title = () => (sum.textContent = `Models — ${models.neurons.length} model step${models.neurons.length === 1 ? "" : "s"}${count() ? `, ${count()} changed` : ", each on its role's model"}`);
    title();
    box.open = count() > 0;
    box.append(sum, el("p", "muted small", "A pick changes the model for this run only, never where a payload may go: a step that reads private material is still refused by a cloud model."));
    const name = (c: { channel: string; model: string } | null) => (c ? models.offer.find((o) => pickId(o) === pickId(c))?.label ?? c.model : "none");
    let network = "";
    for (const n of models.neurons) {
      if (models.neurons.some((m) => m.network !== n.network) && n.network !== network) {
        network = n.network;
        box.append(el("h5", "form-models-net", n.network.replace(/\.network\.json$/, "")));
      }
      const row = el("div", "form-model");
      const label = el("label", undefined, n.id);
      label.htmlFor = `m-${this.job.name}-${n.key}`;
      label.title = n.description;
      if (n.role !== n.id) label.append(el("span", "muted small", ` ${n.role}`));
      const sel = el("select");
      sel.id = `m-${this.job.name}-${n.key}`;
      // The role's model in the repo's default mode, short; every mode's in the tooltip (the mode picker changes it).
      const short = (c: { channel: string; model: string } | null) => name(c).replace(/\s*\(.*\)$/, "");
      const def = el("option", undefined, `default: ${short(n.defaults[models.mode] ?? null)}`);
      def.value = "";
      sel.title = `${n.role}'s model: ${Object.entries(n.defaults).map(([m, c]) => `${m} ${name(c)}`).join(", ")}`;
      sel.append(def);
      for (const o of models.offer) {
        const opt = el("option", undefined, o.label ?? `${o.model} (${o.channel})`);
        opt.value = pickId(o);
        sel.append(opt);
      }
      sel.value = this.chosen[n.key] ? pickId(this.chosen[n.key]) : "";
      sel.classList.toggle("changed", !!sel.value);
      sel.onchange = () => {
        const o = models.offer.find((x) => pickId(x) === sel.value);
        if (o) this.chosen[n.key] = { channel: o.channel, model: o.model };
        else delete this.chosen[n.key];
        sel.classList.toggle("changed", !!o);
        title();
        this.changed(this);
      };
      row.append(label, sel);
      box.append(row);
    }
    return box;
  }

  private field(f: Field): HTMLElement {
    const wrap = el("div", `form-field type-${f.type}`);
    const id = `f-${this.job.name}-${f.key}`;
    const label = el("label", undefined, f.label);
    label.htmlFor = id;
    if (f.required) label.append(el("span", "req", " *"));
    const set = (v: unknown) => {
      this.values[f.key] = v;
      this.update();
      // A field another one's choices depend on: ask the repo again (a new site's branches).
      if (this.form.fields.some((o) => o.of === f.key)) void this.refreshDependents(f.key);
    };
    const v = this.values[f.key];
    let input: HTMLElement;
    if (f.type === "boolean" || f.type === "include") {
      const box = el("input");
      box.type = "checkbox";
      box.id = id;
      box.checked = v === true;
      box.onchange = () => set(box.checked);
      wrap.classList.add("inline");
      wrap.append(box, label);
      input = box;
    } else if (f.type === "choices") {
      const group = el("div", "form-ticks");
      group.id = id;
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", f.label);
      const picked = new Set(Array.isArray(v) ? v.map(String) : []);
      for (const o of f.options ?? []) {
        const l = el("label", "tick");
        const box = el("input");
        box.type = "checkbox";
        box.value = o.value;
        box.checked = picked.has(o.value);
        box.onchange = () => set([...group.querySelectorAll<HTMLInputElement>("input:checked")].map((b) => b.value));
        l.append(box, ` ${o.label ?? o.value}`);
        group.append(l);
      }
      if (!(f.options ?? []).length) group.append(el("span", "muted small", "nothing to choose from"));
      wrap.append(label, group);
      input = group;
    } else if (f.type === "choice") {
      const sel = el("select");
      sel.id = id;
      this.fillOptions(sel, f, String(v ?? ""));
      sel.onchange = () => set(sel.value);
      wrap.append(label, sel);
      input = sel;
    } else if ((f.type === "text" && (f.lines ?? 1) > 1) || f.type === "list") {
      const ta = el("textarea");
      ta.id = id;
      ta.rows = f.lines ?? 4;
      ta.value = Array.isArray(v) ? v.join("\n") : String(v ?? "");
      if (f.placeholder) ta.placeholder = f.placeholder;
      ta.oninput = () => set(ta.value);
      wrap.append(label, ta);
      input = ta;
    } else {
      const inp = el("input");
      inp.id = id;
      inp.type = f.type === "number" ? "number" : "text";
      inp.value = String(v ?? "");
      if (f.type === "slug") inp.placeholder = "made from the text above";
      else if (f.placeholder) inp.placeholder = f.placeholder;
      inp.oninput = () => set(inp.value);
      wrap.append(label, inp);
      input = inp;
    }
    if (f.help) wrap.append(el("p", "form-help", f.help));
    this.inputs.set(f.key, input);
    return wrap;
  }

  private fillOptions(sel: HTMLSelectElement, f: Field, current: string): void {
    sel.replaceChildren();
    const none = el("option", undefined, f.required ? "— pick one —" : f.placeholder ? `${f.placeholder} (default)` : "—");
    none.value = "";
    sel.append(none);
    for (const o of f.options ?? []) {
      const opt = el("option", undefined, o.label ?? o.value);
      opt.value = o.value;
      sel.append(opt);
    }
    // A remembered value the list no longer has is kept, marked, rather than dropped without a word.
    if (current && !(f.options ?? []).some((o) => o.value === current)) {
      const opt = el("option", undefined, `${current} (not in the list now)`);
      opt.value = current;
      sel.append(opt);
    }
    sel.value = current;
  }

  private async refreshDependents(key: string): Promise<void> {
    try {
      const fresh = (await api.jobForm({ root: this.job.root, job: this.job.name, with: this.values })).form;
      if (!fresh) return;
      for (const f of fresh.fields) {
        if (f.of !== key) continue;
        const mine = this.form.fields.find((x) => x.key === f.key);
        if (mine) mine.options = f.options;
        const sel = this.inputs.get(f.key);
        if (sel instanceof HTMLSelectElement) {
          const keep = (f.options ?? []).some((o) => o.value === this.values[f.key]) ? String(this.values[f.key]) : "";
          this.values[f.key] = keep;
          this.fillOptions(sel, f, keep);
        }
      }
      this.update();
    } catch {
      /* the old options stay */
    }
  }

  private update(): void {
    const { lines, errors } = this.result();
    this.problems.textContent = errors.length ? errors.join(" · ") : "";
    this.preview.textContent = lines.length ? lines.map((l) => JSON.stringify(l)).join("\n") : "(nothing yet)";
    // A slug made from the text shows what it will be.
    for (const f of this.form.fields) {
      if (f.type !== "slug") continue;
      const inp = this.inputs.get(f.key);
      if (inp instanceof HTMLInputElement && !inp.value) inp.placeholder = String(valueOf(f, this.values) ?? "made from the text above");
    }
    this.changed(this);
  }
}
