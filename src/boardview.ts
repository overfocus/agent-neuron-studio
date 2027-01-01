// The puzzle board: the open network as pieces that click together.
//
// Every move is an edit of the same document the Design form holds; the engine
// still says whether the result is a network. Dropping a piece beside a tab
// links it, pulling it away unlinks it, and the round port on a piece draws a
// cord for the links that have no seat (a join, a loop).
import { forestOf, groupOf, H, outline, place, PORT, SNAP, snapFor, tabsOf, openTab, W, type Forest, type Placed, type Point } from "./board.ts";
import { addLink, kindOf, linksOf, neuronsOf, removeLink, removeNeuron, uniqueId, type Doc } from "./ops.ts";
import { blankOf, type KindSpec } from "./schema.ts";
import { listPlace } from "./listplace.ts";

const NS = "http://www.w3.org/2000/svg";
export const KIND_COLOR: Record<string, string> = {
  source: "#39ff00", run: "#ff9f43", serve: "#22d3ee", http: "#facc15", human: "#f472b6", network: "#a78bfa", neuron: "#a78bfa",
};
const KIND_WORDS: Record<string, [string, string]> = {
  source: ["Input", "where messages enter"],
  run: ["Program", "starts for each message"],
  serve: ["Service", "stays running, remembers"],
  http: ["Web API", "calls an address"],
  human: ["Person", "asks someone to answer"],
  network: ["Network", "a whole network inside"],
  neuron: ["Neuron file", "a piece kept in its own file"],
};

export interface BoardHooks {
  doc(): Doc | null;
  path(): string | null;
  selected(): string | null;
  select(id: string): void;
  /** Take an edited document, and put this neuron forward. */
  apply(doc: Doc, select: string | null): void;
  status(text: string): void;
}

type Extra = { neuron?: string; name?: string };

export class BoardView {
  private kinds: KindSpec[] = [];
  private svg = el("svg", { class: "board", role: "group", "aria-label": "The network as puzzle pieces" });
  private world = el("g");
  private view = { x: 40, y: 40, k: 1 };
  private forest: Forest = forestOf([], []);
  private placed = new Map<string, Placed>();
  private origins: Record<string, Point> = {};
  private from: string | null = null;
  private undos: { before: Doc; after: string; origins: Record<string, Point> }[] = [];
  private pieces: { name: string; rel: string }[] = [];
  private palette = document.createElement("div");
  private files = document.createElement("div");
  private filter = document.createElement("input");
  private undoBtn = button("Undo", () => this.undo());
  private empty = document.createElement("p");

