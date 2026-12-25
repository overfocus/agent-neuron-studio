import { describe, expect, it } from "vitest";
import { chatNetwork, effectsIn, OUT, payloadOf, reach, Transcript } from "../src/chat.ts";
import { addLink, canonical, type Doc } from "../src/ops.ts";
import type { NetworkDesc, TraceEvent } from "../src/types.ts";

const doc: Doc = {
  version: 0,
  entry: "a",
  exit: "c",
  budget: { calls: 9 },
  neurons: [
    { id: "in", source: true },
    { id: "a", run: ["a"], cost: { calls: 1 } },
    { id: "b", run: ["b"], cost: { calls: 1 }, count: 3 },
    { id: "c", run: ["c"], cost: { calls: 1 }, effect: true },
  ],
  links: [{ from: "in", to: "a" }, { from: "a", to: "b", group: true }, { from: "a", to: "c" }],
};
const ids = (d: Doc) => (d.neurons as Doc[]).map((n) => n.id);

describe("the network a chat runs", () => {
  it("alone: runs the neuron, and nothing after it", () => {
    const net = chatNetwork(doc, "a", false)!;
    expect(ids(net.doc)).toEqual(["you", "a", "b", "c", "chat-keep"]);
    const programs = (net.doc.neurons as Doc[]).filter((n) => n.run && !(n.run as string[]).includes(OUT));
    expect(programs.map((n) => n.id)).toEqual(["a"]);
    expect((net.doc.neurons as Doc[]).find((n) => n.id === "c")!.effect).toBeUndefined();
    expect(net.sources).toEqual({ a: "you" });
  });

  it("alone: talks to one copy of a counted neuron, and a source cannot be talked to", () => {
    const net = chatNetwork(doc, "b", false)!;
    expect((net.doc.neurons as Doc[]).find((n) => n.id === "b")!.count).toBe(1);
    expect(net.doc.links).toContainEqual({ from: "you", to: "b", group: true });
    expect(chatNetwork(doc, "in", false)).toBeNull();
    expect(chatNetwork(doc, "gone", true)).toBeNull();
  });

  it("flow: keeps every neuron and link as written, and feeds each neuron", () => {
    const before = JSON.stringify(doc);
    const net = chatNetwork(doc, "a", true)!;
    expect(net.doc.neurons).toEqual(expect.arrayContaining(doc.neurons as Doc[]));
    expect(net.doc.links).toEqual(expect.arrayContaining(doc.links as Doc[]));
    expect(Object.keys(net.sources)).toEqual(["in", "a", "b", "c"]);
    expect(net.sources.in).toBe("in");
    expect(new Set(Object.values(net.sources)).size).toBe(4);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("flow: adds no listener to a ground, where one more link changes the draw", () => {
    expect(ids(chatNetwork({ ...doc, ground: { select: true } }, "a", true)!.doc)).not.toContain("chat-keep");
  });

  it("steps around a neuron that is already called you", () => {
    const net = chatNetwork({ version: 0, neurons: [{ id: "you", run: ["x"] }], links: [] }, "you", false)!;
    expect(net.sources).toEqual({ you: "you2" });
  });
});

describe("what a message reaches", () => {
  it("names the neurons that act, inside a composed one too", () => {
    expect(reach(doc, "a")).toEqual(["a", "b", "c"]);
    const net = { neurons: [{ id: "a", kind: "composed", network: { neurons: [{ id: "x", effect: true }] } }, { id: "b" }, { id: "c", effect: true }] } as unknown as NetworkDesc;
    expect(effectsIn(net, ["a", "b", "c"])).toEqual(["a", "c"]);
    expect(effectsIn(net, ["b"])).toEqual([]);
  });

  it("sends words as words unless JSON is asked for", () => {
    expect(payloadOf("12", false)).toEqual({ ok: true, payload: "12" });
    expect(payloadOf('{"a":1}', true)).toEqual({ ok: true, payload: { a: 1 } });
    expect(payloadOf("{", true).ok).toBe(false);
  });
});

describe("the transcript", () => {
  const signal = (trace: string, from = "you"): TraceEvent => ({ t: 0, type: "signal", from, trace, hops: 0 });
  const answer = (trace: string, from: string, text: string, more = {}): TraceEvent => ({ t: 1, type: "answer", from, trace, payload: { type: "text", text, ...more } });

  it("gives each answer to the message it is for, whatever order they come in", () => {
    const t = new Transcript({ a: "you", b: "you2" }, ["you", "you2", "keep"]);
    const one = t.said("a", "one");
    const two = t.said("b", "two");
    t.take(signal("1", "you"));
    t.take(signal("2", "you2"));
    expect(t.take(answer("2", "b", "hi"))).toMatchObject({ who: "neuron", neuron: "b", chat: "b", text: "hi" });
    expect([one.waiting, two.waiting]).toEqual([true, false]);
    expect(t.take({ t: 2, type: "quiet", from: "keep", trace: "1" })).toBeNull();
    expect(t.take({ t: 3, type: "error", neuron: "a", trace: "1", message: "timed out" })).toMatchObject({ who: "trouble", text: "a: timed out" });
    expect(one.waiting).toBe(false);
  });

  it("marks an answer the stream cut, and says when a message just ended", () => {
    const t = new Transcript({ a: "you" }, ["you"]);
    t.said("a", "x");
    t.take(signal("1"));
    expect(t.take(answer("1", "a-0", "long", { truncated: true }))!.cut).toEqual({ kind: "text", preview: "long" });
    t.said("a", "y");
    t.take(signal("2"));
    expect(t.take({ t: 3, type: "finished", trace: "2" })).toMatchObject({ who: "note" });
  });

  it("ends quietly after a message to an input, when the pieces behind it answered", () => {
    const t = new Transcript({ in: "in" }, []);
    const heard = t.said("in", "x");
    t.take(signal("1", "in"));
    t.take(answer("1", "a", "done"));
    expect(heard.waiting).toBe(true);
    expect(t.take({ t: 3, type: "finished", trace: "1" })).toBeNull();
    expect(heard.waiting).toBe(false);
    const lost = t.said("in", "y");
    t.take(signal("2", "in"));
    expect(t.take({ t: 5, type: "finished", trace: "2" })).toMatchObject({ who: "note", text: "No answer: the message ended here." });
    expect(lost.waiting).toBe(false);
  });
});

describe("saving", () => {
  it("keeps a link's label and group, and links a counted neuron as a group", () => {
    const kept = JSON.parse(canonical({ ...doc, links: [{ label: "why", group: true, to: "b", from: "a" }] }, { properties: { neurons: {}, links: {} } }, []));
    expect(kept.links).toEqual([{ from: "a", to: "b", label: "why", group: true }]);
    expect(addLink(doc, "b", "c").links).toContainEqual({ from: "b", to: "c", group: true });
  });
});
