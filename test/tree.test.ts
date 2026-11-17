// What the workspace shows: the network's own files and a run's leavings.
import { describe, expect, it } from "vitest";
import { visible } from "../src/tree.ts";
import type { Entry } from "../src/api.ts";

const entry = (name: string, kind: Entry["kind"], networks?: boolean): Entry => ({ name, kind, path: `r:${name}`, size: 10, networks });

const listing: Entry[] = [
  entry("jobs", "dir", true),
  entry("docs", "dir", false),
  entry("batch.network.json", "network"),
  entry("write.neuron.json", "neuron"),
  entry("inputs.jsonl", "inputs"),
  entry("README.md", "doc"),
  entry("package.json", "file"),
  entry("neuron.mjs", "file"),
];

const names = (mode: "networks" | "all", filter = "") => visible(listing, mode, filter).map((e) => e.name);

describe("the workspace filter", () => {
  it("shows the networks, neurons and .jsonl lists by default, and only the directories holding one", () => {
    expect(names("networks")).toEqual(["jobs", "batch.network.json", "write.neuron.json", "inputs.jsonl"]);
  });

  it("hides a directory with no network file anywhere under it", () => {
    expect(names("networks")).not.toContain("docs");
    expect(names("all")).toContain("docs");
  });

  it("keeps a directory the walk could not answer for", () => {
    expect(visible([entry("huge", "dir")], "networks", "").map((e) => e.name)).toEqual(["huge"]);
  });

  it("shows everything when asked", () => {
    expect(names("all")).toEqual(listing.map((e) => e.name));
  });

  it("narrows by name inside the mode, directories included", () => {
    expect(names("networks", "write")).toEqual(["write.neuron.json"]);
    expect(names("all", "json")).toEqual(["batch.network.json", "write.neuron.json", "inputs.jsonl", "package.json"]);
    expect(names("all", "JOBS")).toEqual(["jobs"]);
  });

  it("lets the filter narrow a directory too", () => {
    expect(names("networks", "batch")).toEqual(["batch.network.json"]);
    expect(names("networks", "job")).toEqual(["jobs"]);
  });
});
