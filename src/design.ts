// The design surface: every field a network file may hold, as a form.
//
// The form is built from the engine's closed schemas (src/schema.ts), so it
// carries no field list of its own. Edits mutate the document in place; the
// caller checks the result on the engine and draws it. The JSON view is the
// same document in other clothes: edit it there, press Apply, and the form
// follows — or the parse error is shown where it happened.
import type { CheckBody, FileBody } from "./api.ts";
import {
  blankOf,
  discriminator,
  neuronFileKinds as readNeuronFileKinds,
  neuronKinds as readNeuronKinds,
  networkFields as readNetworkFields,
  type FieldSpec,
  type KindSpec,
} from "./schema.ts";
import {
  addLink,
  addNeuron,
  canonical,
  kindOf,
  linksOf,
  neuronsOf,
  parseJson,
  removeLink,
  duplicateNeuron,
  removeNeuron,
  renameNeuron,
  setFileKind,
  setKind,
  setPath,
  uniqueId,
  withDependents,
  type Doc,
} from "./ops.ts";
import { renderFields } from "./form.ts";
import { diffSummary, lineDiff, type DiffRow } from "./diff.ts";
import { collapseAll, expandAll, jsonTree, pathKey, type JsonPath } from "./jsontree.ts";
import { renderMarkdown } from "./markdown.ts";
import { defaultPane, panesFor, settlePane, type Pane } from "./panes.ts";
import { highlight, langOf } from "./code.ts";
import { listPlace } from "./listplace.ts";

export interface DesignHooks {
  /** A value changed: the file is dirty, and the caller should check it soon. */
  changed(): void;
  /** The form was drawn again: another neuron, or another shape. */
  rendered?(): void;
}

const KIND_COLOR: Record<string, string> = {
  source: "#39ff00",
  run: "#ff9f43",
  serve: "#22d3ee",
  http: "#facc15",
  human: "#f472b6",
  network: "#a78bfa",
  neuron: "#a78bfa",
};

export class DesignView {
  private file: FileBody | null = null;
  private networkDoc: Doc | null = null;
  private body: Doc | null = null;
  private inputs = "";
  private kinds: KindSpec[] = [];
  private fileKinds: KindSpec[] = [];
  private netFields: FieldSpec[] = [];
  private networkSchema: Record<string, any> = {};
  private neuronSchema: Record<string, any> = {};
  private selected: string | null = null;
  private jsonMode: "tree" | "text" = readJsonMode();
  /** The design's two panes: the fields, or the file as JSON. */
  private pane: Pane = "fields";
  /** A note's three moods: the rendered page, the two side by side, the marks. */
  private mdMode: "preview" | "both" | "markdown" = "preview";
  private diagnostics: CheckBody | null = null;
  private changesEl: HTMLElement | null = null;
  private savedText = "";
  /** The document as it was opened or last saved, for the dirty flag. */
  private baseline = "";

  constructor(
    private form: HTMLElement,
    private hooks: DesignHooks,
  ) {}

  setSchemas(network: Record<string, any>, neuron: Record<string, any>): void {
    this.networkSchema = network;
    this.neuronSchema = neuron;
    this.kinds = readNeuronKinds(network);
    this.fileKinds = readNeuronFileKinds(neuron);
    this.netFields = readNetworkFields(network);
  }

  get path(): string | null {
    return this.file?.path ?? null;
  }

  get kind(): string {
    return this.file?.kind ?? "file";
  }

  get dirty(): boolean {
    return !!this.file && this.snapshot() !== this.baseline;
  }

  /** What the document holds now, independent of how the file was formatted. */
  private snapshot(): string {
    if (this.kind === "inputs") return this.inputs;
    return JSON.stringify(this.networkDoc ?? this.body ?? null);
  }

  /** The text the file would be written as. */
  text(): string {
    if (!this.file) return "";
    if (this.kind === "inputs") return this.inputs;
    if (this.kind === "network" && this.networkDoc) return canonical(this.networkDoc, this.networkSchema, this.kinds);
    if (this.kind === "neuron" && this.body) return canonical(this.body, this.neuronSchema, this.fileKinds);
    // A note, or a program's own text: the buffer is the file. (A kind that
    // fell through to `file.text` would save the text it was opened with, and
    // the diff would compare that with itself.)
    return (this.body?.text as string | undefined) ?? this.file.text;
  }

