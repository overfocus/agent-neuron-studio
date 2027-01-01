// The field surface and the document operations, against the real schemas.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  blankOf,
  discriminator,
  emptyValue,
  fits,
  networkFields,
  neuronFileKinds,
  neuronKinds,
  resolve,
  type FieldSpec,
} from "../src/schema.ts";
import {
  addLink,
  addNeuron,
  canonical,
  documentOrder,
  duplicateNeuron,
  kindOf,
  newNetwork,
  parseJson,
  removeNeuron,
  renameNeuron,
  setKind,
  setFileKind,
  setPath,
  unsetPath,
  withDependents,
} from "../src/ops.ts";

const root = path.resolve(process.env.AGENT_NEURON_ROOT ?? path.join(import.meta.dirname, "../../agent-neuron"));
const network = JSON.parse(readFileSync(path.join(root, "spec/network.schema.json"), "utf8")) as Record<string, any>;
const neuronFile = JSON.parse(readFileSync(path.join(root, "spec/neuron.schema.json"), "utf8")) as Record<string, any>;
const kinds = neuronKinds(network);

const keys = (fields: FieldSpec[] | undefined) => (fields ?? []).map((f) => f.key);
const pick = (fields: FieldSpec[] | undefined, key: string) => (fields ?? []).find((f) => f.key === key);
const kind = (kindName: string) => kinds.find((k) => k.kind === kindName)!;

describe("the schema as the studio reads it", () => {
  it("names every kind of neuron, in the schema's own order", () => {
    expect(kinds.map((k) => k.kind)).toEqual(["source", "run", "serve", "http", "human", "network", "neuron"]);
    expect(discriminator(kinds)).toBe("source");
  });

  it("gives a run neuron every option the spec allows", () => {
    const run = kind("run");
    expect(keys(run.fields)).toEqual([
      "id",
      "description",
      "at",
      "run",
      "threshold",
      "within",
      "maxHops",
      "timeout",
      "maxInflight",
      "env",
      "cwd",
      "cost",
      "claims",
      "effect",
      "each",
      "gather",
      "count",
      "may",
      "retry",
    ]);
    // agent-neuron v0.13 and v0.14: a run neuron may gather its targets' answers, and be counted.
    expect(pick(run.fields, "gather")!.type).toBe("boolean");
    expect(pick(run.fields, "count")!.type).toBe("integer");
    // agent-neuron decision 0047: a run neuron's say on what a call used may be believed.
    expect(pick(run.fields, "claims")!.type).toBe("boolean");
    expect(pick(run.fields, "claims")!.const).toBe(true);
    expect(pick(run.fields, "run")!.required).toBe(true);
    expect(pick(run.fields, "run")!.type).toBe("string-list");
    expect(pick(run.fields, "at")!.type).toBe("number-triple");
    expect(pick(run.fields, "env")!.type).toBe("string-list");
    expect(pick(run.fields, "cost")!.type).toBe("units");
    expect(pick(run.fields, "each")!.type).toBe("boolean");
    expect(pick(run.fields, "each")!.const).toBe(true);
    expect(pick(run.fields, "timeout")!.max).toBe(86400000); // a day since decision 0042
    expect(pick(run.fields, "description")!.type).toBe("multiline");
  });

  it("gives a human neuron a day, and no in-flight cap", () => {
    const human = kind("human");
    expect(pick(human.fields, "timeout")!.max).toBe(86400000);
    expect(pick(human.fields, "maxInflight")).toBeUndefined();
    expect(pick(human.fields, "human")!.const).toBe(true);
  });

  it("nests may and retry as objects with their own fields", () => {
    const run = kind("run");
    expect(keys(pick(run.fields, "may")!.fields!)).toEqual(["connect", "listen", "read", "write"]);
    expect(keys(pick(run.fields, "retry")!.fields!)).toEqual(["times", "wait"]);
    expect(pick(pick(run.fields, "retry")!.fields!, "times")!.required).toBe(true);
  });

  it("reads the network's own fields, and leaves version and the lists out", () => {
    expect(keys(networkFields(network))).toEqual(["name", "description", "entry", "exit", "budget", "ground"]);
    expect(documentOrder(network)).toEqual(["$schema", "version", "name", "description", "entry", "exit", "neurons", "links", "budget", "ground"]);
    expect(pick(networkFields(network), "budget")!.type).toBe("units");
    expect(keys(pick(networkFields(network), "ground")!.fields!)).toEqual(["deposit", "evaporate", "select", "base", "power", "seed"]);
  });

  it("reads a neuron file's kinds without a version or an id", () => {
    const fileKinds = neuronFileKinds(neuronFile);
    expect(fileKinds.map((k) => k.kind)).toEqual(["run", "serve", "http", "human"]);
    expect(keys(fileKinds[0].fields)).toContain("retry");
    expect(keys(fileKinds[0].fields)).not.toContain("version");
    expect(keys(fileKinds[0].fields)).not.toContain("id");
  });

  it("resolves a ref through allOf and back", () => {
    const http = pick(kind("http").fields, "http")!;
    expect(http.type).toBe("string");
    expect(http.pattern).toBe("^https?://");
    const resolved = resolve(neuronFile, { $ref: "#/$defs/retry" });
    expect(resolved.required).toEqual(["times"]);
  });

  it("leaves no field of a network file without a control", () => {
    // "Every aspect" is this: the form's keys plus the three the studio draws
    // itself are exactly the schema's own properties, for the file and for
    // every neuron kind. A field added to the schema appears here by itself.
    const drawn = new Set(["$schema", "version", "neurons", "links"]);
    const form = new Set([...networkFields(network).map((f) => f.key), ...drawn]);
    expect([...form].sort()).toEqual(Object.keys(network.properties).sort());
    for (const variant of network.$defs.neuron.oneOf) {
      const kindOfVariant = neuronKinds(network).find((k) => JSON.stringify(k.fields.map((f) => f.key)) === JSON.stringify(Object.keys(variant.properties)));
      expect(kindOfVariant, Object.keys(variant.properties).join(",")).toBeTruthy();
    }
    for (const variant of neuronFile.oneOf) {
      const keys = Object.keys(variant.properties).filter((k) => k !== "$schema" && k !== "version");
      const spec = neuronFileKinds(neuronFile).find((k) => JSON.stringify(k.fields.map((f) => f.key)) === JSON.stringify(keys));
      expect(spec, keys.join(",")).toBeTruthy();
    }
  });

  it("knows what a value must look like", () => {
    const run = kind("run");
    expect(fits(pick(run.fields, "threshold")!, 2)).toBe(true);
    expect(fits(pick(run.fields, "threshold")!, 0)).toBe(false);
    expect(fits(pick(run.fields, "within")!, 500)).toBe(true);
    expect(fits(pick(run.fields, "within")!, 90_000_000)).toBe(true); // a week is the cap since decision 0042
    expect(fits(pick(run.fields, "within")!, 700_000_000)).toBe(false);
    expect(fits(pick(run.fields, "id")!, "9lives")).toBe(false);
    expect(fits(pick(run.fields, "id")!, "two-reviewers")).toBe(true);
    expect(fits(pick(run.fields, "at")!, [1, 2, 3])).toBe(true);
    expect(fits(pick(run.fields, "at")!, [1, 2])).toBe(false);
    expect(emptyValue(pick(run.fields, "each")!)).toBe(true);
    expect(emptyValue(pick(run.fields, "at")!)).toEqual([0, 0, 0]);
  });
});

