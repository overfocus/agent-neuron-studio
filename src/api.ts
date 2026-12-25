// The page's side of the bridge: one helper, a few shapes.
import type { DescribeBody, NetworkDesc, TraceEvent } from "./types.ts";

export interface Entry {
  name: string;
  path: string;
  kind: "dir" | "network" | "neuron" | "inputs" | "doc" | "file";
  size: number | null;
  /** A directory: whether anything below it is a network's own file. */
  networks?: boolean;
}

export interface Workspace {
  roots: { id: string; label: string; dir: string; exists: boolean }[];
  engineRoot: string;
  engine: { path: string; text: string; commit: string | null };
}

export interface SchemaBundle {
  network: Record<string, any>;
  neuron: Record<string, any>;
  from: { network: string; neuron: string };
}

export interface FileBody {
  path: string;
  root: string;
  rel: string;
  text: string;
  mtime: number;
  size: number;
  kind: string;
}

export interface Diagnostic {
  file: string | null;
  line: number | null;
  col: number | null;
  message: string;
}

export interface CheckBody {
  ok: boolean;
  errors?: Diagnostic[];
  warnings?: Diagnostic[];
  error?: string;
}

export interface RunStart {
  run_id?: string;
  trace_path?: string;
  result_path?: string;
  stream_path?: string;
}

export interface JobRunSummary {
  id: string;
  at: string;
  ok: boolean | null;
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
  form: boolean;
  runs: JobRunSummary[];
}

export interface JobRoot {
  root: string;
  label: string;
  modes: string[];
  jobs: JobInfo[];
  /** Runs the studio started that have not ended (a reloaded page follows them again). */
  live: { run_id: string; job: string; started: string }[];
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public current?: { text: string; mtime: number },
  ) {
    super(message);
  }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const body = await r.json().catch(() => ({ error: `${r.status}${r.statusText ? ` ${r.statusText}` : ""}` }));
  if (!r.ok) throw new ApiError(r.status, body.error ?? `${r.status}`, body.current);
  return body as T;
}

const q = (path: string) => encodeURIComponent(path);
const send = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  workspace: () => call<Workspace>("/api/workspace"),
  schema: () => call<SchemaBundle>("/api/schema"),
  tree: (path: string) => call<{ path: string; entries: Entry[] }>(`/api/tree?path=${q(path)}`),
  file: (path: string) => call<FileBody>(`/api/file?path=${q(path)}`),
  write: (path: string, text: string, baseMtime?: number) => call<{ path: string; mtime: number }>("/api/file", send("PUT", { path, text, base_mtime: baseMtime })),
  create: (path: string, kind: string) => call<{ path: string; mtime: number; text: string }>("/api/file/new", send("POST", { path, kind })),
  check: (path: string, text?: string) => call<CheckBody>("/api/check", send("POST", { path, text })),
  describe: (path: string, text?: string) => call<{ isError: boolean; body: DescribeBody }>("/api/describe", send("POST", { path, text })),
  run: (path: string, inputs: string, timeout_ms?: number) => call<{ isError: boolean; body: { job_id?: string; error?: string } }>("/api/run", send("POST", { path, inputs, timeout_ms })),
  cliRun: (body: Record<string, unknown>) => call<RunStart>("/api/cli-run", send("POST", body)),
  kill: (id: string) => call<{ stopped: string }>(`/api/cli-runs/${id}/kill`, send("POST", {})),
  cliTrace: (id: string) => call<{ isError: boolean; body: { events?: TraceEvent[] } }>(`/api/cli-runs/${id}/trace`),
  pieces: (path: string) => call<{ pieces: { name: string; rel: string }[] }>(`/api/pieces?path=${q(path)}`),
  chat: (path: string, text: string) => call<{ run_id: string }>("/api/chat", send("POST", { path, text })),
  chatSend: (id: string, source: string, payload: unknown) => call<{ sent: true }>(`/api/chat/${id}/send`, send("POST", { source, payload })),
  chatFull: (id: string, cut: { kind: string; preview: string }) => call<{ payload: unknown }>(`/api/chat/${id}/full`, send("POST", cut)),
  jobList: () => call<{ roots: JobRoot[] }>("/api/job-list"),
  jobForm: (body: { root: string; job: string; with?: Record<string, unknown> }) =>
    call<{ form: import("./jobform.ts").Form | null; models?: import("./jobform.ts").Models }>("/api/job-form", send("POST", body)),
  jobRun: (body: { root: string; job: string; inputs?: string; text?: string; mode?: string; picks?: Record<string, { channel: string; model: string }> }) =>
    call<RunStart & { command?: string }>("/api/job-run", send("POST", body)),
  trace: (path: string) => call<{ isError: boolean; body: { events?: TraceEvent[]; error?: string } }>(`/api/trace?path=${q(path)}`),
};

/** A network's own description, from a describe body that worked. */
export function networkOf(body: DescribeBody): NetworkDesc | null {
  return body.ok ? body.network : null;
}

/** The short name a file shows in the tree and the header. */
export function shortName(ref: string): string {
  return (ref.split(":").pop() ?? ref).split("/").filter(Boolean).pop() ?? ref;
}
