// Which pane a file opens on: a plain .json gets the tree, not a bare textarea.
import { describe, expect, it } from "vitest";
import { defaultPane, panesFor, settlePane } from "../src/panes.ts";

describe("a file's panes", () => {
  it("gives a network the fields and the tree", () => {
    expect(panesFor("network", "jobs/x/x.network.json")).toEqual(["fields", "json"]);
    expect(defaultPane("network", "jobs/x/x.network.json")).toBe("fields");
  });

  it("gives a neuron file the fields and the tree", () => {
    expect(panesFor("neuron", "neurons/write/write.neuron.json")).toEqual(["fields", "json"]);
  });

  it("opens a .jsonl on its tree, with the line editor beside it", () => {
    expect(panesFor("inputs", "jobs/x/inputs.jsonl")).toEqual(["json", "lines"]);
    expect(defaultPane("inputs", "jobs/x/inputs.jsonl")).toBe("json");
  });

  it("gives any other .json the tree first, the text beside it", () => {
    expect(panesFor("file", "agent-kit.config.json")).toEqual(["json", "text"]);
    expect(panesFor("file", "package.json")).toEqual(["json", "text"]);
    expect(defaultPane("file", "package.json")).toBe("json");
  });

  it("gives a note no panes: it carries its own view", () => {
    expect(panesFor("doc", "README.md")).toEqual([]);
  });

  it("gives a program the code view and the raw text", () => {
    expect(panesFor("file", "bin/neuron.mjs")).toEqual(["code", "text"]);
    expect(panesFor("file", "examples/detect-logs.sh")).toEqual(["code", "text"]);
    expect(defaultPane("file", "neurons/gather.py")).toBe("code");
  });

  it("falls back to a pane the file has", () => {
    expect(settlePane("file", "package.json", "fields")).toBe("json");
    expect(settlePane("network", "x.network.json", "text")).toBe("fields");
    expect(settlePane("doc", "README.md", "json")).toBe("fields");
    expect(settlePane("inputs", "x/inputs.jsonl", "fields")).toBe("json");
  });
});
