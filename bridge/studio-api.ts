// The studio's bridge: one `neuron-engine mcp` child plus a few filesystem
// endpoints, behind the page.
//
// The engine stays the authority on what a file means. The bridge reads and
// writes text, and asks the engine to judge every file it touches
// (`check_network` for a network tree, a one-neuron probe network for a
// neuron file), to describe it, to run it and to hand back the trace. The
// only thing the bridge knows by itself is where a root begins.
//
//   GET  /api/workspace            the roots, and the engine's version
//   GET  /api/schema               the two closed schemas, as the engine serves them
//   GET  /api/tree?path=root:rel   one directory
//   GET  /api/file?path=root:rel   a file's text and mtime
//   PUT  /api/file                 {path, text, base_mtime?} write, refusing a stale base
//   POST /api/file/new             {path, kind} a starter file
//   POST /api/file/delete          {path}
//   POST /api/check                {path, text?} -> {ok, errors, warnings}
//   POST /api/describe             {path, text?} -> describe_network's body
//   POST /api/run                  {path, inputs, timeout_ms?} -> {job_id} (start_run, keep_trace)
//   POST /api/chat                 {path, text} -> {run_id}: a live run of a network the page made, fed line by line
//   POST /api/chat/:id/send        {source, payload}
//   POST /api/chat/:id/full        {kind, preview} -> {payload}: an answer the stream cut, whole
//   GET  /api/pieces?path=root:rel the neuron files a network at that path could name
//   GET  /api/jobs/:id/stream      SSE: state…, then done with the trace's events
//   POST /api/cli-run              {path, inputs, …} -> {run_id}: a real `neuron-engine run`
//   GET  /api/cli-runs/:id/stream  SSE: log, desk, events…, then done
//   POST /api/cli-runs/:id/kill
//   GET  /api/trace?path=root:rel  read_trace
//   GET  /api/job-list             the jobs of every root with a studio.json (bridge/jobs.ts), with their last runs
//   POST /api/job-form             {root, job, with?} -> {form}: the repo's form command (choices filled)
//   POST /api/job-run              {root, job, inputs?, text?, mode?, picks?} -> {run_id}: the repo's own runner, followed
//                                  on /api/cli-runs/:id/stream like a command-line run
//
// A network with `human` neurons is refused by the engine's MCP surface (the
// desk belongs to the person, not to a tool call), so the studio starts those
// on the engine's command line and shows the desk's own page in the page.
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { existsSync, rmSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import path from "node:path";
import { McpClient, type Notification } from "./mcp-client.ts";
import { cleanPicks, formCommand, jobCommand, listJobs, readManifest } from "./jobs.ts";
import { editable, PathError, READ_CAP, resolveInRoot, rootsFrom, rootsInfo, sizeOf, type Root } from "./paths.ts";

export interface StudioOptions {
  /** The agent-neuron checkout: the MCP server's working directory. */
  engineRoot: string;
  /** The `neuron-engine` binary. */
  engine: string;
  /** Override the workspace roots (tests, STUDIO_ROOTS). */
  roots?: Root[];
  /** The directory roots are resolved against. */
  cwd?: string;
}

interface Diagnostic {
  file: string | null;
  line: number | null;
  col: number | null;
  message: string;
}

interface CheckBody {
  ok: boolean;
  errors?: Diagnostic[];
  warnings?: Diagnostic[];
  error?: string;
}

/** One `neuron-engine run` the studio started, for the human-network path. */
interface CliRun {
  id: string;
  child: ChildProcess;
  dir: string;
  streamPath: string;
  tracePath: string;
  resultPath: string;
  desk?: string;
  people: unknown[];
  lines: string[];
  events: unknown[];
  read: number;
  ended: boolean;
  code: number | null;
  /** A job's run (POST /api/job-run): which job, from which root. */
  job?: { root: string; name: string; started: string };
  /** A chat (POST /api/chat): its scratch, and the clock that ends it when nobody writes. */
  chat?: { out: string; probe: string; idle: NodeJS.Timeout };
}

/** A chat nobody has written to for this long is over. */
const CHAT_IDLE_MS = 30 * 60 * 1000;

export function createStudio(opts: StudioOptions) {
  const engineRoot = path.resolve(opts.engineRoot);
  const roots = opts.roots ?? rootsFrom(process.env, opts.cwd ?? process.cwd());
  let client: Promise<McpClient> | undefined;
  let startedFrom = 0;
  let streaming = 0;
  const runs = new Map<string, CliRun>();
  let version: { path: string; text: string; commit: string | null } | undefined;

  const builtAt = () => {
    try {
      return statSync(opts.engine).mtimeMs;
    } catch {
      return 0;
    }
  };

  // A rebuilt engine must not be shadowed by a child started from the old
  // binary: the child is replaced at its next use, unless a run is streaming.
  function mcp(): Promise<McpClient> {
    if (client && streaming === 0 && builtAt() !== startedFrom) {
      const old = client;
      client = undefined;
      void old.then((c) => c.close()).catch(() => {});
      process.stderr.write("[studio] the engine binary changed: starting a fresh neuron-engine mcp\n");
    }
    if (!client) {
      startedFrom = builtAt();
      const starting: Promise<McpClient> = McpClient.start({ command: opts.engine, cwd: engineRoot }).then((c) => {
        c.on("log", (l: string) => process.stderr.write(`[neuron-engine] ${l}`));
        c.on("exit", () => {
          if (client === starting) client = undefined;
        });
        return c;
      });
      starting.catch(() => {
        if (client === starting) client = undefined;
      });
      client = starting;
    }
    return client;
  }

  function engineVersion() {
    if (version) return version;
    const out = spawnSync(opts.engine, ["--version"], { encoding: "utf8" });
    const text = (out.stdout ?? "").trim() || (out.stderr ?? "").trim();
    const words = out.status === 0 ? text.split(" ") : [];
    const commit = words.length === 3 && words[0] === "neuron-engine" ? words[2] : null;
    version = { path: opts.engine, text, commit };
    return version;
  }

  // -- What a directory holds, for the tree's default filter ----------------

  const networkCache = new Map<string, { at: number; value: boolean }>();

  /**
   * Whether a directory holds, anywhere below it, a network file, a neuron
   * file or a `.jsonl`. The answer is what lets the page hide a `docs/` that
   * has nothing to do with a network. Cached for a minute: a listing walks a
   * whole checkout once, not once per repaint.
   */
  async function hasNetworks(dir: string): Promise<boolean> {
    const hit = networkCache.get(dir);
    if (hit && Date.now() - hit.at < 60_000) return hit.value;
    const value = await walkForNetworks(dir, { left: 40_000 });
    networkCache.set(dir, { at: Date.now(), value });
    return value;
  }

  async function walkForNetworks(dir: string, budget: { left: number }): Promise<boolean> {
    if (budget.left <= 0) return true; // too big to answer: show it rather than hide it
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (budget.left-- <= 0) return true;
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
        if (await walkForNetworks(path.join(dir, entry.name), budget)) return true;
      } else if (NETWORKISH.has(classify(entry.name))) return true;
    }
    return false;
  }

  // -- Files --------------------------------------------------------------

  async function tree(ref: string) {
    const { root, abs, rel } = resolveInRoot(roots, ref);
    const entries = await readdir(abs, { withFileTypes: true }).catch((e) => {
      throw new HttpError(400, `${ref}: ${(e as NodeJS.ErrnoException).code === "ENOENT" ? "no such directory" : (e as Error).message}`);
    });
    const kept = entries.filter((e) => !e.name.startsWith(".") && !SKIP_DIRS.has(e.name));
    const out = await Promise.all(
      kept.map(async (e) => {
        const kind = e.isDirectory() ? "dir" : (classify(e.name) as string);
        return {
          name: e.name,
          path: `${root.id}:${rel ? `${rel}/` : ""}${e.name}`,
          kind,
          size: e.isDirectory() ? null : sizeOf(path.join(abs, e.name)),
          // Whether anything under this directory is a network file, a neuron
          // file or a .jsonl: the page hides a directory that holds none.
          networks: e.isDirectory() ? await hasNetworks(path.join(abs, e.name)) : undefined,
        };
      }),
    );
    out.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
    return { path: ref, root: root.id, rel, entries: out };
  }

  async function file(ref: string) {
    const { abs, rel, root } = resolveInRoot(roots, ref);
    const st = statSync(abs, { throwIfNoEntry: false });
    if (!st || !st.isFile()) throw new HttpError(404, `${ref}: no such file`);
    if (st.size > READ_CAP) throw new HttpError(413, `${ref}: ${st.size} bytes is over the ${READ_CAP} the studio reads`);
    if (!editable(abs)) throw new HttpError(415, `${ref}: not a text file`);
    const text = await readFile(abs, "utf8");
    return { path: ref, root: root.id, rel, text, mtime: st.mtimeMs, size: st.size, kind: classify(path.basename(abs)) };
  }

  async function write(ref: unknown, text: unknown, baseMtime: unknown) {
    if (typeof text !== "string") throw new HttpError(400, "a write needs the file's text");
    const { abs, rel, root } = resolveInRoot(roots, String(ref));
    if (!editable(abs)) throw new HttpError(415, `${rel}: not a text file`);
    const st = statSync(abs, { throwIfNoEntry: false });
    if (st && typeof baseMtime === "number" && Math.abs(st.mtimeMs - baseMtime) > 1) {
      const now = await readFile(abs, "utf8");
      const error = new HttpError(409, `${rel} changed on disk since it was read; nothing was written`);
      (error as HttpError & { current?: unknown }).current = { text: now, mtime: st.mtimeMs };
      throw error;
    }
    await writeFile(abs, text, "utf8");
    const after = statSync(abs);
    return { path: `${root.id}:${rel}`, mtime: after.mtimeMs, size: after.size };
  }

  async function create(body: Record<string, unknown>) {
    const ref = String(body.path ?? "");
    const kind = String(body.kind ?? "");
    const { abs, rel, root } = resolveInRoot(roots, ref);
    if (existsSync(abs)) throw new HttpError(409, `${rel} is already there`);
    const text = template(kind, path.basename(abs));
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, text, "utf8");
    return { path: `${root.id}:${rel}`, mtime: statSync(abs).mtimeMs, text };
  }

  async function remove(ref: unknown) {
    const { abs, rel } = resolveInRoot(roots, String(ref));
    if (!existsSync(abs)) throw new HttpError(404, `${rel}: no such file`);
    const st = statSync(abs);
    if (st.isDirectory()) throw new HttpError(400, `${rel}: a directory is not deleted here`);
    await unlink(abs);
    return { removed: rel };
  }

  // -- The engine's judgement ---------------------------------------------

  /**
   * A scratch file in the same directory as the file being checked, so a
   * relative path inside it (a composed network, a neuron's own file) still
   * resolves the way the real file's would.
   */
  async function scratch(dir: string, suffix: string, text: string) {
    const p = path.join(dir, `.studio-check-${randomBytes(4).toString("hex")}${suffix}`);
    await writeFile(p, text, "utf8");
    return p;
  }

  async function check(body: Record<string, unknown>): Promise<CheckBody> {
    const ref = String(body.path ?? "");
    const text = typeof body.text === "string" ? body.text : undefined;
    const { abs, rel, root } = resolveInRoot(roots, ref);
    const isNeuron = /\.neuron\.json$/.test(abs);
    const real = existsSync(abs) ? abs : undefined;
    if (text === undefined && !real) throw new HttpError(404, `${rel}: no such file`);

    const dir = path.dirname(abs);
    const cleanups: string[] = [];
    let probe = abs;
    /** A diagnostic's file, named from the checked file's own directory. */
    const nameOf = (diags: Diagnostic[] | undefined): Diagnostic[] =>
      (diags ?? []).map((d) => {
        if (!d.file) return d;
        const f = path.resolve(dir, d.file);
        if (f === probe) return { ...d, file: path.basename(abs) };
        if (f.startsWith(dir + path.sep)) return { ...d, file: path.relative(dir, f) };
        return d;
      });
    try {
      if (isNeuron) {
        // A neuron file is judged through a one-neuron network that names it
        // (SPEC 2.10): the schema alone cannot say what `check` says.
        let neuronFile = real;
        if (text !== undefined) {
          neuronFile = await scratch(dir, ".neuron.json", text);
          cleanups.push(neuronFile);
        }
        const name = path.basename(neuronFile!);
        probe = await scratch(
          dir,
          ".network.json",
          JSON.stringify({ version: 0, name: "studio-check", neurons: [{ id: "probe", neuron: name }], links: [] }, null, 2) + "\n",
        );
        cleanups.push(probe);
      } else if (text !== undefined) {
        probe = await scratch(dir, ".network.json", text);
        cleanups.push(probe);
      } else {
        probe = real!;
      }
      const c = await mcp();
      const r = await c.callTool<CheckBody>("check_network", { file: probe });
      const body = r.body ?? ({ ok: false, errors: [{ file: null, line: null, col: null, message: "no answer" }] } as CheckBody);
      return {
        ok: body.ok === true,
        errors: nameOf(body.errors),
        warnings: nameOf(body.warnings),
        error: body.error,
      };
    } finally {
      for (const p of cleanups) await unlink(p).catch(() => {});
    }
  }

  async function describe(body: Record<string, unknown>) {
    const ref = String(body.path ?? "");
    const text = typeof body.text === "string" ? body.text : undefined;
    const { abs, rel } = resolveInRoot(roots, ref);
    if (text === undefined) {
      const c = await mcp();
      return await c.callTool("describe_network", { file: abs });
    }
    // An unsaved tree: describe exactly what `check` above would see.
    const dir = path.dirname(abs);
    const probe = await scratch(dir, ".network.json", text);
    try {
      const c = await mcp();
      // Awaited, never returned from the try: the finally below deletes the
      // scratch file, and it must outlive the engine's read of it.
      return await c.callTool("describe_network", { file: probe });
    } finally {
      await unlink(probe).catch(() => {});
    }
  }

  function parseInputs(input: unknown): unknown[] {
    if (Array.isArray(input)) return input;
    if (typeof input !== "string") throw new HttpError(400, "inputs are the producer's JSONL, one object per line");
    return input
      .split("\n")
      .map((line, i) => ({ line: line.trim(), i }))
      .filter((l) => l.line)
      .map((l) => {
        try {
          return JSON.parse(l.line);
        } catch {
          throw new HttpError(400, `inputs line ${l.i + 1} is not JSON`);
        }
      });
  }

  async function run(body: Record<string, unknown>) {
    const { abs } = resolveInRoot(roots, String(body.path ?? ""));
    const inputs = parseInputs(body.inputs);
    if (!inputs.length) throw new HttpError(400, "a run needs at least one input");
    const timeout = typeof body.timeout_ms === "number" ? body.timeout_ms : 60000;
    const c = await mcp();
    return c.callTool("start_run", { file: abs, inputs, keep_trace: true, timeout_ms: timeout });
  }

  // -- The command-line run (human neurons, grants, peers) -----------------

  async function cliRun(body: Record<string, unknown>) {
    const { abs, root } = resolveInRoot(roots, String(body.path ?? ""));
    const inputs = parseInputs(body.inputs);
    if (!inputs.length) throw new HttpError(400, "a run needs at least one input");
    const id = randomBytes(6).toString("hex");
    const scratchDir = path.join(root.dir, ".studio");
    const runDir = path.join(scratchDir, "runs");
    await mkdir(runDir, { recursive: true });
    const inputsPath = path.join(runDir, `${id}.inputs.jsonl`);
    const streamPath = path.join(runDir, `${id}.stream.jsonl`);
    const tracePath = path.join(runDir, `${id}.trace.jsonl`);
    const resultPath = path.join(runDir, `${id}.result.json`);
    await writeFile(inputsPath, inputs.map((i) => JSON.stringify(i)).join("\n") + "\n", "utf8");

    const args = ["run", abs, "--inputs", inputsPath, "--stream", streamPath, "--trace", tracePath, "--result", resultPath];
    for (const flag of ["grants", "peers", "confine"] as const) {
      const value = body[flag];
      if (typeof value === "string" && value) args.push(`--${flag}`, resolveInRoot(roots, value).abs);
    }
    for (const flag of ["at_once", "ping"] as const) {
      const value = body[flag];
      if (typeof value === "number" || (typeof value === "string" && value)) args.push(`--${flag.replace("_", "-")}`, String(value));
    }
    const child = spawn(opts.engine, args, { cwd: root.dir, stdio: ["ignore", "pipe", "pipe"] });
    // A run left behind would hold its desk and its processes, so every
    // command-line run has a lifetime: the one the page asked for, or a
    // quarter of an hour. The page's Stop button ends one sooner.
    const timeout = typeof body.timeout_ms === "number" && body.timeout_ms > 0 ? body.timeout_ms : 15 * 60 * 1000;
    track(id, child, root.dir, { streamPath, tracePath, resultPath }, timeout, "the engine");
    return { run_id: id, stream_path: streamPath, trace_path: tracePath, result_path: resultPath };
  }

  /** Keep a started child's log, desk and exit, for the stream to follow. */
  function track(
    id: string,
    child: ChildProcess,
    dir: string,
    files: { streamPath: string; tracePath: string; resultPath: string },
    lifetime: number | null,
    what: string,
  ) {
    const run: CliRun = {
      id,
      child,
      dir,
      ...files,
      people: [],
      lines: [],
      events: [],
      read: 0,
      ended: false,
      code: null,
    };
    const note = (line: string) => {
      run.lines.push(line);
      if (run.lines.length > 500) run.lines.shift();
      const desk = line.match(/^desk: (http:\/\/\S+)/);
      if (desk) run.desk = desk[1];
      const person = line.match(/^desk person: (\{.*\})$/);
      if (person) {
        try {
          run.people.push(JSON.parse(person[1]));
        } catch {
          /* a line that is not the record */
        }
      }
    };
    const byLine = (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n")) if (line.trim()) note(line);
    };
    child.stderr?.on("data", byLine);
    child.stdout?.on("data", byLine);
    child.on("exit", (code) => {
      run.ended = true;
      run.code = code;
    });
    child.on("error", (e) => {
      note(`cannot start ${what}: ${e.message}`);
      run.ended = true;
      run.code = -1;
    });
    runs.set(id, run);
    if (lifetime !== null) setTimeout(() => kill(id), lifetime).unref();
  }

  // -- A chat: a live run, fed from the page -------------------------------

  /**
   * The page makes the network (src/chat.ts) and the bridge runs it: a scratch
   * file beside the open one, so the paths in it still resolve, and the
   * engine's own live run (decision 0020) reading messages on its stdin.
   */
  async function chatStart(body: Record<string, unknown>) {
    const { abs, root } = resolveInRoot(roots, String(body.path ?? ""));
    if (!abs.endsWith(".network.json")) throw new HttpError(400, "a chat needs a network file");
    if (typeof body.text !== "string") throw new HttpError(400, "a chat needs the network's text");
    const out = await mkdtemp(path.join(tmpdir(), "studio-chat-"));
    const probe = await scratch(path.dirname(abs), ".network.json", body.text.replaceAll("@chat-out@", JSON.stringify(out).slice(1, -1)));
    const id = randomBytes(6).toString("hex");
    const streamPath = path.join(out, "stream.jsonl");
    const child = spawn(opts.engine, ["run", probe, "--inputs", "-", "--stream", streamPath], { cwd: root.dir, stdio: ["pipe", "pipe", "pipe"] });
    // An engine that has gone breaks the pipe; its exit already says so.
    child.stdin?.on("error", () => {});
    track(id, child, root.dir, { streamPath, tracePath: path.join(out, "none"), resultPath: path.join(out, "none") }, null, "the engine");
    const idle = setTimeout(() => kill(id), CHAT_IDLE_MS).unref();
    runs.get(id)!.chat = { out, probe, idle };
    child.on("close", () => {
      clearTimeout(idle);
      rmSync(probe, { force: true });
      // The page may still be asking for the last long answer.
      setTimeout(() => rmSync(out, { recursive: true, force: true }), 60_000).unref();
    });
    child.on("error", () => rmSync(probe, { force: true }));
    return { run_id: id };
  }

  /** What the chats wrote, taken away at once: the studio is going. */
  function sweep(): void {
    for (const { chat } of runs.values()) {
      if (!chat) continue;
      rmSync(chat.probe, { force: true });
      rmSync(chat.out, { recursive: true, force: true });
    }
  }

  function chatOf(id: string): CliRun & { chat: NonNullable<CliRun["chat"]> } {
    const run = runs.get(id);
    if (!run?.chat) throw new HttpError(404, `no chat ${id}`);
    return run as CliRun & { chat: NonNullable<CliRun["chat"]> };
  }

  function chatSend(id: string, body: Record<string, unknown>) {
    const run = chatOf(id);
    if (run.ended || !run.child.stdin?.writable) throw new HttpError(410, "the chat is over");
    if (typeof body.source !== "string" || body.payload === undefined) throw new HttpError(400, "a message needs a source and a payload");
    run.child.stdin.write(JSON.stringify({ source: body.source, payload: body.payload }) + "\n");
    run.chat.idle.refresh();
    return { sent: true };
  }

  /** The stubs keep each payload in a file of its own; the stream's first 2000 characters say which. */
  async function chatFull(id: string, body: Record<string, unknown>) {
    const { chat } = chatOf(id);
    const preview = String(body.preview ?? "");
    if (!preview) throw new HttpError(400, "which answer?");
    for (const name of await readdir(chat.out)) {
      if (!name.endsWith(".json")) continue;
      const text = (await readFile(path.join(chat.out, name), "utf8")).trim();
      try {
        const payload = JSON.parse(text) as unknown;
        const whole = body.kind === "text" ? payload : text;
        if (typeof whole === "string" && whole.startsWith(preview)) return { payload };
      } catch {
        /* still being written */
      }
    }
    throw new HttpError(404, "the whole answer was not kept");
  }

  // -- Pieces: the neuron files a network could name -----------------------

  async function pieces(ref: string) {
    const { abs, root } = resolveInRoot(roots, ref);
    const from = path.dirname(abs);
    const found: { name: string; rel: string }[] = [];
    const left = { dirs: 4000 };
    const walk = async (dir: string): Promise<void> => {
      if (left.dirs-- <= 0 || found.length >= 300) return;
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
        if (e.isDirectory()) await walk(path.join(dir, e.name));
        else if (e.isFile() && classify(e.name) === "neuron") found.push({ name: e.name.replace(/\.neuron\.json$/, ""), rel: path.relative(from, path.join(dir, e.name)) });
      }
    };
    // `abs` has its links resolved; the root it is measured from must too.
    await walk(await realpath(root.dir));
    // The nearest first: what sits beside the network is most likely meant for it.
    const far = (rel: string) => rel.split(path.sep).length;
    return { pieces: found.sort((a, b) => far(a.rel) - far(b.rel) || a.rel.localeCompare(b.rel)) };
  }

  // -- Jobs: a repo's own runner, from its studio.json ---------------------

  async function jobList() {
    const out = [];
    for (const root of roots) {
      if (!existsSync(root.dir)) continue;
      const manifest = await readManifest(root);
      if (!manifest) continue;
      const jobs = await listJobs(root, manifest);
      const live = [...runs.values()].filter((r) => !r.ended && r.job && r.job.root === root.id).map((r) => ({ run_id: r.id, job: r.job!.name, started: r.job!.started }));
      out.push({ root: root.id, label: root.label, modes: manifest.modes?.values ?? [], jobs, live });
    }
    return { roots: out };
  }

  /** A job's form, from the repo's own command (choices it computes: sites, branches). */
  async function jobForm(body: Record<string, unknown>) {
    const root = roots.find((r) => r.id === body.root);
    if (!root) throw new HttpError(400, `no workspace root "${String(body.root)}"`);
    const manifest = await readManifest(root);
    if (!manifest?.form) throw new HttpError(400, `${root.id} has no form command in its studio.json`);
    const values = body.with && typeof body.with === "object" ? (body.with as Record<string, unknown>) : {};
    let command: string[];
    try {
      command = formCommand(manifest, String(body.job ?? ""), values);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
      const child = spawn(command[0], command.slice(1), { cwd: root.dir, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout?.on("data", (c: Buffer) => (stdout += c.toString("utf8")));
      child.stderr?.on("data", (c: Buffer) => (stderr += c.toString("utf8")));
      const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
      child.on("close", (code) => (clearTimeout(timer), done({ code, stdout, stderr })));
      child.on("error", (e) => (clearTimeout(timer), done({ code: -1, stdout: "", stderr: e.message })));
    });
    if (out.code !== 0) throw new HttpError(502, `the form command failed: ${out.stderr.trim().split("\n").pop() ?? out.code}`);
    try {
      return JSON.parse(out.stdout) as unknown;
    } catch {
      throw new HttpError(502, "the form command did not answer JSON");
    }
  }

  async function jobRun(body: Record<string, unknown>) {
    const root = roots.find((r) => r.id === body.root);
    if (!root) throw new HttpError(400, `no workspace root "${String(body.root)}"`);
    const manifest = await readManifest(root);
    if (!manifest) throw new HttpError(400, `${root.id} has no studio.json: it is not a repo of jobs`);
    const job = String(body.job ?? "");
    const known = (await listJobs(root, manifest, 0)).find((j) => j.name === job);
    if (!known) throw new HttpError(404, `${root.id} has no job "${job}"`);
    const id = randomBytes(6).toString("hex");
    const runDir = path.join(root.dir, ".studio", "runs");
    await mkdir(runDir, { recursive: true });
    // The inputs: one of the job's own lists, or the text the page sent (kept beside the studio's other scratch).
    let inputs: string;
    if (typeof body.text === "string" && body.text.trim()) {
      const lines = parseInputs(body.text);
      if (!lines.length) throw new HttpError(400, "a run needs at least one input");
      inputs = path.join(runDir, `${id}.inputs.jsonl`);
      await writeFile(inputs, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf8");
    } else {
      const ref = typeof body.inputs === "string" && body.inputs ? body.inputs : known.inputs[0];
      if (!ref || !known.inputs.includes(ref)) throw new HttpError(400, `pick one of ${job}'s inputs files`);
      inputs = resolveInRoot(roots, ref).abs;
    }
    const prefix = `${new Date().toISOString().replace(/[:.]/g, "-")}-${job}`;
    const out = `${manifest.runs}/${prefix}`;
    const streamPath = path.join(runDir, `${id}.stream.jsonl`);
    const mode = typeof body.mode === "string" && body.mode ? body.mode : undefined;
    let command: string[];
    try {
      // The run's own model per neuron, kept beside its other scratch.
      const picks = cleanPicks(body.picks);
      let picksFile: string | undefined;
      if (picks) {
        picksFile = path.join(runDir, `${id}.picks.json`);
        await writeFile(picksFile, JSON.stringify(picks, null, 2) + "\n", "utf8");
      }
      command = jobCommand(manifest, { job, inputs, out, stream: streamPath }, mode, picksFile);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const child = spawn(command[0], command.slice(1), { cwd: root.dir, stdio: ["ignore", "pipe", "pipe"] });
    // A job may wait a day on a person (decision 0024): its lifetime is a day and an hour, and Stop ends it sooner.
    track(id, child, root.dir, { streamPath, tracePath: path.join(root.dir, `${out}.trace.jsonl`), resultPath: path.join(root.dir, `${out}.result.json`) }, 25 * 3600 * 1000, `${job}'s runner`);
    runs.get(id)!.job = { root: root.id, name: job, started: new Date().toISOString() };
    return { run_id: id, stream_path: streamPath, trace_path: `${root.id}:${out}.trace.jsonl`, result_path: `${root.id}:${out}.result.json`, command: command.join(" ") };
  }

  async function cliEvents(run: CliRun) {
    const st = statSync(run.streamPath, { throwIfNoEntry: false });
    if (!st || st.size <= run.read) return;
    const text = await readFile(run.streamPath);
    // Up to the last whole line: what follows it is still being written.
    const end = text.lastIndexOf(10) + 1;
    const fresh = text.subarray(run.read, end).toString("utf8");
    run.read = Math.max(run.read, end);
    for (const line of fresh.split("\n")) {
      if (!line.trim()) continue;
      try {
        run.events.push(JSON.parse(line));
      } catch {
        /* a line that is not an event */
      }
    }
  }

  function kill(id: string) {
    const run = runs.get(id);
    if (!run || run.ended) return;
    run.child.kill("SIGTERM");
    setTimeout(() => {
      if (!run.ended) run.child.kill("SIGKILL");
    }, 2000).unref();
  }

  async function cliStream(id: string, req: IncomingMessage, res: ServerResponse) {
    const run = runs.get(id);
    if (!run) throw new HttpError(404, `no run ${id}`);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    let closed = false;
    let sentLines = 0;
    let sentEvents = 0;
    // A page that goes away does not end the run: its desk may be open in
    // another window, and the run's lifetime is the one set at its start.
    // (`res` rather than `req`: a request with no body is "complete" at once,
    // and `req.on("close")` would end every stream as it opened.)
    res.on("close", () => {
      closed = true;
    });
    while (!closed) {
      while (sentLines < run.lines.length) send("log", { line: run.lines[sentLines++] });
      await cliEvents(run);
      if (sentEvents < run.events.length) {
        const fresh = run.events.slice(sentEvents);
        sentEvents = run.events.length;
        send("events", { events: fresh });
      }
      if (run.desk) {
        send("desk", { url: run.desk, people: run.people });
        run.desk = undefined; // announced once
      }
      if (run.ended) {
        await cliEvents(run);
        if (sentEvents < run.events.length) send("events", { events: run.events.slice(sentEvents) });
        // A run that refused writes neither file; a half-written one is not
        // worth failing the stream over.
        const result = await readFile(run.resultPath, "utf8")
          .then((t) => JSON.parse(t) as unknown)
          .catch(() => undefined);
        // The trace is one JSON document (TRACE.md); a stream is one event
        // per line. Accept either, and never fail the stream over a file.
        const events = await readFile(run.tracePath, "utf8")
          .then((t) => {
            try {
              const doc = JSON.parse(t) as { events?: unknown[] };
              if (Array.isArray(doc.events)) return doc.events;
            } catch {
              /* not one document: try the stream's shape */
            }
            return t
              .split("\n")
              .filter((l) => l.trim())
              .map((l) => JSON.parse(l) as unknown);
          })
          .catch(() => undefined);
        send("done", { code: run.code, result, trace_events: events, trace_path: run.tracePath });
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    res.end();
    // The record stays, so the page can read the trace it left; the oldest
    // ones go when there are more than a handful. One still going stays: a
    // run the bridge has forgotten is a run nobody can stop.
    for (const [old, r] of runs) {
      if (runs.size <= 20) break;
      if (r.ended && old !== id) runs.delete(old);
    }
  }

  /** The trace a command-line run wrote: the studio's own scratch, by run id. */
  async function cliTrace(id: string) {
    const run = runs.get(id);
    if (!run) throw new HttpError(404, `no run ${id} (a restarted studio forgets its runs)`);
    const c = await mcp();
    return c.callTool("read_trace", { path: run.tracePath });
  }

  // -- The MCP job stream (no human neurons) -------------------------------

  async function stream(jobId: string, req: IncomingMessage, res: ServerResponse) {
    const c = await mcp();
    const uri = `run://${jobId}`;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    let ended = false;
    let reading = false;
    let dirty = false;
    streaming++;

    const finish = () => {
      if (ended) return;
      ended = true;
      streaming--;
      c.off("notification", onNote);
      c.request("resources/unsubscribe", { uri }).catch(() => {});
      res.end();
    };

    const refresh = async (): Promise<void> => {
      if (ended) return;
      if (reading) {
        dirty = true;
        return;
      }
      reading = true;
      try {
        const state = await c.readJson<{ status: string; trace_path?: string; [k: string]: unknown }>(uri);
        if (state.status === "running") {
          send("state", state);
        } else {
          let traceEvents: unknown[] | undefined;
          if (state.trace_path) {
            const t = await c.callTool<{ events?: unknown[] }>("read_trace", { path: state.trace_path });
            if (!t.isError) traceEvents = t.body.events;
          }
          send("done", { ...state, trace_events: traceEvents });
          finish();
          return;
        }
      } catch (e) {
        send("error", { message: (e as Error).message });
        finish();
        return;
      } finally {
        reading = false;
      }
      if (dirty) {
        dirty = false;
        void refresh();
      }
    };

    const onNote = (n: Notification) => {
      if (n.method === "notifications/resources/updated" && n.params?.uri === uri) void refresh();
    };
    c.on("notification", onNote);
    res.on("close", finish);
    try {
      await c.request("resources/subscribe", { uri });
    } catch (e) {
      send("error", { message: (e as Error).message });
      finish();
      return;
    }
    await refresh();
  }

  // -- What the page may ask for --------------------------------------------

  async function workspace() {
    return { roots: rootsInfo(roots), engineRoot, engine: engineVersion(), studio: path.resolve(".") };
  }

  async function schemas() {
    const c = await mcp();
    const read = await c.request<{ contents: { text: string }[] }>("resources/read", { uri: "spec://network.schema.json" });
    const network = JSON.parse(read.contents[0].text) as unknown;
    const neuronFile = path.join(engineRoot, "spec/neuron.schema.json");
    const neuron = JSON.parse(await readFile(neuronFile, "utf8")) as unknown;
    return { network, neuron, from: { network: "the engine's spec://network.schema.json", neuron: neuronFile } };
  }

  async function trace(ref: string) {
    const { abs } = resolveInRoot(roots, ref);
    const c = await mcp();
    return c.callTool("read_trace", { path: abs });
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!url.pathname.startsWith("/api/")) return false;
    // The bridge runs programs, so only its own page may ask: a browser names
    // the page a request comes from, and another site's is refused.
    const origin = req.headers.origin;
    if (req.method !== "GET" && origin !== undefined && (!URL.canParse(origin) || new URL(origin).host !== req.headers.host))
      throw new HttpError(403, "only the studio's own page may ask for that");
    const body = req.method === "GET" ? {} : await readBody(req);
    if (req.method === "GET" && url.pathname === "/api/workspace") return json(res, 200, await workspace()), true;
    if (req.method === "GET" && url.pathname === "/api/schema") return json(res, 200, await schemas()), true;
    if (req.method === "GET" && url.pathname === "/api/tree") return json(res, 200, await tree(url.searchParams.get("path") ?? "")), true;
    if (req.method === "GET" && url.pathname === "/api/file") return json(res, 200, await file(url.searchParams.get("path") ?? "")), true;
    if (req.method === "GET" && url.pathname === "/api/trace") return json(res, 200, await trace(url.searchParams.get("path") ?? "")), true;
    if (req.method === "PUT" && url.pathname === "/api/file") return json(res, 200, await write(body.path, body.text, body.base_mtime)), true;
    if (req.method === "POST" && url.pathname === "/api/file/new") return json(res, 200, await create(body)), true;
    if (req.method === "POST" && url.pathname === "/api/file/delete") return json(res, 200, await remove(body.path)), true;
    if (req.method === "POST" && url.pathname === "/api/check") return json(res, 200, await check(body)), true;
    if (req.method === "POST" && url.pathname === "/api/describe") return json(res, 200, await describe(body)), true;
    if (req.method === "POST" && url.pathname === "/api/run") return json(res, 200, await run(body)), true;
    if (req.method === "POST" && url.pathname === "/api/cli-run") return json(res, 200, await cliRun(body)), true;
    if (req.method === "GET" && url.pathname === "/api/job-list") return json(res, 200, await jobList()), true;
    if (req.method === "POST" && url.pathname === "/api/job-run") return json(res, 200, await jobRun(body)), true;
    if (req.method === "POST" && url.pathname === "/api/job-form") return json(res, 200, await jobForm(body)), true;
    if (req.method === "GET" && url.pathname === "/api/pieces") return json(res, 200, await pieces(url.searchParams.get("path") ?? "")), true;
    if (req.method === "POST" && url.pathname === "/api/chat") return json(res, 200, await chatStart(body)), true;
    const chatMatch = url.pathname.match(/^\/api\/chat\/([a-f0-9]+)\/(send|full)$/);
    if (req.method === "POST" && chatMatch) return json(res, 200, chatMatch[2] === "send" ? chatSend(chatMatch[1], body) : await chatFull(chatMatch[1], body)), true;
    const cliTraceMatch = url.pathname.match(/^\/api\/cli-runs\/([A-Za-z0-9_-]+)\/trace$/);
    if (req.method === "GET" && cliTraceMatch) return json(res, 200, await cliTrace(cliTraceMatch[1])), true;
    const killMatch = url.pathname.match(/^\/api\/cli-runs\/([A-Za-z0-9_-]+)\/kill$/);
    if (req.method === "POST" && killMatch) return kill(killMatch[1]), json(res, 200, { stopped: killMatch[1] }), true;
    const jobStream = url.pathname.match(/^\/api\/jobs\/([A-Za-z0-9_-]+)\/stream$/);
    if (req.method === "GET" && jobStream) return await stream(jobStream[1], req, res), true;
    const cliStreamMatch = url.pathname.match(/^\/api\/cli-runs\/([A-Za-z0-9_-]+)\/stream$/);
    if (req.method === "GET" && cliStreamMatch) return await cliStream(cliStreamMatch[1], req, res), true;
    return json(res, 404, { error: "no such endpoint" }), true;
  }

  return {
    sweep,
    middleware(req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) {
      handle(req, res)
        .then((done) => {
          if (!done) next();
        })
        .catch((e) => {
          if (res.headersSent) return res.end();
          const status = e instanceof HttpError ? e.status : e instanceof PathError ? 400 : 500;
          json(res, status, { error: (e as Error).message, current: (e as { current?: unknown }).current });
        });
    },
    async close() {
      for (const id of runs.keys()) kill(id);
      sweep();
      if (client) (await client.catch(() => undefined))?.close();
    },
  };
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Directories never worth walking for the tree: build output and caches. */
const SKIP_DIRS = new Set(["node_modules", "target", "dist", "build", "vendor", ".git", ".studio"]);

/** The kinds a network is made of, plus the lists a run reads and leaves. */
const NETWORKISH = new Set(["network", "neuron", "inputs"]);

function classify(name: string): string {
  if (name.endsWith(".network.json")) return "network";
  if (name.endsWith(".neuron.json")) return "neuron";
  if (name.endsWith(".inputs.jsonl") || name.endsWith(".jsonl")) return "inputs";
  if (name.endsWith(".md")) return "doc";
  return "file";
}

/** A starter file, so a new thing begins at a shape the engine accepts. */
function template(kind: string, name: string): string {
  const id = path
    .basename(name)
    .replace(/\.(network|neuron)\.json$|\.jsonl$/, "")
    .replace(/[^A-Za-z0-9_-]/g, "-")
    .replace(/^[^A-Za-z]+/, "") || "network";
  if (kind === "neuron") {
    return JSON.stringify({ $schema: "../network.schema.json", version: 0, description: "", run: ["node", "program.mjs"] }, null, 2) + "\n";
  }
  if (kind === "inputs") return JSON.stringify({ at: 0, source: "in", payload: { type: "json", data: {} } }) + "\n";
  return (
    JSON.stringify(
      {
        version: 0,
        name: id,
        description: "",
        neurons: [{ id: "in", description: "Where inputs enter.", source: true }],
        links: [],
      },
      null,
      2,
    ) + "\n"
  );
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "the body is not JSON");
  }
}
