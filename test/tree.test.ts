// What the workspace shows: the network's own files and a run's leavings.
import { describe, expect, it } from "vitest";
import { visible } from "../src/tree.ts";
import type { Entry } from "../src/api.ts";

const entry = (name: string, kind: Entry["kind"]): Entry => ({ name, kind, path: `r:${name}`, size: 10 });

const listing: Entry[] = [
  entry("jobs", "dir"),
  entry("batch.network.json", "network"),
  entry("write.neuron.json", "neuron"),
  entry("inputs.jsonl", "inputs"),
  entry("README.md", "doc"),
  entry("package.json", "file"),
  entry("neuron.mjs", "file"),
];

const names = (mode: "networks" | "all", filter = "") => visible(listing, mode, filter).map((e) => e.name);

describe("the workspace filter", () => {
  it("shows networks, neurons and the .jsonl lists by default, and every directory", () => {
    expect(names("networks")).toEqual(["jobs", "batch.network.json", "write.neuron.json", "inputs.jsonl"]);
  });

  it("shows everything when asked", () => {
    expect(names("all")).toEqual(listing.map((e) => e.name));
  });

  it("narrows by name inside the mode, directories included", () => {
    expect(names("networks", "write")).toEqual(["write.neuron.json"]);
    expect(names("all", "json")).toEqual(["batch.network.json", "write.neuron.json", "inputs.jsonl", "package.json"]);
    expect(names("all", "JOBS")).toEqual(["jobs"]);
  });

  it("keeps a directory even when its name does not match, so the way in stays", () => {
    expect(names("networks", "batch")).toEqual(["batch.network.json"]);
  });
});
