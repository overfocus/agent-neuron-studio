// The diff the studio shows against the saved file.
import { describe, expect, it } from "vitest";
import { diffSummary, lineDiff } from "../src/diff.ts";

const text = (rows: { kind: string; text: string }[]) => rows.map((r) => `${r.kind}:${r.text}`);

describe("a line diff", () => {
  it("says nothing changed for the same text", () => {
    const rows = lineDiff('{\n  "a": 1\n}\n', '{\n  "a": 1\n}\n');
    expect(rows.every((r) => r.kind === "same")).toBe(true);
    expect(diffSummary(rows)).toEqual({ added: 0, removed: 0 });
  });

  it("shows one changed line as a removal and an addition", () => {
    const rows = lineDiff('{\n  "threshold": 2\n}\n', '{\n  "threshold": 3\n}\n');
    expect(rows.filter((r) => r.kind === "del").map((r) => r.text)).toEqual(['  "threshold": 2']);
    expect(rows.filter((r) => r.kind === "add").map((r) => r.text)).toEqual(['  "threshold": 3']);
    expect(diffSummary(rows)).toEqual({ added: 1, removed: 1 });
    const changed = rows.find((r) => r.kind === "del")!;
    expect(changed.before).toBe(2);
  });

  it("numbers the lines on both sides", () => {
    const rows = lineDiff("a\nb\nc\n", "a\nc\nd\n");
    expect(rows.filter((r) => r.kind !== "gap")).toEqual([
      { kind: "same", text: "a", before: 1, after: 1 },
      { kind: "del", text: "b", before: 2 },
      { kind: "same", text: "c", before: 3, after: 2 },
      { kind: "add", text: "d", after: 3 },
    ]);
  });

  it("collapses a long unchanged run between two edits", () => {
    const before = ["top", ...Array.from({ length: 30 }, (_, i) => `line ${i}`), "bottom"];
    const after = ["TOP", ...before.slice(1, -1), "BOTTOM"];
    const rows = lineDiff(before.join("\n") + "\n", after.join("\n") + "\n");
    expect(rows.filter((r) => r.kind === "same").length).toBeLessThan(10);
    const gap = rows.find((r) => r.kind === "gap");
    expect(gap?.text).toBe("26 unchanged lines");
    expect(text(rows).filter((t) => t.startsWith("del:"))).toEqual(["del:top", "del:bottom"]);
  });

  it("keeps the first and last lines of a long run visible", () => {
    const rows = lineDiff("a\nb\nc\nd\ne\nf\ng\nh\n", "A\nb\nc\nd\ne\nf\ng\nH\n");
    expect(rows[0].kind).toBe("del");
    expect(rows.at(-1)!.kind).toBe("add");
  });

  it("reads a file with no trailing newline the same as one with", () => {
    expect(diffSummary(lineDiff('{"a":1}', '{"a":1}\n'))).toEqual({ added: 0, removed: 0 });
  });

  it("falls back to every line changed when the file is very long", () => {
    const before = Array.from({ length: 1600 }, (_, i) => `a${i}`).join("\n");
    const after = Array.from({ length: 1600 }, (_, i) => `b${i}`).join("\n");
    const rows = lineDiff(before, after);
    expect(rows.length).toBe(3200);
    expect(diffSummary(rows)).toEqual({ added: 1600, removed: 1600 });
  });
});