  /** The network this file declares, when it declares one. */
  network(): Doc | null {
    return this.kind === "network" ? this.networkDoc : null;
  }

  /** Put one neuron in the editor, as a click on the drawing does. */
  focusNeuron(id: string): void {
    if (!this.networkDoc || !neuronsOf(this.networkDoc).some((n) => n.id === id)) return;
    this.selected = id;
    this.render();
  }

  /** The ids of the network's neurons, for picking a run's inputs. */
  neuronIds(): string[] {
    return neuronsOf(this.networkDoc ?? {}).map((n) => String(n.id));
  }

  open(file: FileBody, savedText?: string): void {
    this.file = file;
    this.savedText = savedText ?? file.text;
    this.diagnostics = null;
    this.selected = null;

    this.networkDoc = null;
    this.body = null;
    this.inputs = "";
    if (file.kind === "inputs") {
      this.inputs = file.text;
    } else if (file.kind === "network" || file.kind === "neuron") {
      const parsed = parseJson(file.text);
      if (parsed.ok) {
        if (file.kind === "network") {
          this.networkDoc = parsed.doc as Doc;
          this.selected = neuronsOf(this.networkDoc)[0]?.id as string | undefined ?? null;
        } else this.body = parsed.doc as Doc;
      } else {
        this.diagnostics = { ok: false, error: `not JSON: ${parsed.error}` };
      }
    } else this.body = { text: file.text };
    this.pane = defaultPane(file.kind, file.rel);
    this.baseline = this.snapshot();
    this.render();
  }

  markSaved(text: string): void {
    this.savedText = text;
    this.baseline = this.snapshot();
    this.render();
  }

  showDiagnostics(result: CheckBody | null): void {
    this.diagnostics = result;
    this.refreshChanges();
    const box = this.form.querySelector<HTMLElement>(".diagnostics");
    if (box) this.fillDiagnostics(box);
  }

  /** The neuron being edited. */
  get chosen(): string | null {
    return this.selected;
  }

  get neuronKinds(): KindSpec[] {
    return this.kinds;
  }

  /** Take a document edited elsewhere (the board), and put a neuron forward. */
  apply(doc: Doc, select: string | null): void {
    if (this.kind !== "network") return;
    this.networkDoc = doc;
    const has = (id: string | null) => !!id && neuronsOf(doc).some((n) => n.id === id);
    this.selected = has(select) ? select : has(this.selected) ? this.selected : ((neuronsOf(doc)[0]?.id as string | undefined) ?? null);
    this.hooks.changed();
    this.render();
  }

  /** The chosen neuron's own form, for a view that shows it beside something else. */
  chosenEditor(): HTMLElement | null {
    const entry = this.selected ? neuronsOf(this.networkDoc ?? {}).find((n) => n.id === this.selected) : undefined;
    return entry ? this.neuronEditor(entry) : null;
  }

  // -- Rendering ----------------------------------------------------------

  render(): void {
    this.paint();
    this.hooks.rendered?.();
  }

