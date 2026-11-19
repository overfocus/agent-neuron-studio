// The trace table: every event of the run, filterable, with the payload of
// the row you pick. Double-click a row to put the playhead on it.
import { api } from "./api.ts";
import { jsonTree } from "./jsontree.ts";
import { describeEvent, eventTarget, previewPayload } from "./stage.ts";
import type { TraceEvent } from "./types.ts";

export interface TraceEls {
  filter: HTMLInputElement;
  errors: HTMLInputElement;
  body: HTMLElement;
  count: HTMLElement;
  detail: HTMLElement;
  load: HTMLButtonElement;
  play: HTMLButtonElement;
}

export interface TraceHooks {
  /** The row's time: move the drawing's playhead there. */
  seek(t: number): void;
  replay(events: TraceEvent[]): void;
  status(text: string, error?: boolean): void;
}

const TROUBLE = new Set(["error", "unknown", "fail", "drop"]);

export class TraceView {
  private events: TraceEvent[] = [];
  private label = "";
  private chosen: TraceEvent | null = null;

  constructor(
    private els: TraceEls,
    private hooks: TraceHooks,
  ) {
    els.filter.addEventListener("input", () => this.render());
    els.errors.addEventListener("change", () => this.render());
    els.play.addEventListener("click", () => this.hooks.replay(this.events));
    els.load.addEventListener("click", () => void this.load());
  }

  setEvents(events: TraceEvent[], label: string): void {
    this.events = events;
    this.label = label;
    this.chosen = null;
    this.els.detail.hidden = true;
    this.render();
  }

  get count(): number {
    return this.events.length;
  }

  private async load(): Promise<void> {
    const ref = window.prompt("A trace file, as root:path (a run's trace is under <root>:.studio/runs/…)", "");
    if (ref) await this.loadRef(ref);
  }

  /** Read a trace file (root:relative) into the table, and replay it on the stage. */
  async loadRef(ref: string): Promise<void> {
    try {
      const body = await api.trace(ref);
      if (body.isError || !body.body.events) {
        this.hooks.status(body.body.error ?? "that is not a trace", true);
        return;
      }
      this.setEvents(body.body.events, ref);
      this.hooks.replay(body.body.events);
      this.hooks.status(`${ref}: ${body.body.events.length} events`);
    } catch (e) {
      this.hooks.status((e as Error).message, true);
    }
  }

  private render(): void {
    const filter = this.els.filter.value.trim().toLowerCase();
    const troubleOnly = this.els.errors.checked;
    const body = this.els.body;
    body.replaceChildren();
    let shown = 0;
    const rows: HTMLTableRowElement[] = [];
    this.events.forEach((ev) => {
      if (troubleOnly && !TROUBLE.has(ev.type)) return;
      const where = eventTarget(ev);
      const what = describeEvent(ev);
      const preview = previewPayload(ev);
      if (filter && !`${ev.type} ${where} ${what} ${preview}`.toLowerCase().includes(filter)) return;
      shown++;
      const tr = document.createElement("tr");
      tr.className = `ev-${ev.type}`;
      if (ev === this.chosen) tr.classList.add("chosen");
      const t = document.createElement("td");
      t.textContent = String(ev.t);
      const type = document.createElement("td");
      type.textContent = ev.type;
      const at = document.createElement("td");
      at.textContent = where;
      const desc = document.createElement("td");
      desc.textContent = preview ? `${what} · ${preview}` : what;
      tr.append(t, type, at, desc);
      tr.onclick = () => this.pick(ev);
      tr.ondblclick = () => this.hooks.seek(ev.t);
      rows.push(tr);
    });
    body.append(...rows);
    this.els.count.textContent = this.events.length ? `${shown} / ${this.events.length} events · ${this.label}` : "no trace yet: run a network, or load one";
  }

  private pick(ev: TraceEvent): void {
    this.chosen = ev;
    const d = this.els.detail;
    d.hidden = false;
    d.replaceChildren();
    const h = document.createElement("h3");
    h.textContent = `${ev.t} ms · ${ev.type} · ${eventTarget(ev)}`;
    d.append(h, jsonTree(ev, { expandDepth: 2 }));
    const raw = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "raw JSON";
    const pre = document.createElement("pre");
    pre.textContent = JSON.stringify(ev, null, 2);
    raw.append(summary, pre);
    d.append(raw);
    const seek = document.createElement("button");
    seek.type = "button";
    seek.textContent = `put the playhead at ${ev.t} ms`;
    seek.onclick = () => this.hooks.seek(ev.t);
    d.append(seek);
    this.render();
  }
}
