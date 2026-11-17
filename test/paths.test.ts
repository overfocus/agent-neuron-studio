// A path on the wire is "root:relative", and no relative gets out of its root.
import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PathError, resolveInRoot, rootsFrom, splitRef, type Root } from "../bridge/paths.ts";

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "studio-paths-")));
const root: Root = { id: "tmp", label: "tmp", dir };
const roots: Root[] = [root, { id: "other", label: "other", dir: path.join(dir, "..") }];

mkdirSync(path.join(dir, "jobs/deep"), { recursive: true });
writeFileSync(path.join(dir, "jobs/a.network.json"), "{}\n");
writeFileSync(path.join(dir, ".env"), "TOKEN=secret\n");
mkdirSync(path.join(dir, ".git"));
writeFileSync(path.join(dir, ".git/config"), "[core]\n");
const outside = mkdtempSync(path.join(tmpdir(), "studio-outside-"));
symlinkSync(outside, path.join(dir, "link-out"));

describe("a path in a root", () => {
  it("resolves a file and a directory", () => {
    expect(resolveInRoot(roots, "tmp:jobs/a.network.json").abs).toBe(path.join(dir, "jobs/a.network.json"));
    expect(resolveInRoot(roots, "tmp:jobs/deep").rel).toBe("jobs/deep");
    expect(resolveInRoot(roots, "tmp:").abs).toBe(dir);
  });

  it("refuses a path with no root, or an unknown one", () => {
    expect(() => resolveInRoot(roots, "jobs/a.network.json")).toThrow(PathError);
    expect(() => resolveInRoot(roots, "nope:jobs/a.network.json")).toThrow(/no workspace root/);
    expect(() => splitRef(roots, "")).toThrow(PathError);
  });

  it("refuses to leave the root, however it is spelled", () => {
    expect(() => resolveInRoot(roots, "tmp:../etc/hosts")).toThrow(/does not leave/);
    expect(() => resolveInRoot(roots, "tmp:jobs/../../etc/hosts")).toThrow(/does not leave/);
    expect(() => resolveInRoot(roots, "tmp:/etc/hosts")).toThrow();
    expect(() => resolveInRoot(roots, "tmp:jobs/a.network.json\0x")).toThrow(/null byte/);
  });

  it("refuses secrets, hidden files and a symlink that leaves", () => {
    expect(() => resolveInRoot(roots, "tmp:.env")).toThrow(/does not touch/);
    expect(() => resolveInRoot(roots, "tmp:jobs/.env.local")).toThrow(/does not touch/);
    expect(() => resolveInRoot(roots, "tmp:.git/config")).toThrow(/does not touch/);
    expect(() => resolveInRoot(roots, "tmp:link-out/anything")).toThrow(/symlink leaves/);
  });

  it("keeps two roots apart even when one holds the other", () => {
    expect(resolveInRoot(roots, "other:studio-paths-x").root.id).toBe("other");
  });
});

describe("the roots a studio starts with", () => {
  it("names agent-neuron, kftcda and demos by default", () => {
    const r = rootsFrom({}, path.join(dir, "work"));
    expect(r.map((x) => x.id)).toEqual(["engine", "kftcda", "demos"]);
    expect(r[0].dir).toBe(path.join(dir, "agent-neuron"));
  });

  it("takes STUDIO_ROOTS as id=path", () => {
    const r = rootsFrom({ STUDIO_ROOTS: "mine=/tmp/a, other=/tmp/b" }, dir);
    expect(r.map((x) => x.id)).toEqual(["mine", "other"]);
    expect(() => rootsFrom({ STUDIO_ROOTS: "/tmp/a" }, dir)).toThrow(PathError);
  });
});

process.on("exit", () => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});
