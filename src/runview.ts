// The run console: the engine's two routes, as they happen.
//
//   Run on the engine         start_run over MCP: no person, no grants, a job
//                             the engine streams as `run://{id}`
//   Run on the command line   `neuron-engine run --stream …`: the route that
//                             opens the desk for `human` neurons, and carries
//                             grants, peers, confinement and a program cap
//
// Both end with the kept trace, which the page draws and the trace table lists.
import { api, type RunStart } from "./api.ts";
import { describeEvent } from "./stage.ts";
import type { TraceEvent } from "./types.ts";

export interface RunEls {
  mcp: HTMLButtonElement;
  cli: HTMLButtonElement;
  stop: HTMLButtonElement;
  timeout: HTMLInputElement;
  atOnce: HTMLInputElement;
  grants: HTMLInputElement;
  peers: HTMLInputElement;
  confine: HTMLInputElement;
  ping: HTMLInputElement;
  inputs: HTMLTextAreaElement;
  loadInputs: HTMLButtonElement;
  inputsNote: HTMLElement;
  log: HTMLOListElement;
  state: HTMLElement;
  banner: HTMLElement;
  deskOpen: HTMLAnchorElement;
  deskDot: HTMLElement;
}

export interface RunHooks {
  /** Write the file first when it is dirty; false means it was not written. */
  save(): Promise<boolean>;
  /** A source neuron's id, for the starter input line. */
  defaultSource(): string | null;
  /** Whether the open network has a human neuron (whose desk MCP refuses). */
  hasHuman(): boolean;
  onDesk(url: string, people: { id?: string; name?: string; roles?: string[]; url?: string }[]): void;
  onLive(events: TraceEvent[]): void;
  onDone(events: TraceEvent[], note: string, trouble: boolean): void;
}

const LOG_MAX = 400;

export class RunView {
  private source: EventSource | null = null;
  private cliRun: string | null = null;
  private network: { path: string; dir: string } | null = null;
  private events: TraceEvent[] = [];
  /** How many events the log already shows (a state report repeats the list). */
  private logged = 0;

  constructor(
    private els: RunEls,
    private hooks: RunHooks,
  ) {
    els.mcp.onclick = () => void this.start("mcp");
    els.cli.onclick = () => void this.start("cli");
    els.stop.onclick = () => void this.stop();
    els.loadInputs.onclick = () => void this.loadSiblingInputs();
  }

  /** The file being designed: what a run would execute, and where its inputs sit. */
  setNetwork(path: string | null): void {
    const changed = path !== this.network?.path;
    this.network = path && /\.network\.json$/.test(path) ? { path, dir: path.split("/").slice(0, -1).join("/") } : null;
    if (changed) {
      this.els.inputs.value = "";
      this.els.inputsNote.textContent = "";
      if (this.network) {
        void this.loadSiblingInputs().then(() => {
          if (!this.els.inputs.value.trim()) {
            const source = this.hooks.defaultSource() ?? "in";
            this.els.inputs.value = JSON.stringify({ at: 0, source, payload: { type: "json", data: {} } });
            this.els.inputsNote.textContent = `a first line, from ${source}`;
          }
        });
      }
    }
    this.els.mcp.disabled = !this.network;
    this.els.cli.disabled = !this.network;
    if (!this.network) {
      this.state("open a network file to run it");
      return;
    }
    const human = this.hooks.hasHuman();
    this.els.mcp.title = human ? "the engine's MCP route refuses a network with a human neuron: use the command line" : "";
    this.els.mcp.disabled = human;
    this.state(human ? "this network needs a person: run it on the command line" : "ready");
  }

  /**
   * Fill the inputs from the list beside the network: `<name>.inputs.jsonl`
   * (agent-neuron's examples) or `inputs.jsonl` (a job folder's own name).
   */
  async loadSiblingInputs(): Promise<void> {
    if (!this.network) return;
    const dir = this.network.path.split("/").slice(0, -1).join("/");
    const base = (this.network.path.split("/").pop() ?? "").replace(/\.network\.json$/, "");
    for (const candidate of [`${dir}/${base}.inputs.jsonl`, `${dir}/inputs.jsonl`]) {
      try {
        const file = await api.file(candidate);
        this.els.inputs.value = file.text;
        this.els.inputsNote.textContent = `from ${file.rel} — ${file.text.split("\n").filter((l) => l.trim()).length} line(s)`;
        return;
      } catch {
        /* try the next name */
      }
    }
    this.els.inputsNote.textContent = "no inputs file beside this network";
  }

