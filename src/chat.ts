// Talking to one neuron, without touching the engine or the file.
//
// A message can only enter a network at a source, so a chat runs a small
// network made from the open one: a source of our own, linked to the neuron.
//
//   alone   the neuron and nothing after it. Each neuron it links to is there
//           in name only (a stub that keeps what it is sent and says nothing),
//           so a neuron that picks its own `to` still can.
//   flow    the whole network, plus a source per neuron: an answer travels on.
//
// The engine cuts a payload to 2000 characters in its stream. The stubs, and
// in `flow` one extra listener, keep what they are sent whole, and the bridge
// finds the long answer there.
import { linksOf, neuronsOf, uniqueId, type Doc } from "./ops.ts";
import type { NetworkDesc, NeuronDesc, TraceEvent } from "./types.ts";
import { isNetwork } from "./types.ts";

/** The bridge puts the chat's own folder here. */
export const OUT = "@chat-out@";
const KEEP = ["sh", "-c", 'cat > "$0/$$.json"', OUT];

export interface ChatNetwork {
  doc: Doc;
  /** The source to inject into, by the neuron the message is for. */
  sources: Record<string, string>;
  /** Neurons that are not the network's own: never shown as somebody talking. */
  props: string[];
}

export function chatNetwork(doc: Doc, id: string, flow: boolean): ChatNetwork | null {
  const all = neuronsOf(doc);
  const target = all.find((n) => n.id === id);
  if (!target) return null;
  const free = Object.fromEntries(Object.keys((doc.budget as object | undefined) ?? {}).map((unit) => [unit, 0]));
  const keeper = (name: string, extra: Doc = {}): Doc => ({ id: name, run: KEEP, ...(doc.budget ? { cost: free } : {}), ...extra });
  const link = (from: string, to: string, group: boolean) => (group ? { from, to, group: true } : { from, to });
  const base: Doc = { version: doc.version ?? 0, name: "chat" };
  if (doc.budget) base.budget = doc.budget;

  if (!flow) {
    if (target.source) return null;
    const counted = target.count !== undefined;
    const next = [...new Set(linksOf(doc).filter((l) => l.from === id && l.to !== id).map((l) => l.to))];
    const taken: Doc = { neurons: [target, ...next.map((n) => ({ id: n }))] };
    const you = uniqueId(taken, "you");
    const keep = uniqueId(taken, "chat-keep");
    // One copy of a counted neuron is enough to talk to.
    const self = counted ? { ...target, count: 1 } : target;
    const stubs = next.map((n) => {
      const real = all.find((x) => x.id === n);
      return keeper(n, real?.count !== undefined ? { count: counted ? 1 : Math.min(Number(real.count), 20) } : {});
    });
    base.neurons = [{ id: you, source: true }, self, ...stubs, keeper(keep)];
    base.links = [
      link(you, id, counted),
      ...linksOf(doc).filter((l) => l.from === id && l.to === id),
      ...stubs.map((s) => link(id, String(s.id), counted || s.count !== undefined)),
      link(id, keep, counted),
    ];
    return { doc: base, sources: { [id]: you }, props: [you, keep, ...next] };
  }

  const names: Doc = { neurons: [...all] };
  const sources: Record<string, string> = {};
  const added: Doc[] = [];
  const links: Doc[] = [];
  const claim = (base: string) => {
    const name = uniqueId(names, base);
    (names.neurons as Doc[]).push({ id: name });
    return name;
  };
  for (const n of all) {
    const nid = String(n.id);
    if (n.source) {
      sources[nid] = nid;
      continue;
    }
    const you = claim("you");
    sources[nid] = you;
    added.push({ id: you, source: true });
    links.push(link(you, nid, n.count !== undefined));
  }
  // The listener is one more link, and a ground draws one link of a neuron's:
  // there it would change where answers go, so a long one stays shortened.
  const props = added.map((n) => String(n.id));
  if (!doc.ground) {
    const keep = claim("chat-keep");
    props.push(keep);
    added.push(keeper(keep));
    for (const n of all) if (!n.source) links.push(link(String(n.id), keep, n.count !== undefined));
  }
  if (doc.ground) base.ground = doc.ground;
  base.neurons = [...all, ...added];
  base.links = [...linksOf(doc), ...links];
  return { doc: base, sources, props };
}

/** Every neuron a message to `id` can reach, itself first. */
export function reach(doc: Doc, id: string): string[] {
  const seen = [id];
  for (const at of seen) for (const l of linksOf(doc)) if (l.from === at && !seen.includes(l.to)) seen.push(l.to);
  return seen;
}

