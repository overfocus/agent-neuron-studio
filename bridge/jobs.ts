// The Jobs view's side of the bridge: a root that holds a `studio.json` is a
// repo of jobs (agent-neuron-kftcda is one), and the manifest says where its
// jobs are, how one runs and where a run's files land.
//
//   {
//     "version": 0,
//     "jobs": "jobs",                         jobs/<name>/<name>.network.json
//     "runs": "runs",                         <runs>/<stamp>-<name>.{trace.jsonl,result.json,costs.jsonl}
//     "run": ["node", "bin/neuron.mjs", "job", "{job}", "{inputs}", "--out", "{out}", "--stream", "{stream}"],
//     "modes": { "flag": "--mode", "values": ["mixed", "p1-claude"] },
//     "form": ["node", "bin/neuron.mjs", "form", "{job}", "--with", "{with}"]
//   }
//
// `form` is optional: a job whose folder holds a `form.json` is offered as a form, and the repo's command answers
// `{ form: { source, about, fields, rest } }` with each field's choices filled (FORMS below).
//
// The repo's own runner runs the job (its models, its costs, its marks), never
// the engine directly: the studio only follows what the runner's engine
// streams. What a job's network means stays the engine's to say (the page
// asks `describe` for that); this file reads text: the manifest, a README's
// title, summary and Effects paragraph, and a run's result and costs.
import { existsSync, statSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { Root } from "./paths.ts";

export interface Manifest {
  jobs: string;
  runs: string;
  run: string[];
  modes?: { flag: string; values: string[] };
  form?: string[];
  /** How a run carries its own model per neuron: the runner's flag for a picks file ({ key: { channel, model } }). */
  picks?: { flag: string };
}

export interface JobRunSummary {
  /** The prefix the run's files share, root:relative (`kftcda:runs/<stamp>-<job>`). */
  id: string;
  /** When it started, from the stamp in its name (ISO), or the result's mtime. */
  at: string;
  ok: boolean | null;
  /** The first answer's `status` (or `summary`), or the first failure's message. */
  said: string;
  answers: number;
  failures: number;
  usd: number | null;
  calls: number;
  trace: string | null;
  result: string;
}

export interface JobInfo {
  root: string;
  name: string;
  network: string;
  title: string;
  summary: string;
  effects: string | null;
  inputs: string[];
  readme: string | null;
  /** Whether the job has a form.json (and the manifest a form command): the page asks for its inputs field by field. */
  form: boolean;
  runs: JobRunSummary[];
}

const SAFE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SAFE_DIR = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/;

/** A root's `studio.json`, or null when it has none (or one the studio cannot use). */
export async function readManifest(root: Root): Promise<Manifest | null> {
  const file = path.join(root.dir, "studio.json");
  if (!existsSync(file)) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  const jobs = typeof raw.jobs === "string" ? raw.jobs : "jobs";
  const runs = typeof raw.runs === "string" ? raw.runs : "runs";
  const run = Array.isArray(raw.run) && raw.run.length && raw.run.every((a) => typeof a === "string") ? (raw.run as string[]) : null;
  if (!run || !SAFE_DIR.test(jobs) || !SAFE_DIR.test(runs)) return null;
  const m = raw.modes as { flag?: unknown; values?: unknown } | undefined;
  const modes =
    m && typeof m.flag === "string" && Array.isArray(m.values) && m.values.every((v) => typeof v === "string")
      ? { flag: m.flag, values: m.values as string[] }
      : undefined;
  const form = Array.isArray(raw.form) && raw.form.length && raw.form.every((a) => typeof a === "string") ? (raw.form as string[]) : undefined;
  const p = raw.picks as { flag?: unknown } | undefined;
  const picks = p && typeof p.flag === "string" ? { flag: p.flag } : undefined;
  return { jobs, runs, run, modes, form, picks };
}

/** The README's `# title`, its first paragraph, and the paragraph that starts `**Effects.**`. */
export function readmeParts(text: string): { title: string | null; summary: string; effects: string | null } {
  const lines = text.split("\n");
  const title = lines.find((l) => /^# /.test(l))?.slice(2).trim() ?? null;
  const paragraphs: string[] = [];
  let cur: string[] = [];
  let fenced = false;
  for (const line of lines) {
    if (/^```/.test(line)) {
      fenced = !fenced;
      if (cur.length) paragraphs.push(cur.join(" ")), (cur = []);
      continue;
    }
    if (fenced) continue;
    if (!line.trim() || /^#/.test(line) || /^\|/.test(line)) {
      if (cur.length) paragraphs.push(cur.join(" ")), (cur = []);
      continue;
    }
    // A list item starts a paragraph of its own (its continuation lines are indented).
    if (/^[-*] /.test(line) && cur.length) paragraphs.push(cur.join(" ")), (cur = []);
    cur.push(line.trim());
  }
  if (cur.length) paragraphs.push(cur.join(" "));
  // "**Effects.** …", "- **Its one effect** is …", "- **No effects.** …": what the job says it touches.
  const effects = paragraphs.find((p) => /^(?:[-*] )?\*\*(?:Effects?\.|Its (?:one )?effects?|No effects?)/i.test(p)) ?? null;
  const summary = paragraphs.find((p) => !/^[-*] /.test(p)) ?? "";
  return { title, summary, effects: effects ? effects.replace(/^(?:[-*] )?\*\*Effects?\.\*\*\s*/i, "").replace(/^[-*] /, "") : null };
}

/** The first line of an answer that says something, without its markdown marks. */
export function oneLine(text: string): string {
  const line = text.split("\n").map((l) => l.replace(/^[#>*\-\s\d.]+/, "").replace(/\*\*|`/g, "").trim()).find((l) => l.length > 2);
  return line ?? text.trim();
}

/** `2026-11-19T14-25-13-378Z` back to an ISO time. */
export function stampTime(stamp: string): string | null {
  const m = stamp.match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z` : null;
}

/** One run's record, from its result file (and its costs file when there is one). */
export async function summarizeRun(root: Root, runsDir: string, prefix: string): Promise<JobRunSummary> {
  const abs = path.join(root.dir, runsDir, prefix);
  const ref = (suffix: string) => `${root.id}:${runsDir}/${prefix}${suffix}`;
  let ok: boolean | null = null;
  let said = "";
  let answers = 0;
  let failures = 0;
  try {
    const r = JSON.parse(await readFile(`${abs}.result.json`, "utf8")) as {
      ok?: boolean;
      totals?: { answers?: number; errors?: number; unknowns?: number };
      traces?: { answers?: { payload?: unknown }[]; failures?: { message?: string; neuron?: string }[] }[];
    };
    ok = typeof r.ok === "boolean" ? r.ok : null;
    answers = r.totals?.answers ?? 0;
    failures = (r.totals?.errors ?? 0) + (r.totals?.unknowns ?? 0);
    const first = r.traces?.flatMap((t) => t.answers ?? [])[0]?.payload as Record<string, unknown> | string | undefined;
    if (typeof first === "string") said = first;
    else if (first && typeof first === "object") {
      const s = first.status ?? first.summary ?? first.answer ?? first.text ??
        Object.values(first).find((v) => typeof v === "string" && v.length > 20) ??
        Object.values(first).find((v) => typeof v === "string");
      said = typeof s === "string" ? oneLine(s) : JSON.stringify(first);
    }
    if (!said) {
      const f = r.traces?.flatMap((t) => t.failures ?? [])[0];
      if (f) said = `${f.neuron ?? ""}: ${oneLine(f.message ?? "")}`;
    }
  } catch {
    said = "no readable result";
  }
  let usd: number | null = null;
  let calls = 0;
  if (existsSync(`${abs}.costs.jsonl`)) {
    usd = 0;
    for (const line of (await readFile(`${abs}.costs.jsonl`, "utf8")).split("\n")) {
      if (!line.trim()) continue;
      calls += 1;
      try {
        const n = (JSON.parse(line) as { usd?: unknown }).usd;
        if (typeof n === "number") usd += n;
      } catch {
        /* a half-written line */
      }
    }
  }
  const stamp = prefix.match(/^(.+Z)-/)?.[1] ?? "";
  const at = stampTime(stamp) ?? new Date(statSync(`${abs}.result.json`, { throwIfNoEntry: false })?.mtimeMs ?? 0).toISOString();
  return {
    id: ref(""),
    at,
    ok,
    said: said.slice(0, 400),
    answers,
    failures,
    usd,
    calls,
    trace: existsSync(`${abs}.trace.jsonl`) ? ref(".trace.jsonl") : null,
    result: ref(".result.json"),
  };
}

/** Every job of a root with a manifest, newest runs first. */
export async function listJobs(root: Root, manifest: Manifest, keep = 8): Promise<JobInfo[]> {
  const jobsDir = path.join(root.dir, manifest.jobs);
  const runsDir = path.join(root.dir, manifest.runs);
  const runFiles = existsSync(runsDir) ? (await readdir(runsDir)).filter((f) => f.endsWith(".result.json")).sort().reverse() : [];
  const out: JobInfo[] = [];
  for (const entry of (await readdir(jobsDir, { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !SAFE.test(entry.name)) continue;
    const name = entry.name;
    const dir = path.join(jobsDir, name);
    if (!existsSync(path.join(dir, `${name}.network.json`))) continue;
    const files = await readdir(dir);
    const readme = files.includes("README.md") ? await readFile(path.join(dir, "README.md"), "utf8") : "";
    const parts = readmeParts(readme);
    const inputs = files
      .filter((f) => f.endsWith(".jsonl") && !f.startsWith("."))
      .sort((a, b) => (a === "inputs.jsonl" ? -1 : b === "inputs.jsonl" ? 1 : a.localeCompare(b)))
      .map((f) => `${root.id}:${manifest.jobs}/${name}/${f}`);
    const mine = runFiles.filter((f) => f.endsWith(`-${name}.result.json`)).slice(0, keep);
    const runs = await Promise.all(mine.map((f) => summarizeRun(root, manifest.runs, f.replace(/\.result\.json$/, ""))));
    out.push({
      root: root.id,
      name,
      network: `${root.id}:${manifest.jobs}/${name}/${name}.network.json`,
      title: parts.title ?? name,
      summary: parts.summary,
      effects: parts.effects,
      inputs,
      readme: readme ? `${root.id}:${manifest.jobs}/${name}/README.md` : null,
      form: !!manifest.form && files.includes("form.json"),
      runs,
    });
  }
  return out;
}

/** The runner's command line for one job, the manifest's placeholders filled. */
export function jobCommand(
  manifest: Manifest,
  fill: { job: string; inputs: string; out: string; stream: string },
  mode?: string,
  picksFile?: string,
): string[] {
  if (!SAFE.test(fill.job)) throw new Error(`"${fill.job}" is not a job name`);
  const args = manifest.run.map((a) =>
    a.replace(/\{(job|inputs|out|stream)\}/g, (_, k: keyof typeof fill) => fill[k]),
  );
  if (mode) {
    if (!manifest.modes || !manifest.modes.values.includes(mode)) throw new Error(`"${mode}" is not one of this repo's modes`);
    args.push(manifest.modes.flag, mode);
  }
  if (picksFile) {
    if (!manifest.picks) throw new Error("this repo's studio.json takes no model picks");
    args.push(manifest.picks.flag, picksFile);
  }
  return args;
}

/** The repo's form command for one job, with the values typed so far (as JSON). */
export function formCommand(manifest: Manifest, job: string, values: Record<string, unknown>): string[] {
  if (!manifest.form) throw new Error("this repo's studio.json has no form command");
  if (!SAFE.test(job)) throw new Error(`"${job}" is not a job name`);
  const json = JSON.stringify(values);
  return manifest.form.map((a) => a.replace(/\{(job|with)\}/g, (_, k: string) => (k === "job" ? job : json)));
}

/*
 * FORMS. A job's form.json, as the repo's command hands it to the page:
 *
 *   { "source": "request", "about": "…", "fields": [field, …], "rest": { …the example payload less the fields… } }
 *
 * A field: { key, label, type, required?, help?, default?, placeholder?, lines?, options?, many?, each?, join?,
 * of?, from? }. Types: "text" (lines > 1 is a text area), "list" (one per line: an array), "choice" (one of
 * `options`, or typed), "choices" (ticks: an array, or a string with `join`), "boolean", "number", "slug" (made
 * from the field `from` names until typed), "include" (keep the example's value of this key, or drop it).
 * `each: true` on a list or choices field makes one input line per value; `of` names the field whose change asks
 * the repo for this one's options again.
 */

/**
 * A run's model picks as the page sent them: { "<neuron key>": { channel, model } }, plain strings only. Which pairs
 * are allowed is the repo's to say (its runner refuses one off its offer list); this only keeps the shape.
 */
export function cleanPicks(raw: unknown): Record<string, { channel: string; model: string }> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, { channel: string; model: string }> = {};
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9_.-]{1,80}$/.test(key)) throw new Error(`"${key}" is not a neuron key`);
    const c = (v as { channel?: unknown })?.channel;
    const m = (v as { model?: unknown })?.model;
    if (typeof c !== "string" || typeof m !== "string" || !c || !m || c.length > 80 || m.length > 120) throw new Error(`${key}: a pick is { channel, model }`);
    out[key] = { channel: c, model: m };
  }
  return Object.keys(out).length ? out : null;
}
