// The Jobs view's bridge (bridge/jobs.ts) on a made-up repo of jobs in a temporary directory.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cleanPicks, jobCommand, listJobs, oneLine, readManifest, readmeParts, stampTime } from "../bridge/jobs.ts";

const dir = mkdtempSync(path.join(tmpdir(), "studio-jobs-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const w = (rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};
const root = { id: "work", label: "work", dir };

w("studio.json", JSON.stringify({ version: 0, jobs: "jobs", runs: "runs", run: ["node", "run.mjs", "{job}", "{inputs}", "--out", "{out}", "--stream", "{stream}"], modes: { flag: "--mode", values: ["cheap", "best"] }, picks: { flag: "--picks" } }));
w("jobs/greet/greet.network.json", "{}");
w("jobs/greet/inputs.jsonl", '{"at":0}\n');
w("jobs/greet/two.jsonl", '{"at":0}\n');
w("jobs/greet/README.md", "# greet\n\nSays hello to a list of names.\nOn two lines.\n\n```sh\nnpm run job -- greet\n```\n\n**Effects.** A file in `out/`.\n");
w("jobs/quiet/quiet.network.json", "{}");
w("jobs/quiet/README.md", "# quiet\n\nNothing much.\n\n- **No effects.** It reads only.\n");
w("jobs/notajob/readme.md", "no network here");
w("runs/2026-01-02T03-04-05-006Z-greet.result.json", JSON.stringify({ ok: true, totals: { answers: 1, errors: 0 }, traces: [{ answers: [{ payload: { status: "## Done\n\nall greeted" } }] }] }));
w("runs/2026-01-02T03-04-05-006Z-greet.trace.jsonl", "{}\n");
w("runs/2026-01-02T03-04-05-006Z-greet.costs.jsonl", '{"usd":0.25}\n{"usd":0.5}\n');
w("runs/2026-01-01T00-00-00-000Z-greet.result.json", JSON.stringify({ ok: false, totals: { answers: 0, errors: 1 }, traces: [{ failures: [{ neuron: "say", message: "exit 1\nmore" }] }] }));

describe("jobs", () => {
  it("reads the manifest and refuses one it cannot use", async () => {
    expect((await readManifest(root))?.modes?.values).toEqual(["cheap", "best"]);
    expect(await readManifest({ ...root, dir: path.join(dir, "jobs") })).toBeNull();
  });

  it("takes a README's title, first paragraph and effects", () => {
    const p = readmeParts("# greet\n\nSays hello.\nTwice.\n\n**Effects.** A file.\n");
    expect(p).toEqual({ title: "greet", summary: "Says hello. Twice.", effects: "A file." });
    expect(readmeParts("# q\n\nIntro.\n\n- **No effects.** Reads.\n").effects).toBe("**No effects.** Reads.");
  });

  it("lists the jobs with their inputs and newest runs first", async () => {
    const jobs = await listJobs(root, (await readManifest(root))!);
    expect(jobs.map((j) => j.name)).toEqual(["greet", "quiet"]);
    const greet = jobs[0];
    expect(greet.inputs).toEqual(["work:jobs/greet/inputs.jsonl", "work:jobs/greet/two.jsonl"]);
    expect(greet.summary).toBe("Says hello to a list of names. On two lines.");
    expect(greet.effects).toBe("A file in `out/`.");
    expect(greet.runs.map((r) => r.ok)).toEqual([true, false]);
    expect(greet.runs[0]).toMatchObject({ at: "2026-01-02T03:04:05.006Z", said: "Done", usd: 0.75, calls: 2, trace: "work:runs/2026-01-02T03-04-05-006Z-greet.trace.jsonl" });
    expect(greet.runs[1]).toMatchObject({ said: "say: exit 1", usd: null, trace: null });
  });

  it("fills the runner's command, and refuses a mode or a job name it does not know", async () => {
    const m = (await readManifest(root))!;
    expect(jobCommand(m, { job: "greet", inputs: "/i.jsonl", out: "runs/x-greet", stream: "/s.jsonl" }, "best")).toEqual(["node", "run.mjs", "greet", "/i.jsonl", "--out", "runs/x-greet", "--stream", "/s.jsonl", "--mode", "best"]);
    expect(() => jobCommand(m, { job: "greet", inputs: "", out: "", stream: "" }, "rm -rf")).toThrow();
    expect(() => jobCommand(m, { job: "../x", inputs: "", out: "", stream: "" })).toThrow();
  });

  it("carries a run's model picks as a file the runner is given, in their plain shape only", async () => {
    const m = (await readManifest(root))!;
    expect(jobCommand(m, { job: "greet", inputs: "/i", out: "runs/x", stream: "/s" }, undefined, "/p.json").slice(-2)).toEqual(["--picks", "/p.json"]);
    expect(cleanPicks({ "review.final": { channel: "c", model: "m" } })).toEqual({ "review.final": { channel: "c", model: "m" } });
    expect(cleanPicks({})).toBeNull();
    expect(() => cleanPicks({ "../x": { channel: "c", model: "m" } })).toThrow();
    expect(() => cleanPicks({ fix: { channel: "c" } })).toThrow();
  });

  it("small helpers", () => {
    expect(stampTime("2026-11-19T14-25-13-378Z")).toBe("2026-11-19T14:25:13.378Z");
    expect(stampTime("nope")).toBeNull();
    expect(oneLine("## 1. The direction\n\n- more")).toBe("The direction");
  });
});