  private paint(): void {
    this.form.replaceChildren();
    if (!this.file) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.append("Pick a file ", ...listPlace(), ": a network, a neuron file, a note, a program, an inputs list or a .json.");
      this.form.append(empty);
      return;
    }
    const head = document.createElement("div");
    head.className = "doc-head";
    const title = document.createElement("h2");
    title.textContent = this.file.rel;
    title.title = this.file.path;
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = this.kind;
    head.append(title, tag);
    // The panes, chosen up here where the eye lands: the fields, the JSON tree,
    // or the raw text. Any .json file gets the tree, network or not.
    const panes = panesFor(this.kind, this.file.rel);
    const pane = settlePane(this.kind, this.file.rel, this.pane);
    if (panes.length) {
      const bar = document.createElement("div");
      bar.className = "modes panes";
      for (const name of panes) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = name;
        button.setAttribute("aria-pressed", String(pane === name));
        button.onclick = () => {
          this.pane = name;
          this.render();
        };
        bar.append(button);
      }
      head.append(bar);
    }
    this.form.append(head);

    if (pane === "json" && panes.length) this.form.append(this.jsonBlock());
    else if (pane === "text" && panes.length) this.renderText();
    else if (pane === "code" && panes.length) this.renderCode();
    else if (pane === "lines" && panes.length) this.renderInputs();
    else if (this.kind === "network" && this.networkDoc) this.renderNetwork();
    else if (this.kind === "neuron" && this.body) this.renderNeuronFile();
    else if (this.kind === "inputs") this.renderInputs();
    else if (this.kind === "doc") this.renderDoc();
    else if (this.kind === "file") this.renderText();
    else {
      const p = document.createElement("p");
      p.className = "bad";
      p.textContent = "This file is not JSON the studio can open as a form; its text is in the JSON view if you want it.";
    }
    // Always there, so an edit can fill it without re-rendering the form
    // (a re-render would take the focus out of the field being typed in).
    this.changesEl = document.createElement("section");
    this.changesEl.className = "block changes";
    this.form.append(this.changesEl);
    this.refreshChanges();

    // A note or a program has no network to check: the panel says nothing
    // rather than reporting the engine's "not a network file".
    if (this.kind === "network" || this.kind === "neuron") {
      const diags = document.createElement("section");
      diags.className = "diagnostics";
      this.form.append(diags);
      this.fillDiagnostics(diags);
    }
  }

  private renderNetwork(): void {
    const doc = this.networkDoc!;
    const section = document.createElement("section");
    section.className = "block";
    const h = document.createElement("h3");
    h.textContent = "The network";
    section.append(h);
    renderFields(section, this.netFields, doc, [], this.hooksFor([]));
    this.form.append(section);

    this.form.append(this.neuronsBlock());
    this.form.append(this.linksBlock());
  }

  private neuronsBlock(): HTMLElement {
    const doc = this.networkDoc!;
    const box = document.createElement("section");
    box.className = "block";
    const h = document.createElement("h3");
    h.textContent = `Neurons (${neuronsOf(doc).length})`;
    box.append(h);

    const list = document.createElement("div");
    list.className = "neuron-list";
    neuronsOf(doc).forEach((entry, i) => {
      const id = String(entry.id ?? `#${i}`);
      const kind = kindOf(this.kinds, entry);
      const row = document.createElement("div");
      row.className = "neuron-row";
      row.classList.toggle("chosen", this.selected === id);
      const dot = document.createElement("span");
      dot.className = "kind";
      dot.style.background = KIND_COLOR[kind] ?? "#b4b4bc";
      const name = document.createElement("button");
      name.type = "button";
      name.className = "link";
      name.textContent = id;
      name.onclick = () => {
        this.selected = id;
        this.render();
      };
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = kind === "network" ? "composed" : kind;
      const desc = document.createElement("span");
      desc.className = "snippet";
      desc.textContent = String(entry.description ?? "");
      row.append(dot, name, tag, desc);
      list.append(row);
    });
    box.append(list);

    const add = document.createElement("div");
    add.className = "addbar";
    const select = document.createElement("select");
    select.append(new Option("add a neuron…", ""));
    for (const k of this.kinds) select.append(new Option(k.label, k.kind));
    select.onchange = () => {
      if (!select.value) return;
      const next = addNeuron(doc, this.kinds, select.value, blankOf(this.kinds, select.value, select.value));
      this.networkDoc = next;
      this.selected = neuronsOf(next).at(-1)?.id as string ?? null;
      this.hooks.changed();
      this.render();
    };
    add.append(select);
    box.append(add);

    const entry = this.selected ? neuronsOf(doc).find((n) => n.id === this.selected) : undefined;
    if (entry) box.append(this.neuronEditor(entry));
    return box;
  }

  private neuronEditor(entry: Doc): HTMLElement {
    const doc = this.networkDoc!;
    const index = neuronsOf(doc).findIndex((n) => n.id === entry.id);
    const at: (string | number)[] = ["neurons", index];
    const kind = kindOf(this.kinds, entry);
    const spec = this.kinds.find((k) => k.kind === kind) ?? this.kinds[0];
    const box = document.createElement("div");
    box.className = "neuron-editor";

    const top = document.createElement("div");
    top.className = "editor-top";
    const kindSel = document.createElement("select");
    for (const k of this.kinds) kindSel.append(new Option(k.label, k.kind));
    kindSel.value = kind;
    kindSel.title = "the kind of neuron this is";
    kindSel.onchange = () => {
      this.networkDoc = setKind(doc, this.kinds, String(entry.id), kindSel.value);
      this.hooks.changed();
      this.render();
    };
    const idInput = document.createElement("input");
    idInput.type = "text";
    idInput.value = String(entry.id ?? "");
    idInput.className = "idinput";
    idInput.title = "the neuron's id: links, entry, exit and the ground name it";
    idInput.onchange = () => {
      const next = idInput.value.trim();
      if (!next || next === entry.id) return;
      if (neuronsOf(this.networkDoc!).some((n) => n.id === next)) {
        window.alert(`There is already a neuron called ${next}.`);
        idInput.value = String(entry.id);
        return;
      }
      this.networkDoc = renameNeuron(this.networkDoc!, String(entry.id), next);
      this.selected = next;
      this.hooks.changed();
      this.render();
    };
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "duplicate";
    copy.title = "the same neuron under a new id, with the links that feed it";
    copy.onclick = () => {
      const nextId = uniqueId(doc, String(entry.id));
      this.networkDoc = duplicateNeuron(doc, String(entry.id));
      this.selected = nextId;
      this.hooks.changed();
      this.render();
    };
    const del = document.createElement("button");
    del.type = "button";
    del.className = "danger";
    del.textContent = "delete";
    del.onclick = () => {
      if (!window.confirm(`Delete the neuron ${entry.id}? Every link that names it goes too.`)) return;
      this.networkDoc = removeNeuron(this.networkDoc!, String(entry.id));
      this.selected = neuronsOf(this.networkDoc!).at(0)?.id as string ?? null;
      this.hooks.changed();
      this.render();
    };
    const actions = document.createElement("span");
    actions.className = "editor-actions";
    actions.append(copy, del);
    top.append(kindSel, idInput, actions);
    box.append(top);

    // The kind's own key is drawn as a chip only when it is a flag (`source:
    // true`, `human: true`); for a run, http, composed or neuron-file entry it
    // is the command or the path, and it belongs in the form.
    const disc = spec.fields.find((f) => f.required && f.key !== "id");
    const skip = new Set(["id"]);
    if (disc && disc.type === "boolean") {
      skip.add(disc.key);
      const chip = document.createElement("p");
      chip.className = "muted small";
      chip.textContent = `${disc.key}: ${JSON.stringify(entry[disc.key])} — the kind's own key; another kind changes it.`;
      box.append(chip);
    }
    const fields = document.createElement("div");
    fields.className = "fields";
    // `entry` is the object the form edits, so the path into it starts at its root;
    // `at` is where it sits in the file, for the fields that depend on a sibling.
    renderFields(fields, spec.fields, entry, [], { ...this.hooksFor(at), skip, pathPrefix: ["neurons", index] });
    box.append(fields);
    return box;
  }

  private linksBlock(): HTMLElement {
    const doc = this.networkDoc!;
    const box = document.createElement("section");
    box.className = "block";
    const h = document.createElement("h3");
    h.textContent = `Links (${linksOf(doc).length})`;
    box.append(h);
    const ids = neuronsOf(doc).map((n) => String(n.id));

    const table = document.createElement("div");
    table.className = "links";
    linksOf(doc).forEach((link, i) => {
      const row = document.createElement("div");
      row.className = "link-row";
      const from = idSelect(ids, link.from);
      const arrow = document.createElement("span");
      arrow.className = "arrow";
      arrow.textContent = "→";
      const to = idSelect(ids, link.to);
      const off = document.createElement("button");
      off.type = "button";
      off.className = "unset";
      off.textContent = "×";
      off.title = "remove this link";
      const apply = () => {
        const next = structuredClone(this.networkDoc!) as Doc;
        setPath(next, ["links", i, "from"], from.value);
        setPath(next, ["links", i, "to"], to.value);
        this.networkDoc = next;
        this.hooks.changed();
        this.render();
      };
      from.onchange = apply;
      to.onchange = apply;
      off.onclick = () => {
        this.networkDoc = removeLink(this.networkDoc!, i);
        this.hooks.changed();
        this.render();
      };
      row.append(from, arrow, to, off);
      table.append(row);
    });
    box.append(table);

    const add = document.createElement("div");
    add.className = "addbar";
    const from = idSelect(ids, ids[0] ?? "");
    const arrow = document.createElement("span");
    arrow.className = "arrow";
    arrow.textContent = "→";
    const to = idSelect(ids, ids[1] ?? ids[0] ?? "");
    const put = document.createElement("button");
    put.type = "button";
    put.textContent = "link";
    put.onclick = () => {
      this.networkDoc = addLink(this.networkDoc!, from.value, to.value);
      this.hooks.changed();
      this.render();
    };
    add.append(from, arrow, to, put);
    box.append(add);
    return box;
  }

  private renderNeuronFile(): void {
    const doc = this.body!;
    const kind = kindOf(this.fileKinds, doc);
    const spec = this.fileKinds.find((k) => k.kind === kind) ?? this.fileKinds[0];
    const section = document.createElement("section");
    section.className = "block";
    const h = document.createElement("h3");
    h.textContent = "The neuron";
    section.append(h);

    const top = document.createElement("div");
    top.className = "editor-top";
    const kindSel = document.createElement("select");
    for (const k of this.fileKinds) kindSel.append(new Option(k.label, k.kind));
    kindSel.value = kind;
    kindSel.title = "the kind this file describes";
    kindSel.onchange = () => {
      this.body = setFileKind(doc, this.fileKinds, kindSel.value);
      this.hooks.changed();
      this.render();
    };
    top.append(kindSel);
    section.append(top);

    const fields = document.createElement("div");
    fields.className = "fields";
    renderFields(fields, spec.fields, doc, [], this.hooksFor([]));
    section.append(fields);

    const where = document.createElement("p");
    where.className = "muted small";
    where.textContent =
      "A neuron file is drawn where a network names it: the entry carries the id, the position and this network's rules; the file carries what is true wherever the program runs (SPEC 2.10).";
    section.append(where);
    this.form.append(section);
  }

  private renderInputs(): void {
    const section = document.createElement("section");
    section.className = "block";
    const h = document.createElement("h3");
    h.textContent = "Inputs";
    section.append(h);
    const area = document.createElement("textarea");
    area.className = "inputsbox";
    area.rows = 12;
    area.spellcheck = false;
    area.value = this.inputs;
    area.oninput = () => {
      this.inputs = area.value;
      const lines = section.querySelector(".input-lines");
      if (lines) lines.replaceWith(this.inputLines());
      this.hooks.changed();
    };
    section.append(area, this.inputLines());
    const hint = document.createElement("p");
    hint.className = "muted small";
    hint.textContent = "One { at, source, payload } per line: `at` is the run's millisecond, `source` a source neuron's id, `payload` either { type: \"json\", data } or { type: \"text\", text }.";
    section.append(hint);
    this.form.append(section);
  }

  private inputLines(): HTMLElement {
    const list = document.createElement("ol");
    list.className = "input-lines";
    const lines = this.inputs.split("\n").filter((l) => l.trim());
    let bad = 0;
    lines.forEach((line, i) => {
      const li = document.createElement("li");
      const parsed = parseJson(line);
      if (!parsed.ok) {
        bad++;
        li.className = "bad";
        li.textContent = `${i + 1}: not JSON`;
      } else {
        const doc = parsed.doc as Doc;
        li.textContent = `${i + 1}${doc.at !== undefined ? ` @${String(doc.at)}` : ""}${doc.source ? ` from ${String(doc.source)}` : ""}`;
      }
      list.append(li);
    });
    if (!lines.length) {
      const li = document.createElement("li");
      li.className = "muted";
      li.textContent = "no inputs: a run needs at least one line";
      list.append(li);
    }
    if (bad) {
      const li = document.createElement("li");
      li.className = "bad";
      li.textContent = `${bad} line${bad === 1 ? "" : "s"} will be refused`;
      list.append(li);
    }
    return list;
  }

  /**
   * A note: the rendered page, the marks, or both at once. The preview reads
   * the buffer, not the file on disk, so it follows an unsaved edit as it is
   * typed — in `both`, the text and the page sit together.
   */
  private renderDoc(): void {
    const text = () => (this.body?.text as string) ?? "";
    const section = document.createElement("section");
    section.className = "block doc";
    const head = document.createElement("div");
    head.className = "run-row";
    const h = document.createElement("h3");
    h.textContent = "The note";
    const modes = document.createElement("div");
    modes.className = "modes";
    for (const mode of ["preview", "both", "markdown"] as const) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = mode;
      button.title = mode === "markdown" ? "the raw Markdown" : mode === "both" ? "the page and the marks, together" : "the rendered page";
      button.setAttribute("aria-pressed", String(this.mdMode === mode));
      button.onclick = () => {
        this.mdMode = mode;
        this.render();
      };
      modes.append(button);
    }
    head.append(h, modes);
    section.append(head);

    const page = document.createElement("div");
    page.className = "markdown";
    const paint = () => (page.innerHTML = renderMarkdown(text()));
    paint();

    const area = document.createElement("textarea");
    area.className = "textbox";
    area.rows = 20;
    area.spellcheck = false;
    area.value = text();
    area.oninput = () => {
      this.body = { text: area.value };
      if (this.mdMode === "both") paint();
      this.hooks.changed();
    };

    if (this.mdMode === "preview") section.append(page);
    else if (this.mdMode === "markdown") section.append(area);
    else {
      const split = document.createElement("div");
      split.className = "md-split";
      split.append(area, page);
      section.append(split);
    }

    const hint = document.createElement("p");
    hint.className = "muted small";
    hint.textContent =
      "A small Markdown: headings, lists and task boxes, fenced code, quotes, rules, tables, and code/bold/italic/links. HTML in the note is shown as text, never run.";
    section.append(hint);
    this.form.append(section);
  }

  /** A program, read: the studio's highlighter, with the raw text beside it. */
  private renderCode(): void {
    const rel = this.file?.rel ?? "";
    const lang = langOf(rel);
    const text = this.text();
    const section = document.createElement("section");
    section.className = "block";
    const head = document.createElement("div");
    head.className = "run-row";
    const h = document.createElement("h3");
    h.textContent = lang === "plain" ? "The program" : `The program (${lang === "js" ? "JavaScript" : lang === "sh" ? "shell" : "Python"})`;
    const count = document.createElement("span");
    count.className = "muted small";
    count.textContent = `${text.split("\n").length} lines`;
    head.append(h, count);
    const pre = document.createElement("pre");
    pre.className = "code-view";
    const code = document.createElement("code");
    code.innerHTML = highlight(text, lang);
    pre.append(code);
    const hint = document.createElement("p");
    hint.className = "muted small";
    hint.textContent = "Read-only: a program is edited in the text tab, where the caret can be trusted.";
    section.append(head, pre, hint);
    this.form.append(section);
  }

  private renderText(): void {
    const area = document.createElement("textarea");
    area.className = "textbox";
    area.rows = 20;
    area.spellcheck = false;
    area.value = (this.body?.text as string) ?? "";
    area.oninput = () => {
      this.body = { text: area.value };
      this.hooks.changed();
    };
    this.form.append(area);
  }

  /**
   * The file as JSON: a tree by default, the text behind a switch. The tree
   * is read-only and jumps to the field a value belongs to; the text is where
   * a paste or a structural edit happens (Apply parses it, the form follows).
   */
  private jsonBlock(): HTMLElement {
    const section = document.createElement("section");
    section.className = "block json";
    const head = document.createElement("div");
    head.className = "run-row";
    const h = document.createElement("h3");
    h.textContent = this.kind === "inputs" ? "The inputs, line by line" : "The file as JSON";
    const modes = document.createElement("div");
    modes.className = "modes";
    const modeNote = document.createElement("span");
    modeNote.className = "muted small";
    for (const mode of ["tree", "text"] as const) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = mode;
      button.setAttribute("aria-pressed", String(this.jsonMode === mode));
      button.onclick = () => {
        this.jsonMode = mode;
        try {
          localStorage.setItem("studio.jsonmode", mode);
        } catch {
          /* a private window has no storage; the choice just does not stick */
        }
        this.render();
      };
      modes.append(button);
    }
    head.append(h, modes);
    section.append(head);

    if (this.jsonMode === "tree") {
      const tools = document.createElement("div");
      tools.className = "addbar";
      const open = document.createElement("button");
      open.type = "button";
      open.textContent = "expand all";
      const close = document.createElement("button");
      close.type = "button";
      close.textContent = "collapse all";
      const copy = document.createElement("button");
      copy.type = "button";
      copy.textContent = "copy";
      tools.append(open, close, copy, modeNote);
      section.append(tools);
      const view = jsonTree(this.jsonValue(), {
        onPath: (path) => this.focusPath(path),
      });
      open.onclick = () => expandAll(view);
      close.onclick = () => collapseAll(view);
      copy.onclick = () => {
        void navigator.clipboard.writeText(this.text()).then(
          () => (modeNote.textContent = " copied"),
          () => (modeNote.textContent = " the browser refused the clipboard"),
        );
      };
      section.append(view);
      const hint = document.createElement("p");
      hint.className = "muted small";
      hint.textContent = this.isPlainJson()
        ? "The file as it stands; switch to text to edit it."
        : "Click a value to put its field in front of you; switch to text to edit the whole file at once.";
      section.append(hint);
      return section;
    }

    const area = document.createElement("textarea");
    area.className = "jsonbox";
    area.rows = 16;
    area.spellcheck = false;
    area.value = this.text();
    const apply = document.createElement("button");
    apply.type = "button";
    apply.textContent = "Apply";
    const note = document.createElement("span");
    note.className = "muted small";
    apply.onclick = () => {
      if (this.kind === "inputs") this.inputs = area.value;
      else if (this.kind === "network" || this.kind === "neuron") {
        const parsed = parseJson(area.value);
        if (!parsed.ok) {
          note.textContent = ` not JSON: ${parsed.error}`;
          note.classList.add("bad");
          return;
        }
        if (this.kind === "network") this.networkDoc = parsed.doc as Doc;
        else this.body = parsed.doc as Doc;
      } else {
        const parsed = parseJson(area.value);
        if (!parsed.ok) {
          note.textContent = ` not JSON: ${parsed.error}`;
          note.classList.add("bad");
          return;
        }
        this.body = { text: area.value };
      }
      note.classList.remove("bad");
      note.textContent = "";
      this.hooks.changed();
      this.render();
    };
    const bar = document.createElement("div");
    bar.className = "addbar";
    bar.append(apply, note);
    section.append(area, bar);
    return section;
  }

  /** A .json that is not a network, a neuron file or an inputs list. */
  isPlainJson(): boolean {
    return this.kind === "file" && /\.json$/i.test(this.file?.rel ?? "");
  }

  /** What the tree shows: the document as it stands, or the inputs line by line. */
  private jsonValue(): unknown {
    if (this.kind === "inputs") {
      return this.inputs
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line, i) => {
          try {
            return JSON.parse(line) as unknown;
          } catch {
            return { line: i + 1, error: "not JSON", text: line };
          }
        });
    }
    if (this.kind === "network") return this.networkDoc ?? {};
    if (this.kind === "neuron") return this.body ?? {};
    if (this.isPlainJson()) {
      // A plain .json: whatever the buffer holds, or what is wrong with it.
      try {
        return JSON.parse(this.text()) as unknown;
      } catch (e) {
        return { error: `not JSON: ${(e as Error).message}`, text: this.text() };
      }
    }
    return this.body ?? {};
  }

  /**
   * A tree click's path, put in front of the person: the neuron it belongs to
   * is selected first (its fields are the only ones drawn), then the row is
   * scrolled to and flashed.
   */
  focusPath(path: JsonPath): void {
    // A plain .json has no form to jump to; the tree stays where it is.
    if (!panesFor(this.kind, this.file?.rel ?? "").includes("fields")) return;
    let redraw = this.pane !== "fields";
    this.pane = "fields";
    if (this.kind === "network" && path[0] === "neurons" && typeof path[1] === "number") {
      const entry = neuronsOf(this.networkDoc ?? {})[path[1]];
      if (entry && entry.id !== this.selected) {
        this.selected = String(entry.id);
        redraw = true;
      }
    }
    if (redraw) this.render();
    const candidates = [pathKey(path)];
    for (let i = path.length - 1; i > 0; i--) candidates.push(pathKey(path.slice(0, i)));
    for (const key of candidates) {
      const row = this.form.querySelector<HTMLElement>(`[data-path="${CSS.escape(key)}"]`);
      if (!row) continue;
      row.scrollIntoView({ block: "center", behavior: "smooth" });
      row.classList.remove("flash");
      void row.offsetWidth;
      row.classList.add("flash");
      window.setTimeout(() => row.classList.remove("flash"), 1600);
      return;
    }
  }


  /** Fill the changes section in place; hidden while nothing is changed. */
  private refreshChanges(): void {
    const section = this.changesEl;
    if (!section) return;
    section.hidden = !this.dirty;
    if (!this.dirty) return this.fillChanges(section);
    this.fillChanges(section);
  }

  /** What the edit changed, against the file as it was opened or last saved. */
  private fillChanges(section: HTMLElement): void {
    section.replaceChildren();
    if (!this.dirty) return;
    const head = document.createElement("div");
    head.className = "run-row";
    const h = document.createElement("h3");
    const rows = lineDiff(this.savedText, this.text());
    const { added, removed } = diffSummary(rows);
    h.textContent = "Changes since the saved file";
    const tally = document.createElement("span");
    tally.className = "muted small";
    tally.textContent = `+${added} −${removed}`;
    const revert = document.createElement("button");
    revert.type = "button";
    revert.className = "danger";
    revert.textContent = "revert";
    revert.title = "throw the edit away and read the saved file again";
    revert.onclick = () => {
      if (window.confirm("Discard every change since the file was saved?")) this.revert();
    };
    head.append(h, tally, revert);
    section.append(head);

    const pre = document.createElement("pre");
    pre.className = "diff";
    const limit = 400;
    for (const row of rows.slice(0, limit)) pre.append(diffLine(row));
    if (rows.length > limit) {
      const more = document.createElement("span");
      more.className = "gap";
      more.textContent = `… ${rows.length - limit} more rows\n`;
      pre.append(more);
    }
    section.append(pre);
  }

  /** Put the saved file's text back in the editor. */
  revert(): void {
    if (!this.file) return;
    this.open({ ...this.file, text: this.savedText }, this.savedText);
    this.hooks.changed();
  }

  private hooksFor(at: (string | number)[]): { onInput(): void; onStructure(): void } {
    return {
      onInput: () => {
        if (this.networkDoc && at.length === 3 && at[2] === "within") {
          const next = withDependents(this.networkDoc, at);
          if (next !== this.networkDoc) {
            this.networkDoc = next;
            this.hooks.changed();
            this.render();
            return;
          }
        }
        this.hooks.changed();
        this.refreshChanges();
      },
      onStructure: () => {
        this.hooks.changed();
        this.render();
      },
    };
  }

  private fillDiagnostics(target: HTMLElement): void {
    target.replaceChildren();
    const h = document.createElement("h3");
    h.textContent = "The engine's check";
    target.append(h);
    const d = this.diagnostics;
    if (!d) {
      const p = document.createElement("p");
      p.className = "muted small";
      p.textContent = "not checked yet";
      target.append(p);
      return;
    }
    if (d.error) {
      const p = document.createElement("p");
      p.className = "bad";
      p.textContent = d.error;
      target.append(p);
      return;
    }
    const list = document.createElement("ul");
    list.className = "diag";
    for (const e of d.errors ?? []) list.append(diagLine(e, "error"));
    for (const w of d.warnings ?? []) list.append(diagLine(w, "warn"));
    if (!list.childElementCount) {
      const li = document.createElement("li");
      li.className = "ok";
      li.textContent = "0 errors, 0 warnings — the engine accepts it as it stands";
      list.append(li);
    }
    target.append(list);
  }
}

