// The 3D stage and its clock: the same picture the viewer draws, with the
// scrubber the trace is read on. The studio uses one stage for all three
// moods — the design's preview, a run as it happens, a trace replayed.
import { layout, type PlacedNeuron } from "./layout.ts";
import { Player } from "./player.ts";
import { EVENT_COLORS, KIND_COLORS, NetworkScene, type NeuronStats } from "./scene.ts";
import type { NetworkDesc, TraceEvent } from "./types.ts";

export interface StageEls {
  container: HTMLElement;
  scrub: HTMLInputElement;
  play: HTMLButtonElement;
  clock: HTMLOutputElement;
  speed: HTMLSelectElement;
  legend: HTMLElement;
  count: HTMLElement;
}

export class Stage {
  readonly scene: NetworkScene;
  readonly player: Player;
  current: NetworkDesc | null = null;
  private onSelect: (key: string | null) => void;
  private chosen: string | null = null;
  private last = performance.now();

  constructor(
    private els: StageEls,
    onSelect: (key: string | null) => void,
  ) {
    this.onSelect = (key) => {
      this.chosen = key;
      onSelect(key);
    };
    this.scene = new NetworkScene(els.container, this.onSelect);
    this.player = new Player({
      fire: (ev, instant) => this.scene.event(ev, instant),
      reset: () => this.scene.resetActivity(),
    });
    this.wire();
    this.legend();
    requestAnimationFrame(this.loop);
  }

  show(net: NetworkDesc): void {
    this.current = net;
    this.scene.show(layout(net));
    this.scene.select(null);
    this.sync();
  }

  clear(): void {
    this.current = null;
    this.scene.clear();
    this.player.load([]);
    this.sync();
  }

  /** A run began: the playhead starts at t = 0 on this page's clock. */
  beginLive(startedAt = performance.now()): void {
    this.player.startLive(startedAt);
    this.sync();
  }

  /** The events so far, as the engine reports them. */
  live(events: TraceEvent[]): void {
    this.player.update(events);
    this.player.catchUp(performance.now());
    this.sync();
  }

  /** The run is over: the kept trace replaces the live list. */
  finish(events: TraceEvent[]): void {
    this.player.update(events, true);
    this.player.endLive();
    this.player.playing = this.player.time < this.player.duration;
    this.sync();
  }

  /** A run ended badly (stopped, refused): the counts it left are not a state. */
  forget(): void {
    this.scene.resetActivity();
    this.sync();
  }

  /** A trace, replayed from its start. */
  replay(events: TraceEvent[]): void {
    this.player.load(events);
    this.player.playing = events.length > 0;
    this.sync();
  }

  neuron(key: string): PlacedNeuron | undefined {
    return this.scene.neuron(key);
  }

  stats(key: string): NeuronStats | undefined {
    return this.scene.stats(key);
  }

  waiting(key: string): number {
    return this.scene.waiting(key);
  }

  select(key: string | null): void {
    this.scene.select(key);
  }

  get played(): number {
    return this.player.time;
  }

  private wire(): void {
    const { play, scrub, speed } = this.els;
    play.addEventListener("click", () => {
      if (this.player.playing) this.player.playing = false;
      else {
        if (this.player.time >= this.player.duration) this.player.seek(0);
        this.player.playing = true;
      }
      this.sync();
    });
    scrub.addEventListener("input", () => {
      this.player.seek(Number(scrub.value));
      this.onSelect(this.chosen);
      this.sync();
    });
    speed.addEventListener("change", () => {
      this.player.speed = Number(speed.value);
      this.scene.speed = this.player.speed;
    });
  }

  private loop = (now: number): void => {
    this.player.tick(now, now - this.last);
    this.last = now;
    this.scene.aging(this.player.time);
    this.sync();
    requestAnimationFrame(this.loop);
  };

  private sync(): void {
    const { scrub, play, clock, count } = this.els;
    const has = this.player.events.length > 0;
    scrub.disabled = !has || this.player.live;
    play.disabled = !has || this.player.live;
    scrub.max = String(this.player.duration);
    scrub.value = String(Math.round(Math.min(this.player.time, this.player.duration)));
    clock.value = `${Math.round(this.player.time)} ms`;
    play.textContent = this.player.playing ? "❚❚" : "▶";
    play.setAttribute("aria-label", this.player.playing ? "Pause" : "Play");
    count.textContent = has ? `${this.player.fired} / ${this.player.events.length}` : "";
  }

  private legend(): void {
    const seen = new Set<string>();
    const items: [string, string][] = [];
    for (const [k, c] of [...Object.entries(KIND_COLORS), ...Object.entries(EVENT_COLORS)]) {
      if (seen.has(c)) continue;
      seen.add(c);
      items.push([k, c]);
    }
    this.els.legend.replaceChildren(
      ...items.map(([name, color]) => {
        const li = document.createElement("li");
        const dot = document.createElement("span");
        dot.className = "kind";
        dot.style.background = color;
        li.append(dot, name);
        return li;
      }),
    );
  }
}

/** One event, as a line of text: the log and the trace table share this. */
export function describeEvent(ev: TraceEvent): string {
  const to = ev.to?.join(", ") ?? "";
  switch (ev.type) {
    case "signal":
      return `signal ${ev.from} → ${to}${ev.hops ? ` (hop ${ev.hops})` : ""}`;
    case "answer":
    case "quiet":
      return `${ev.type} ${ev.from} → ${to}`;
    case "drop":
      return `drop at ${ev.neuron} (${ev.reason})`;
    case "error":
    case "unknown":
      return `${ev.type} at ${ev.neuron}: ${ev.message ?? ev.code ?? ""}`;
    case "fail":
      return `run failed: ${ev.message}`;
    case "finished":
      return `finished ${ev.status}`;
    case "ground":
      return `ground at ${ev.place}: ${ev.v}`;
    case "note":
      return `note ${ev.what}${ev.neuron ? ` at ${ev.neuron}` : ""}`;
    default:
      return ev.truncated ? `… ${ev.truncated} events in all` : ev.type;
  }
}

/** A payload's short form for a table cell. */
export function previewPayload(ev: TraceEvent): string {
  const p = ev.payload;
  if (!p) return "";
  const text = p.type === "text" ? p.text : JSON.stringify(p.data ?? "");
  return text.length > 90 ? `${text.slice(0, 90)}…` : text;
}

/** What an event's row says it touched: `from → to`, or the neuron. */
export function eventTarget(ev: TraceEvent): string {
  if (ev.from) return `${ev.from} → ${(ev.to ?? []).join(", ")}`;
  if (ev.neuron) return ev.neuron;
  if (ev.place) return ev.place;
  return "";
}