  constructor(
    private box: HTMLElement,
    paletteBox: HTMLElement,
    private hooks: BoardHooks,
  ) {
    this.svg.append(this.world);
    const tools = document.createElement("div");
    tools.className = "board-tools";
    this.undoBtn.title = "undo the last move on the board (⌘Z)";
    tools.append(this.undoBtn, button("−", () => this.zoom(1 / 1.2), "zoom out"), button("+", () => this.zoom(1.2), "zoom in"), button("Fit", () => this.fit()));
    this.empty.className = "board-empty";
    box.append(this.svg, tools, this.empty);
    this.filter.type = "search";
    this.filter.placeholder = "find a piece…";
    this.filter.setAttribute("aria-label", "Find a neuron file");
    this.filter.oninput = () => this.drawFiles();
    paletteBox.append(this.palette);
    this.svg.addEventListener("pointerdown", (e) => this.pan(e));
    this.svg.addEventListener("wheel", (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) this.zoom(Math.exp(-e.deltaY / 200), [e.clientX, e.clientY]);
      else {
        this.view.x -= e.deltaX;
        this.view.y -= e.deltaY;
        this.look();
      }
    }, { passive: false });
  }

  setKinds(kinds: KindSpec[]): void {
    this.kinds = kinds;
    this.palette.replaceChildren(heading("Pieces"));
    // A neuron file needs a file to name: those are listed on their own below.
    for (const k of kinds) if (k.kind !== "neuron") {
      const [name, words] = KIND_WORDS[k.kind] ?? [k.label, ""];
      this.palette.append(this.chip(k.kind, name, words, {}));
    }
    this.files.className = "piece-files";
    this.palette.append(heading("From your files"), this.filter, this.files);
  }

  setPieces(pieces: { name: string; rel: string }[]): void {
    this.pieces = pieces;
    this.drawFiles();
  }

  private drawFiles(): void {
    const want = this.filter.value.trim().toLowerCase();
    const hits = this.pieces.filter((p) => p.rel.toLowerCase().includes(want));
    this.files.replaceChildren(...hits.slice(0, 60).map((p) => this.chip("neuron", p.name, p.rel, { neuron: p.rel, name: p.name })));
    if (hits.length) return;
    const none = document.createElement("p");
    none.className = "muted small";
    none.textContent = this.pieces.length ? "no piece by that name" : "no neuron files in this workspace yet";
    this.files.append(none);
  }

  // -- The palette ----------------------------------------------------------

  private chip(kind: string, name: string, words: string, extra: Extra): HTMLElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip-piece";
    b.style.setProperty("--kind", KIND_COLOR[kind] ?? "#b4b4bc");
    b.title = `${words} — drag it onto the board, or click to add it`;
    const strong = document.createElement("strong");
    strong.textContent = name;
    const small = document.createElement("small");
    small.textContent = words;
    b.append(strong, small);
    let dragged = false;
    b.onclick = () => {
      if (!dragged) this.add(kind, extra, null, null);
      dragged = false;
    };
    b.onpointerdown = (e) => {
      if (e.button !== 0 || !this.hooks.doc()) return;
      dragged = false;
      let ghost: HTMLElement | null = null;
      let snap: ReturnType<BoardView["snapNew"]> = null;
      this.track(e, (x, y, far) => {
        if (!far && !ghost) return;
        dragged = true;
        if (!ghost) {
          ghost = b.cloneNode(true) as HTMLElement;
          ghost.classList.add("ghost");
          document.body.append(ghost);
        }
        ghost.style.transform = `translate(${x - 20}px, ${y - 24}px)`;
        snap = this.over(x, y) ? this.snapNew(this.toWorld(x, y), kind) : null;
        this.hint(snap?.at ?? null);
      }, (x, y, ok) => {
        ghost?.remove();
        this.hint(null);
        if (dragged && ok && this.over(x, y)) {
          const p = this.toWorld(x, y);
          this.add(kind, extra, [p[0] - 20, p[1] - PORT], snap);
        }
        // The click that ends a drag comes after this, or not at all.
        window.setTimeout(() => (dragged = false), 0);
      });
    };
    return b;
  }

  /** What a piece from the palette would click into, held at this point. */
  private snapNew(p: Point, kind: string): { from?: string; to?: string; at: Point } | null {
    let best: { from?: string; to?: string; at: Point } | null = null;
    let near = SNAP;
    const offer = (at: Point, x: number, end: { from?: string; to?: string }) => {
      const d = Math.hypot(at[0] - x, at[1] - p[1]);
      if (d < near) [near, best] = [d, { ...end, at }];
    };
    for (const id of this.placed.keys()) {
      if (kind !== "source") offer(openTab(this.forest, this.placed, id), p[0] - 20, { from: id });
      const at = this.placed.get(id)!;
      if (!this.forest.parent.has(id) && this.takes(id)) offer([at.x, at.y + PORT], p[0] - 20 + W, { to: id });
    }
    return best;
  }

  private add(kind: string, extra: Extra, at: Point | null, snap: { from?: string; to?: string } | null): void {
    const doc = this.hooks.doc();
    if (!doc) return this.hooks.status("open a network first, or start a new one");
    const name = (extra.name ?? (KIND_WORDS[kind]?.[0] ?? kind).toLowerCase()).replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^[^A-Za-z]+/, "").slice(0, 60) || "piece";
    const id = uniqueId(doc, name);
    const entry = blankOf(this.kinds, kind, id);
    if (extra.neuron) entry.neuron = extra.neuron;
    let next = structuredClone(doc) as Doc;
    next.neurons = [...neuronsOf(next), entry];
    if (snap?.from) next = addLink(next, snap.from, id);
    if (snap?.to) next = addLink(next, id, snap.to);
    const origins = { ...this.origins };
    if (at && !snap?.from) origins[id] = snap?.to ? [this.placed.get(snap.to)!.x - W, this.placed.get(snap.to)!.y] : at;
    this.commit(next, id, origins);
    if (!at) this.reveal(id);
  }

  // -- Edits ----------------------------------------------------------------

  private commit(next: Doc, select: string | null, origins = this.origins): void {
    const before = this.hooks.doc();
    if (!before) return;
    this.undos.push({ before: structuredClone(before), after: JSON.stringify(next), origins: this.origins });
    if (this.undos.length > 100) this.undos.shift();
    this.origins = origins;
    this.hooks.apply(next, select);
    this.keepOrigins();
  }

  undo(): void {
    const last = this.undos.pop();
    if (!last) return;
    this.origins = last.origins;
    this.hooks.apply(last.before, null);
    this.keepOrigins();
  }

  remove(id: string): void {
    const doc = this.hooks.doc();
    if (doc && neuronsOf(doc).some((n) => n.id === id)) this.commit(removeNeuron(doc, id), null);
  }

  link(from: string, to: string): void {
    const doc = this.hooks.doc();
    if (doc) this.commit(addLink(doc, from, to), this.hooks.selected());
  }

  unlink(index: number): void {
    const doc = this.hooks.doc();
    if (doc) this.commit(removeLink(doc, index), this.hooks.selected());
  }

  private takes(id: string): boolean {
    const n = neuronsOf(this.hooks.doc() ?? {}).find((x) => x.id === id);
    return !!n && !n.source;
  }

  // -- Drawing --------------------------------------------------------------

  sync(): void {
    const doc = this.hooks.doc();
    const path = this.hooks.path();
    const opened = path !== this.from;
    if (opened) {
      this.from = path;
      this.undos = [];
      this.origins = readOrigins(path);
    }
    // The form edited it since: undoing past that would take those words away.
    if (doc && this.undos.length && this.undos.at(-1)!.after !== JSON.stringify(doc)) this.undos = [];
    this.undoBtn.disabled = !this.undos.length;
    const neurons = neuronsOf(doc ?? {});
    const ids = [...new Set(neurons.map((n) => String(n.id)))];
    this.forest = forestOf(ids, linksOf(doc ?? {}));
    this.placed = place(this.forest, this.origins);
    this.empty.hidden = neurons.length > 0;
    this.empty.replaceChildren(...(doc ? ["Drag a piece here to begin."] : ["Open a network ", ...listPlace(), ", or start a new one."]));
    this.draw();
    if (opened) this.fit();
  }

  private draw(): void {
    const doc = this.hooks.doc() ?? {};
    const focus = document.activeElement?.closest?.("[data-piece]")?.getAttribute("data-piece");
    const links = linksOf(doc);
    this.world.replaceChildren();
    // Deepest first, so a parent's knob lies over the notch it fills.
    const order = [...this.placed].sort((a, b) => b[1].x - a[1].x);
    for (const [id] of order) this.world.append(this.piece(neuronsOf(doc).find((n) => n.id === id)!, id));
    for (const i of this.forest.cords) this.world.append(this.cord(links[i].from, links[i].to, i));
    this.look();
    if (focus) this.node(focus)?.focus();
  }

  private piece(entry: Doc, id: string): SVGElement {
    const p = this.placed.get(id)!;
    const kind = kindOf(this.kinds, entry);
    const g = el("g", {
      "data-piece": id, class: `piece${this.hooks.selected() === id ? " chosen" : ""}`, transform: `translate(${p.x} ${p.y})`,
      tabindex: "0", role: "button", "aria-label": `${id}, ${KIND_WORDS[kind]?.[0] ?? kind}`,
    });
    g.style.setProperty("--kind", KIND_COLOR[kind] ?? "#b4b4bc");
    g.append(el("path", { class: "body", d: outline(p.h, !entry.source, tabsOf(this.forest, id)) }));
    const words = (y: number, cls: string, text: string, max: number) => {
      const t = el("text", { x: "20", y: String(y), class: cls });
      t.textContent = text.length > max ? `${text.slice(0, max - 1)}…` : text;
      g.append(t);
    };
    words(26, "name", id, 19);
    words(44, "sort", `${KIND_WORDS[kind]?.[0] ?? kind}${entry.effect ? " · acts for real" : ""}`, 28);
    const told = detail(entry, kind);
    words(59, told.missing ? "does missing" : "does", told.text, 25);
    const title = el("title");
    title.textContent = [id, entry.description, told.text].filter(Boolean).join("\n");
    const port = el("circle", { class: "port", cx: String(W - 16), cy: String(p.h - 14), r: "6" });
    const tip = el("title");
    tip.textContent = "drag to another piece to link them with a cord";
    port.append(tip);
    port.addEventListener("pointerdown", (e) => this.drawCord(e as PointerEvent, id));
    g.append(title, port);
    g.addEventListener("pointerdown", (e) => this.lift(e as PointerEvent, id));
    g.addEventListener("keydown", (e) => {
      const key = (e as KeyboardEvent).key;
      if (key === "Enter" || key === " ") this.hooks.select(id);
      else if (key === "Delete" || key === "Backspace") this.remove(id);
      else return;
      e.preventDefault();
    });
    return g;
  }

  private cordPath(a: Point, b: Point): string {
    const bend = Math.max(50, Math.abs(b[0] - a[0]) / 3);
    return `M${a[0]} ${a[1]} C${a[0] + bend} ${a[1] + 46} ${b[0] - bend} ${b[1] - 60} ${b[0]} ${b[1]}`;
  }

  private cord(from: string, to: string, index: number): SVGElement {
    const a = this.placed.get(from)!;
    const b = this.placed.get(to)!;
    const d = this.cordPath([a.x + W - 16, a.y + a.h - 14], [b.x + 14, b.y + 2]);
    const entry = neuronsOf(this.hooks.doc() ?? {}).find((n) => n.id === from);
    const g = el("g", { class: "cord", tabindex: "0", role: "button", "aria-label": `cord from ${from} to ${to}: press Delete to cut it` });
    g.style.setProperty("--kind", KIND_COLOR[entry ? kindOf(this.kinds, entry) : "run"] ?? "#b4b4bc");
    const title = el("title");
    title.textContent = `${from} → ${to} — click to cut`;
    g.append(title, el("path", { class: "grab", d }), el("path", { class: "line", d }), el("circle", { cx: String(b.x + 14), cy: String(b.y + 2), r: "5" }));
    g.addEventListener("pointerdown", (e) => e.stopPropagation());
    g.addEventListener("click", () => this.unlink(index));
    g.addEventListener("keydown", (e) => {
      if (["Delete", "Backspace", "Enter"].includes((e as KeyboardEvent).key)) {
        e.preventDefault();
        this.unlink(index);
      }
    });
    return g;
  }

  /** Light a piece up: something just reached it, or it just spoke. */
  flash(event: string, how: "in" | "out" | "bad"): void {
    const id = this.placed.has(event) ? event : event.replace(/-\d+$/, "");
    const node = this.node(id);
    if (!node) return;
    node.classList.remove("lit-in", "lit-out", "lit-bad");
    void node.getBoundingClientRect();
    node.classList.add(`lit-${how}`);
    if (how !== "in") window.setTimeout(() => node.classList.remove(`lit-${how}`), 900);
  }

  private node(id: string): SVGElement | null {
    return this.world.querySelector<SVGElement>(`[data-piece="${CSS.escape(id)}"]`);
  }

  // -- The pointer ----------------------------------------------------------

  /** Follow one press to its end. `far` turns true once it is a drag. */
  private track(e: PointerEvent, move: (x: number, y: number, far: boolean) => void, end: (x: number, y: number, ok: boolean) => void): void {
    const [sx, sy] = [e.clientX, e.clientY];
    let far = false;
    const onMove = (m: PointerEvent) => {
      if (m.pointerId !== e.pointerId) return;
      far ||= Math.hypot(m.clientX - sx, m.clientY - sy) > 5;
      move(m.clientX, m.clientY, far);
    };
    const stop = (x: number, y: number, ok: boolean) => {
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", onUp);
      removeEventListener("pointercancel", onCancel);
      removeEventListener("keydown", onKey, true);
      end(x, y, ok);
    };
    const onUp = (m: PointerEvent) => m.pointerId === e.pointerId && stop(m.clientX, m.clientY, true);
    const onCancel = (m: PointerEvent) => m.pointerId === e.pointerId && stop(sx, sy, false);
    const onKey = (k: KeyboardEvent) => {
      if (k.key !== "Escape") return;
      k.stopPropagation();
      stop(sx, sy, false);
    };
    addEventListener("pointermove", onMove);
    addEventListener("pointerup", onUp);
    addEventListener("pointercancel", onCancel);
    addEventListener("keydown", onKey, true);
  }

  private lift(e: PointerEvent, id: string): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    const group = groupOf(this.forest, id);
    const start: Point = [e.clientX, e.clientY];
    let by: Point = [0, 0];
    let snap: ReturnType<typeof snapFor> = null;
    let moved = false;
    this.track(e, (x, y, far) => {
      if (!far) return;
      if (!moved) {
        moved = true;
        // Over everything else, in the order they were drawn.
        for (const node of [...this.world.children]) if (group.includes(node.getAttribute("data-piece") ?? "")) {
          node.classList.add("lifted");
          this.world.append(node);
        }
        for (const c of this.world.querySelectorAll(".cord")) c.classList.add("away");
      }
      by = [(x - start[0]) / this.view.k, (y - start[1]) / this.view.k];
      for (const g of group) {
        const p = this.placed.get(g)!;
        this.node(g)?.setAttribute("transform", `translate(${p.x + by[0]} ${p.y + by[1]})`);
      }
      snap = snapFor(this.forest, this.placed, id, by, (n) => this.takes(n));
      this.hint(snap?.at ?? null);
    }, (_x, _y, ok) => {
      this.hint(null);
      if (!moved) return void (ok && this.hooks.select(id));
      if (!ok) return this.draw();
      this.drop(id, by, snap);
    });
  }

  private drop(id: string, by: Point, snap: ReturnType<typeof snapFor>): void {
    const doc = this.hooks.doc()!;
    const old = this.forest.parent.get(id);
    const me = this.placed.get(id)!;
    if (snap && snap.to === id && snap.from === old) return this.draw();
    let next = doc;
    if (old) next = removeLink(next, linksOf(next).findIndex((l) => l.from === old && l.to === id));
    const origins = { ...this.origins };
    delete origins[id];
    if (snap) {
      next = addLink(next, snap.from, snap.to);
      if (snap.to !== id) {
        // The loose piece it clicked onto stays put: the group comes to it.
        const tab = openTab(this.forest, this.placed, snap.from);
        origins[id] = [me.x + snap.at[0] - tab[0], me.y + snap.at[1] - tab[1]];
      }
    } else origins[id] = [me.x + by[0], me.y + by[1]];
    if (next === doc) {
      // Only its place on the board changed: nothing in the file did.
      this.origins = origins;
      this.keepOrigins();
      return this.sync();
    }
    this.commit(next, id, origins);
  }

  private drawCord(e: PointerEvent, from: string): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    const p = this.placed.get(from)!;
    const line = el("path", { class: "cord-new" });
    this.world.append(line);
    let to: string | null = null;
    this.track(e, (x, y) => {
      const at = this.toWorld(x, y);
      line.setAttribute("d", this.cordPath([p.x + W - 16, p.y + p.h - 14], at));
      this.node(to ?? "")?.classList.remove("target");
      to = [...this.placed].find(([id, q]) => at[0] >= q.x && at[0] <= q.x + W && at[1] >= q.y && at[1] <= q.y + q.h && this.takes(id))?.[0] ?? null;
      if (to) this.node(to)?.classList.add("target");
    }, (_x, _y, ok) => {
      line.remove();
      this.node(to ?? "")?.classList.remove("target");
      if (ok && to && to !== from) this.link(from, to);
    });
  }

  private pan(e: PointerEvent): void {
    if (e.button !== 0) return;
    const at = { ...this.view };
    this.track(e, (x, y) => {
      this.view.x = at.x + x - e.clientX;
      this.view.y = at.y + y - e.clientY;
      this.look();
    }, () => {});
  }

  private hint(at: Point | null): void {
    this.world.querySelector(".snap")?.remove();
    if (at) this.world.append(el("circle", { class: "snap", cx: String(at[0]), cy: String(at[1]), r: "17" }));
  }

  // -- The view -------------------------------------------------------------

  private look(): void {
    this.world.setAttribute("transform", `translate(${this.view.x} ${this.view.y}) scale(${this.view.k})`);
  }

  private toWorld(x: number, y: number): Point {
    const r = this.svg.getBoundingClientRect();
    return [(x - r.left - this.view.x) / this.view.k, (y - r.top - this.view.y) / this.view.k];
  }

  private over(x: number, y: number): boolean {
    const r = this.box.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  private zoom(by: number, at?: Point): void {
    const r = this.svg.getBoundingClientRect();
    const [cx, cy] = at ? [at[0] - r.left, at[1] - r.top] : [r.width / 2, r.height / 2];
    const k = Math.min(2.5, Math.max(0.2, this.view.k * by));
    this.view.x = cx - ((cx - this.view.x) * k) / this.view.k;
    this.view.y = cy - ((cy - this.view.y) * k) / this.view.k;
    this.view.k = k;
    this.look();
  }

  fit(): void {
    const r = this.svg.getBoundingClientRect();
    if (!r.width || !this.placed.size) return;
    const all = [...this.placed.values()];
    const [x0, y0] = [Math.min(...all.map((p) => p.x)), Math.min(...all.map((p) => p.y))];
    const [x1, y1] = [Math.max(...all.map((p) => p.x + W)), Math.max(...all.map((p) => p.y + p.h))];
    const k = Math.min(1.15, (r.width - 80) / (x1 - x0), (r.height - 110) / (y1 - y0));
    this.view = { k: Math.max(0.2, k), x: 0, y: 0 };
    this.view.x = (r.width - (x1 - x0) * this.view.k) / 2 - x0 * this.view.k;
    this.view.y = (r.height - (y1 - y0) * this.view.k) / 2 - y0 * this.view.k;
    this.look();
  }

  /** Bring a piece into sight when it landed out of it. */
  private reveal(id: string): void {
    const p = this.placed.get(id);
    const r = this.svg.getBoundingClientRect();
    if (!p) return;
    const x = p.x * this.view.k + this.view.x;
    const y = p.y * this.view.k + this.view.y;
    if (x < 0 || y < 0 || x + W * this.view.k > r.width || y + H * this.view.k > r.height) this.fit();
  }

  private keepOrigins(): void {
    if (!this.from) return;
    try {
      localStorage.setItem(`studio.board:${this.from}`, JSON.stringify(this.origins));
    } catch {
      /* no storage: the clusters are laid out afresh next time */
    }
  }
}