describe("what the studio does to a network", () => {
  const blank = (kind: string) => blankOf(kinds, kind, "x");

  it("starts a blank neuron of each kind at its own discriminator", () => {
    expect(blank("source")).toEqual({ id: "x", source: true });
    expect(blank("run")).toEqual({ id: "x", run: [] });
    expect(blank("human")).toEqual({ id: "x", human: true });
    expect(blank("composed")).toMatchObject({ id: "x" });
    for (const k of kinds) expect(kindOf(kinds, blankOf(kinds, k.kind, "x"))).toBe(k.kind);
  });

  it("adds, renames and removes a neuron with everything that names it", () => {
    let doc = newNetwork("triage");
    doc = addNeuron(doc, kinds, "human", blank("human"));
    expect(kindOf(kinds, (doc.neurons as any[])[1])).toBe("human");
    const humanId = (doc.neurons as any[])[1].id as string;
    doc = addLink(doc, "in", humanId);
    doc.entry = "in";
    doc.exit = humanId;
    doc.ground = { deposit: { on: "in", add: humanId }, select: true };
    doc = renameNeuron(doc, humanId, "lead");
    expect((doc.neurons as any[])[1].id).toBe("lead");
    expect(doc.exit).toBe("lead");
    expect((doc.links as any[])[0]).toEqual({ from: "in", to: "lead" });
    expect((doc.ground as any).deposit.add).toBe("lead");
    doc = removeNeuron(doc, "lead");
    expect((doc.neurons as any[]).map((n) => n.id)).toEqual(["in"]);
    expect(doc.links).toEqual([]);
    expect(doc.exit).toBeUndefined();
    expect(doc.ground).toBeUndefined();
  });

  it("changes a kind and drops what the new kind cannot carry", () => {
    let doc = newNetwork("swap");
    doc.neurons = [{ id: "step", run: ["sh", "go.sh"], threshold: 2, within: 500, maxInflight: 3, env: ["TOKEN"] }];
    doc = setKind(doc, kinds, "step", "human");
    const entry = (doc.neurons as any[])[0];
    expect(kindOf(kinds, entry)).toBe("human");
    expect(entry).toEqual({ id: "step", human: true, threshold: 2, within: 500 });
    // The human kind never carries maxInflight, so the change to http cannot restore it.
    doc = setKind(doc, kinds, "step", "http");
    expect((doc.neurons as any[])[0]).toEqual({ id: "step", http: "", threshold: 2, within: 500 });
    doc = setKind(doc, kinds, "step", "run");
    expect((doc.neurons as any[])[0]).toMatchObject({ id: "step", run: [] });
  });

  it("sets threshold when within is set without it", () => {
    let doc = newNetwork("gate");
    doc.neurons = [{ id: "in", source: true }, { id: "vote", run: ["sh", "v.sh"] }];
    doc = withDependents(doc, ["neurons", 1, "within"]);
    setPath(doc, ["neurons", 1, "within"], 500);
    expect((doc.neurons as any[])[1]).toEqual({ id: "vote", run: ["sh", "v.sh"], threshold: 2, within: 500 });
    unsetPath(doc, ["neurons", 1, "within"]);
    expect((doc.neurons as any[])[1].within).toBeUndefined();
  });

  it("writes the file in schema order, and reading it back gives the same text", () => {
    const doc = newNetwork("triage");
    doc.description = "Two reviewers agree before anything merges.";
    doc.neurons = [
      { id: "in", source: true },
      { within: 500, threshold: 2, run: ["node", "review.mjs"], id: "review" },
    ];
    doc.links = [{ from: "in", to: "review" }];
    doc.budget = { calls: 20 };
    const text = canonical(doc, network, kinds);
    expect(text.indexOf('"name"')).toBeLessThan(text.indexOf('"neurons"'));
    expect(text.indexOf('"neurons"')).toBeLessThan(text.indexOf('"links"'));
    expect(text.indexOf('"budget"')).toBeGreaterThan(text.indexOf('"links"'));
    const review = text.slice(text.indexOf('"review"'));
    expect(review.indexOf('"id"')).toBeLessThan(review.indexOf('"run"'));
    expect(review.indexOf('"threshold"')).toBeLessThan(review.indexOf('"within"'));
    const parsed = parseJson(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(canonical(parsed.doc as Record<string, unknown>, network, kinds)).toBe(text);
  });

  it("duplicates a neuron with a new id and the links that feed it", () => {
    let doc = newNetwork("copy");
    doc.neurons = [
      { id: "in", source: true },
      { id: "review", run: ["node", "review.mjs"], threshold: 2, within: 400 },
      { id: "lead", human: true },
    ];
    doc.links = [
      { from: "in", to: "review" },
      { from: "review", to: "lead" },
    ];
    doc = duplicateNeuron(doc, "review");
    const copy = (doc.neurons as any[])[2];
    expect(copy.id).toBe("review2");
    expect(copy).toMatchObject({ run: ["node", "review.mjs"], threshold: 2, within: 400 });
    expect(copy).not.toBe((doc.neurons as any[])[1]);
    // What feeds the original feeds the copy; what it fed is not doubled.
    expect(doc.links).toEqual([
      { from: "in", to: "review" },
      { from: "review", to: "lead" },
      { from: "in", to: "review2" },
    ]);
    // Twice duplicated, the ids stay apart.
    doc = duplicateNeuron(doc, "review");
    expect((doc.neurons as any[]).map((n) => n.id)).toEqual(["in", "review", "review3", "review2", "lead"]);
  });

  it("changes a neuron file's kind and keeps only what the new kind carries", () => {
    const fileKinds = neuronFileKinds(neuronFile);
    const doc = { version: 0, description: "a stand-in", run: ["node", "x.mjs"], timeout: 5000, maxInflight: 2, retry: { times: 2 } };
    const human = setFileKind(doc, fileKinds, "human");
    expect(human).toEqual({ version: 0, description: "a stand-in", human: true, timeout: 5000, });
    const http = setFileKind(human, fileKinds, "http");
    expect(http).toEqual({ version: 0, description: "a stand-in", http: "", timeout: 5000 });
    const back = setFileKind(http, fileKinds, "run");
    expect(back.run).toEqual([]);
  });

  it("refuses a file that is not JSON, and says why", () => {
    const parsed = parseJson("{ nope");
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain("JSON");
  });
});