/** The JSON view's last choice; the tree is the default. */
function readJsonMode(): "tree" | "text" {
  try {
    return localStorage.getItem("studio.jsonmode") === "text" ? "text" : "tree";
  } catch {
    return "tree";
  }
}

function diffLine(row: DiffRow): HTMLElement {
  const line = document.createElement("span");
  line.className = `diff-${row.kind}`;
  const mark = row.kind === "add" ? "+" : row.kind === "del" ? "−" : row.kind === "gap" ? "" : " ";
  const place = row.kind === "del" ? row.before : row.after;
  line.textContent = row.kind === "gap" ? `\n  ${row.text}\n` : `${String(place ?? "").padStart(4)} ${mark} ${row.text}\n`;
  return line;
}

function idSelect(ids: string[], value: string): HTMLSelectElement {
  const select = document.createElement("select");
  for (const id of ids) select.append(new Option(id, id));
  if (!ids.includes(value) && value) select.append(new Option(`${value} (gone)`, value));
  select.value = value;
  return select;
}

function diagLine(d: { file: string | null; line: number | null; message: string }, cls: string): HTMLLIElement {
  const li = document.createElement("li");
  li.className = cls;
  const where = [d.file, d.line].filter((x) => x !== null && x !== undefined).join(":");
  li.textContent = where ? `${where} — ${d.message}` : d.message;
  return li;
}
