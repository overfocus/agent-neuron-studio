// The tree's own rules: what a row says, what opens, and the path a click carries.
import { describe, expect, it } from "vitest";
import { nodeLabel, nodeSummary, opensByDefault, pathKey } from "../src/jsontree.ts";

describe("a row's one line", () => {
  it("says how much an object or an array holds", () => {
    expect(nodeSummary({ a: 1, b: 2 })).toBe("{ 2 keys }");
    expect(nodeSummary({ a: 1 })).toBe("{ 1 key }");
    expect(nodeSummary({})).toBe("{ }");
    expect(nodeSummary([1, 2, 3])).toBe("[ 3 items ]");
    expect(nodeSummary([1])).toBe("[ 1 item ]");
    expect(nodeSummary([])).toBe("[ ]");
  });

  it("quotes a string, keeps a number and a flag as they are", () => {
    expect(nodeSummary("two reviewers")).toBe('"two reviewers"');
    expect(nodeSummary(2)).toBe("2");
    expect(nodeSummary(false)).toBe("false");
    expect(nodeSummary(null)).toBe("null");
  });

  it("flattens a long string, and cuts it", () => {
    expect(nodeSummary("a\nb")).toBe('"a⏎b"');
    const long = nodeSummary("x".repeat(400));
    expect(long.endsWith('…"')).toBe(true);
    expect(long.length).toBeLessThan(140);
  });

  it("names a neuron-like object by its id", () => {
    expect(nodeLabel({ id: "vote", run: ["sh"] })).toBe("vote");
    expect(nodeLabel({ name: "vote" })).toBeNull();
    expect(nodeLabel(["vote"])).toBeNull();
  });
});

describe("what starts open", () => {
  it("opens shallow containers and closes deep ones", () => {
    expect(opensByDefault({ a: 1 }, 0)).toBe(true);
    expect(opensByDefault({ a: 1 }, 2)).toBe(true);
    expect(opensByDefault({ a: 1 }, 3)).toBe(false);
  });

  it("closes a long array, and a leaf is never open", () => {
    expect(opensByDefault(Array.from({ length: 41 }, (_, i) => i), 0)).toBe(false);
    expect(opensByDefault(Array.from({ length: 40 }, (_, i) => i), 0)).toBe(true);
    expect(opensByDefault("a leaf", 0)).toBe(false);
    expect(opensByDefault(null, 0)).toBe(false);
  });

  it("takes a caller's own limits", () => {
    expect(opensByDefault(Array.from({ length: 10 }, (_, i) => i), 0, { maxOpen: 5 })).toBe(false);
    expect(opensByDefault({ a: { b: 1 } }, 0, { expandDepth: 4 })).toBe(true);
  });
});

describe("the path a click carries", () => {
  it("spells a path the way the form's rows do", () => {
    expect(pathKey(["neurons", 2, "threshold"])).toBe("neurons.2.threshold");
    expect(pathKey([])).toBe("");
    expect(pathKey(["ground", "deposit", "on"])).toBe("ground.deposit.on");
  });
});