/** The line under a piece's name: what it runs, or what it still needs. */
function detail(entry: Doc, kind: string): { text: string; missing: boolean } {
  const value = entry[kind];
  if (kind === "source" || kind === "human") return { text: String(entry.description ?? ""), missing: false };
  // A composed piece may be a team rather than a file (decision 0049).
  if (kind === "network" && value && typeof value === "object") {
    const team = value as Doc;
    const helpers = String(team.helpers ?? "").trim();
    if (!helpers) return { text: "needs a list of helpers", missing: true };
    return { text: `a team of at most ${team.most} from ${helpers}`, missing: false };
  }
  const text = Array.isArray(value) ? value.join(" ") : String(value ?? "");
  if (text.trim()) return { text, missing: false };
  return { text: kind === "http" ? "needs an address" : kind === "network" || kind === "neuron" ? "needs a file" : "needs a command", missing: true };
}

function readOrigins(path: string | null): Record<string, Point> {
  try {
    return JSON.parse(localStorage.getItem(`studio.board:${path}`) ?? "{}") as Record<string, Point>;
  } catch {
    return {};
  }
}

function el(name: string, attrs: Record<string, string> = {}): SVGElement {
  const node = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function button(text: string, act: () => void, label?: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  if (label) b.setAttribute("aria-label", label);
  b.onclick = act;
  return b;
}

function heading(text: string): HTMLElement {
  const h = document.createElement("h3");
  h.textContent = text;
  return h;
}