/** The neurons among `ids` that act on the world, as the engine describes them (a composed one if anything inside does). */
export function effectsIn(net: NetworkDesc, ids: string[]): string[] {
  const acts = (n: NeuronDesc): boolean => !!n.effect || (isNetwork(n.network) && n.network.neurons.some(acts));
  return ids.filter((id) => net.neurons.some((n) => (n.id === id || copyOf(n.id, id)) && acts(n)));
}

/** `worker-3` is a copy of the counted entry `worker`. */
export function copyOf(event: string, id: string): boolean {
  return event.startsWith(`${id}-`) && /^\d+$/.test(event.slice(id.length + 1));
}

/** What a message is sent as: the words, or the JSON they spell. */
export function payloadOf(text: string, asJson: boolean): { ok: true; payload: unknown } | { ok: false; error: string } {
  if (!asJson) return { ok: true, payload: text };
  try {
    return { ok: true, payload: JSON.parse(text) as unknown };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export interface Line {
  who: "you" | "neuron" | "note" | "trouble";
  neuron?: string;
  text: string;
  /** The neuron the message was for: a transcript each. */
  chat: string;
  /** Mine: nothing has come back yet. */
  waiting?: boolean;
  /** Cut by the stream: what the bridge looks the whole one up by. */
  cut?: { kind: "text" | "json"; preview: string };
}

/** Turns a run's events into lines of talk. */
export class Transcript {
  readonly lines: Line[] = [];
  private queued = new Map<string, Line[]>();
  private traces = new Map<string, Line>();
  /** Messages something came back for. An input never answers itself: the pieces behind it do. */
  private heard = new Set<Line>();

  constructor(
    private sources: Record<string, string>,
    private props: string[],
  ) {}

  said(chat: string, text: string): Line {
    const line: Line = { who: "you", chat, text, waiting: true };
    this.lines.push(line);
    const source = this.sources[chat];
    this.queued.set(source, [...(this.queued.get(source) ?? []), line]);
    return line;
  }

  /** The line an event became, when it became one. */
  take(e: TraceEvent): Line | null {
    // A root signal of ours: the next message we sent through that source.
    if (e.type === "signal" && e.hops === 0 && e.from && e.trace) {
      const mine = this.queued.get(e.from)?.shift();
      if (mine) this.traces.set(e.trace, mine);
      return null;
    }
    const mine = e.trace ? this.traces.get(e.trace) : undefined;
    if (!mine) return null;
    const who = (e.type === "answer" || e.type === "quiet" ? e.from : e.neuron) ?? "";
    if (e.type === "finished") {
      this.traces.delete(e.trace!);
      const answered = this.heard.delete(mine) || !mine.waiting;
      mine.waiting = false;
      if (answered) return null;
      return this.add({ who: "note", chat: mine.chat, text: "No answer: the message ended here." });
    }
    if (this.props.includes(who) || this.props.some((p) => copyOf(who, p))) return null;
    const own = who === mine.chat || copyOf(who, mine.chat);
    // A neuron that waits for several inputs answers them all at once.
    const settle = () => {
      this.heard.add(mine);
      if (own) for (const l of this.lines) if (l.chat === mine.chat && l.who === "you") l.waiting = false;
    };
    if (e.type === "answer") {
      settle();
      return this.add({ who: "neuron", neuron: who, chat: mine.chat, ...wording(e) });
    }
    if (e.type === "quiet") {
      settle();
      return this.add({ who: "note", neuron: who, chat: mine.chat, text: `${who} had nothing to say.` });
    }
    if (e.type === "error" || e.type === "unknown" || e.type === "fail") {
      settle();
      return this.add({ who: "trouble", neuron: who, chat: mine.chat, text: `${who}: ${e.message ?? e.code ?? e.type}` });
    }
    if (e.type === "drop") {
      settle();
      return this.add({ who: "note", neuron: who, chat: mine.chat, text: `${who} did not take it (${e.reason ?? "dropped"}).` });
    }
    return null;
  }

  add(line: Line): Line {
    this.lines.push(line);
    return line;
  }

  /** The run is over: nothing is waiting any more. */
  close(): void {
    for (const l of this.lines) l.waiting = false;
    this.traces.clear();
    this.queued.clear();
    this.heard.clear();
  }
}

function wording(e: TraceEvent): { text: string; cut?: Line["cut"] } {
  const p = e.payload;
  if (!p) return { text: "" };
  if (p.type === "text") return p.truncated ? { text: p.text, cut: { kind: "text", preview: p.text } } : { text: p.text };
  if (p.data === undefined && p.preview !== undefined) return { text: p.preview, cut: { kind: "json", preview: p.preview } };
  return { text: said(p.data) };
}

/** JSON as a person reads it; a string as itself. */
export function said(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}