  async start(mode: "mcp" | "cli"): Promise<void> {
    if (!this.network) return;
    if (mode === "mcp" && this.hooks.hasHuman()) {
      this.state("this network has a human neuron: the desk is the person's page, not an MCP result. Run it on the command line.", true);
      return;
    }
    if (!(await this.hooks.save())) {
      this.state("the file is not saved yet: a run executes the file on disk", true);
      return;
    }
    this.closeStream();
    this.els.log.replaceChildren();
    this.events = [];
    this.logged = 0;
    const timeout = Number(this.els.timeout.value) || 60000;
    if (mode === "mcp") {
      this.state("starting…");
      const start = await api
        .run(this.network.path, this.els.inputs.value, timeout)
        .catch((e): { isError: boolean; body: { job_id?: string; error?: string } } => ({ isError: true, body: { error: (e as Error).message } }));
      if (start.isError || !start.body.job_id) {
        this.state(start.body.error ?? "the engine refused the run", true);
        return;
      }
      this.state(`job ${start.body.job_id}: running`);
      this.follow(`/api/jobs/${start.body.job_id}/stream`, "mcp");
      return;
    }
    this.state("starting on the command line…");
    const body: Record<string, unknown> = { path: this.network.path, inputs: this.els.inputs.value, timeout_ms: timeout };
    for (const [key, el] of [
      ["at_once", this.els.atOnce],
      ["grants", this.els.grants],
      ["peers", this.els.peers],
      ["confine", this.els.confine],
      ["ping", this.els.ping],
    ] as const) {
      const value = el.value.trim();
      if (value) body[key] = key === "at_once" || key === "ping" ? Number(value) : value;
    }
    const start = (await api.cliRun(body).catch((e) => ({ error: (e as Error).message }) as unknown as RunStart & { error: string })) as RunStart & { error?: string };
    if (!start.run_id) {
      this.state(start.error ?? "the engine refused the run", true);
      return;
    }
    this.cliRun = start.run_id;
    this.els.stop.disabled = false;
    this.state(`run ${start.run_id}: running (trace ${start.trace_path ?? ""})`);
    this.follow(`/api/cli-runs/${start.run_id}/stream`, "cli");
  }

  async stop(): Promise<void> {
    if (!this.cliRun) {
      this.state("the engine's MCP route has no stop: a run ends at its timeout", true);
      return;
    }
    await api.kill(this.cliRun).catch(() => undefined);
    this.state("stopping…");
  }

  private follow(url: string, mode: "mcp" | "cli"): void {
    const src = new EventSource(url);
    this.source = src;
    src.addEventListener("state", (m) => {
      const state = JSON.parse((m as MessageEvent).data) as { events_so_far?: TraceEvent[]; status?: string };
      const sofar = state.events_so_far ?? [];
      // The engine reports a running job's list whole, at most once a second:
      // log the ones that are new since the last report.
      for (const ev of sofar.slice(this.logged)) this.line(`${ev.t} ms  ${describeEvent(ev)}`);
      this.logged = sofar.length;
      this.events = sofar;
      this.hooks.onLive(sofar);
      this.state(`running: ${sofar.length} events`);
    });
    src.addEventListener("log", (m) => this.line(JSON.parse((m as MessageEvent).data).line as string));
    src.addEventListener("events", (m) => {
      const { events } = JSON.parse((m as MessageEvent).data) as { events: TraceEvent[] };
      this.events = this.events.concat(events);
      for (const ev of events) this.line(`${ev.t} ms  ${describeEvent(ev)}`);
      this.logged = this.events.length;
      this.hooks.onLive(this.events);
      this.state(`running: ${this.events.length} events`);
    });
    src.addEventListener("desk", (m) => {
      const { url: desk, people } = JSON.parse((m as MessageEvent).data) as { url: string; people: unknown[] };
      this.hooks.onDesk(desk, (people ?? []) as never);
      this.line(`the desk is open: ${desk.replace(/token=[0-9a-f]{16,}/, "token=…")}`);
      this.state("a person is answering at the desk");
    });
    src.addEventListener("done", (m) => {
      const done = JSON.parse((m as MessageEvent).data) as {
        status?: string;
        code?: number | null;
        reason?: string;
        error?: string;
        trace_events?: TraceEvent[];
        trace_path?: string;
      };
      const all = done.trace_events ?? this.events;
      // A run may end between two state reports: the trace carries the events
      // the log has not seen.
      for (const ev of all.slice(this.logged)) this.line(`${ev.t} ms  ${describeEvent(ev)}`);
      this.logged = all.length;
      this.events = all;
      this.els.stop.disabled = true;
      this.cliRun = null;
      const trouble = done.status && done.status !== "done" ? done.status : done.code ? `exit ${done.code}` : "";
      const note = `${all.length} events${trouble ? ` · ${trouble}` : ""}${done.trace_path ? ` · trace ${done.trace_path}` : ""}`;
      this.line(`finished: ${note}${done.reason ?? done.error ? ` — ${done.reason ?? done.error}` : ""}`);
      this.state(`done: ${note}`, !!trouble);
      this.hooks.onDone(all, note, !!trouble);
      src.close();
      this.source = null;
    });
    src.addEventListener("error", (m) => {
      const data = (m as MessageEvent).data;
      if (!data) return;
      const { message } = JSON.parse(data) as { message: string };
      this.state(message, true);
      src.close();
      this.source = null;
    });
    src.onerror = () => {
      // A closed stream after a finished run is normal; a broken one says so.
      if (src.readyState === EventSource.CLOSED) this.state("the stream closed", true);
    };
  }

  private closeStream(): void {
    this.source?.close();
    this.source = null;
    this.els.stop.disabled = true;
    this.cliRun = null;
  }

  private line(text: string): void {
    if (!text) return;
    const li = document.createElement("li");
    // A desk token is the person's key to their page: the log says a desk is
    // open and stops there. The page itself carries the URL it needs.
    li.textContent = text.replace(/token=[0-9a-f]{16,}/g, "token=…");
    this.els.log.append(li);
    while (this.els.log.childElementCount > LOG_MAX) this.els.log.firstElementChild!.remove();
    this.els.log.scrollTop = this.els.log.scrollHeight;
  }

  private state(text: string, error = false): void {
    this.els.state.textContent = text;
    this.els.state.classList.toggle("error", error);
  }
}
