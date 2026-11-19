// The Jobs view: a dashboard of every job in the roots that hold a `studio.json` (agent-neuron-kftcda is one).
// Each job is a card: what it does (its README's title and first paragraph), what it touches (the engine's
// `describe`: the neurons that declare an effect, a person at the desk), its inputs, a Run button, the run as it
// happens, and its last runs from the repo's runs folder. A run goes through the repo's own runner (bridge/jobs.ts),
// never the engine directly, and the network on the right lights up as it runs.
import { api, type JobInfo, type JobRoot, type JobRunSummary } from "./api.ts";
import { follow } from "./follow.ts";
import { JobForm, type Picks } from "./jobform.ts";
import { describeEvent } from "./stage.ts";
import type { NetworkDesc, TraceEvent } from "./types.ts";

export interface JobsHooks {
  /** Draw a job's network on the stage. */
  show(net: NetworkDesc): void;
  beginLive(): void;
  live(events: TraceEvent[]): void;
  finish(events: TraceEvent[], note: string, trouble: boolean): void;
  desk(url: string, people: { id?: string; name?: string; roles?: string[]; url?: string }[]): void;
  /** Open a file in the Design view. */
  openFile(ref: string): void;
  /** Load a trace file into the Trace view. */
  openTrace(ref: string): void;
  status(text: string, error?: boolean): void;
}

interface Live {
  runId: string;
  events: number;
  lines: string[];
  state: string;
  trouble: boolean;
  desk: string | null;
  close: () => void;
}

const LINES = 8;
/** The inputs list's value for "fill in the form". */
const FORM = "@form";
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const keyOf = (job: { root: string; name: string }) => `${job.root}/${job.name}`;
/** A desk token is the person's key: the page says a desk is open and stops there. */
const scrub = (line: string) => line.replace(/token=[0-9a-f]{16,}/g, "token=…");
/** The README's light markdown, as plain text for a card. */
const plain = (md: string) => md.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");

export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

export class JobsView {
  private roots: JobRoot[] = [];
  private described = new Map<string, NetworkDesc | null>();
  private live = new Map<string, Live>();
  private cards = new Map<string, HTMLElement>();
  private selected: string | null = null;
  /** The job whose run the stage is drawing. */
  private drawing: string | null = null;

  constructor(
    private host: HTMLElement,
    private hooks: JobsHooks,
  ) {}

  get count(): number {
    return this.roots.reduce((n, r) => n + r.jobs.length, 0);
  }

  async load(): Promise<void> {
    try {
      this.roots = (await api.jobList()).roots;
    } catch (e) {
      this.hooks.status(`the jobs list: ${(e as Error).message}`, true);
      return;
    }
    this.render();
    // A reloaded page follows the runs the studio is still running.
    for (const root of this.roots) {
      for (const run of root.live) {
        const key = `${root.root}/${run.job}`;
        if (!this.live.has(key)) this.attach(key, run.run_id, `running since ${ago(run.started)}`);
      }
    }
    await Promise.all(this.roots.flatMap((r) => r.jobs).map((j) => this.describe(j)));
  }

  private job(key: string): { root: JobRoot; job: JobInfo } | null {
    for (const root of this.roots) for (const job of root.jobs) if (keyOf(job) === key) return { root, job };
    return null;
  }

  private async describe(job: JobInfo): Promise<void> {
    const key = keyOf(job);
    try {
      const d = await api.describe(job.network);
      this.described.set(key, d.body.ok ? d.body.network : null);
    } catch {
      this.described.set(key, null);
    }
    this.renderBadges(key);
    if (this.selected === null && key === keyOf(this.roots[0]?.jobs[0] ?? { root: "", name: "" })) this.select(key);
  }

  select(key: string): void {
    this.selected = key;
    for (const [k, card] of this.cards) card.classList.toggle("selected", k === key);
    const net = this.described.get(key);
    // While a run is being drawn, the stage stays on it.
    if (net && !(this.drawing && this.live.has(this.drawing))) this.hooks.show(net);
  }

  // -- Rendering ---------------------------------------------------------------

  render(): void {
    this.host.replaceChildren();
    this.cards.clear();
    const head = el("div", "jobs-head");
    const h = el("h2", undefined, "Jobs");
    const refresh = el("button", "mini", "refresh");
    refresh.type = "button";
    refresh.title = "read the jobs and their runs again";
    refresh.onclick = () => void this.load();
    head.append(h, refresh);
    this.host.append(head);
    if (!this.roots.length) {
      const p = el("p", "muted", "No root here holds a studio.json, so there are no jobs to show. agent-neuron-kftcda has one: open the studio with its `npm run studio`.");
      this.host.append(p);
      return;
    }
    for (const root of this.roots) {
      if (this.roots.length > 1) this.host.append(el("h3", "jobs-root", root.label));
      const grid = el("div", "jobs-grid");
      for (const job of root.jobs) grid.append(this.card(root, job));
      this.host.append(grid);
    }
  }

  private card(root: JobRoot, job: JobInfo): HTMLElement {
    const key = keyOf(job);
    const card = el("article", "job");
    card.dataset.job = key;
    card.tabIndex = -1;
    card.onclick = (e) => {
      if ((e.target as HTMLElement).closest("button, select, a, input")) return;
      this.select(key);
    };
    this.cards.set(key, card);

    const top = el("header", "job-top");
    const name = el("h3", "job-name", job.name);
    top.append(name, el("span", "job-badges"));
    card.append(top);
    if (job.title && job.title !== job.name) card.append(el("p", "job-title", job.title));
    // The README's first paragraph; with no README, the network's own description (filled once it is described).
    card.append(el("p", "job-summary", plain(job.summary)));

    const controls = el("div", "job-controls");
    const inputs = el("select", "job-inputs");
    inputs.setAttribute("aria-label", `${job.name}: inputs`);
    // A job with a form asks for its inputs field by field; its inputs files stay one pick away.
    if (job.form) inputs.append(Object.assign(el("option", undefined, "fill in the form"), { value: FORM }));
    for (const ref of job.inputs) {
      const o = el("option", undefined, job.form ? `file: ${ref.split("/").pop()}` : ref.split("/").pop());
      o.value = ref;
      inputs.append(o);
    }
    if (!job.inputs.length && !job.form) inputs.append(el("option", undefined, "no inputs file"));
    const edit = el("button", "mini", "edit");
    edit.type = "button";
    edit.title = "open this inputs file in Design";
    const syncEdit = () => (edit.hidden = inputs.value === FORM || !job.inputs.length);
    syncEdit();
    edit.onclick = () => this.hooks.openFile(inputs.value);
    controls.append(inputs, edit);
    let mode: HTMLSelectElement | null = null;
    if (root.modes.length) {
      mode = el("select", "job-mode");
      mode.setAttribute("aria-label", `${job.name}: model mode`);
      const d = el("option", undefined, "default mode");
      d.value = "";
      mode.append(d, ...root.modes.map((m) => Object.assign(el("option", undefined, m), { value: m })));
      controls.append(mode);
    }
    const run = el("button", "primary job-run", job.form ? "Run…" : "Run");
    run.type = "button";
    run.disabled = !job.inputs.length && !job.form;
    const stop = el("button", "danger job-stop", "Stop");
    stop.type = "button";
    stop.hidden = true;
    controls.append(run, stop);
    card.append(controls);

    // The form, drawn the first time it is asked for.
    const formBox = el("div", "job-form");
    formBox.hidden = true;
    let form: JobForm | null = null;
    const formActions = el("div", "run-row form-actions");
    const formRun = el("button", "primary", "Run");
    formRun.type = "button";
    const formClose = el("button", undefined, "Close");
    formClose.type = "button";
    formClose.onclick = () => (formBox.hidden = true);
    formActions.append(formRun, formClose);
    const formFields = el("div", "form-fields");
    formBox.append(formFields, formActions);
    const openForm = async () => {
      this.select(key);
      formBox.hidden = false;
      if (form) return;
      formFields.replaceChildren(el("p", "muted small", "asking the repo for the form…"));
      try {
        const answer = await api.jobForm({ root: job.root, job: job.name });
        if (!answer.form) throw new Error("this job has no form");
        form = new JobForm(formFields, answer.form, job, (f) => (formRun.disabled = this.live.has(key) || f.result().errors.length > 0), answer.models ?? null);
      } catch (e) {
        formFields.replaceChildren(el("p", "error", (e as Error).message));
      }
    };
    inputs.onchange = () => {
      syncEdit();
      if (inputs.value === FORM) void openForm();
      else formBox.hidden = true;
    };

    // A job that writes says so before it runs: its README's Effects paragraph, and a second click.
    const confirm = el("div", "job-confirm");
    confirm.hidden = true;
    const go = (what: { inputs?: string; text?: string; picks?: Picks }) => {
      // The engine's word (neurons that declare an effect) or the README's: either one asks first.
      const writes = (this.described.get(key)?.neurons ?? []).filter((n) => n.effect).map((n) => n.id);
      const says = job.effects && !/^\*\*No effects?/i.test(job.effects) ? job.effects : null;
      if (!(writes.length || says)) return void this.start(key, what, mode?.value ?? "");
      confirm.replaceChildren();
      const p = el("p", undefined);
      p.append(el("strong", undefined, "This job has effects. "), says ? plain(says) : `The engine says ${writes.join(", ")} ${writes.length === 1 ? "has an effect" : "have effects"}: read its README before you run it.`);
      const yes = el("button", "primary", "Run it");
      yes.type = "button";
      const no = el("button", undefined, "Cancel");
      no.type = "button";
      no.onclick = () => (confirm.hidden = true);
      yes.onclick = () => {
        confirm.hidden = true;
        void this.start(key, what, mode?.value ?? "");
      };
      const row = el("div", "run-row");
      row.append(yes, no);
      confirm.append(p, row);
      confirm.hidden = false;
      yes.focus();
    };
    formRun.onclick = () => {
      if (!form) return;
      const { lines, errors } = form.result();
      if (errors.length) return;
      form.remember();
      formBox.hidden = true;
      go({ text: lines.map((l) => JSON.stringify(l)).join("\n"), picks: Object.keys(form.chosen).length ? form.chosen : undefined });
    };
    run.onclick = () => {
      if (inputs.value === FORM) return void openForm();
      go({ inputs: inputs.value });
    };
    stop.onclick = () => {
      const l = this.live.get(key);
      if (l) void api.kill(l.runId).then(() => this.setLive(key, { state: "stopping…" }));
    };
    card.append(formBox, confirm);

    const liveBox = el("div", "job-live");
    liveBox.hidden = true;
    liveBox.append(el("p", "job-state"), el("ol", "job-log"));
    card.append(liveBox);

    const runs = el("div", "job-runs");
    runs.append(el("h4", undefined, job.runs.length ? "Last runs" : "No runs yet"));
    const list = el("ol");
    for (const r of job.runs) list.append(this.runRow(r, key));
    runs.append(list);
    card.append(runs);

    const links = el("div", "job-links");
    const net = el("button", "mini", "open the network");
    net.type = "button";
    net.onclick = () => this.hooks.openFile(job.network);
    links.append(net);
    if (job.readme) {
      const readme = el("button", "mini", "README");
      readme.type = "button";
      readme.onclick = () => this.hooks.openFile(job.readme!);
      links.append(readme);
    }
    card.append(links);
    queueMicrotask(() => this.renderBadges(key));
    const l = this.live.get(key);
    if (l) queueMicrotask(() => this.setLive(key, {}));
    return card;
  }

  private runRow(r: JobRunSummary, key: string): HTMLElement {
    const li = el("li", `job-run ${r.ok === false || r.failures ? "trouble" : r.ok ? "ok" : ""}`);
    const when = el("span", "when", ago(r.at));
    when.title = new Date(r.at).toLocaleString();
    const said = el("span", "said", r.said || "(no answer)");
    said.title = r.said;
    const meta = el("span", "meta", [r.usd === null ? "" : r.calls ? `${r.calls} model call${r.calls === 1 ? "" : "s"}` : "no model call", r.usd ? `$${r.usd.toFixed(2)}` : "", r.ok === false ? "not ok" : r.failures ? `${r.failures} failed` : ""].filter(Boolean).join(" · "));
    const actions = el("span", "acts");
    if (r.trace) {
      const t = el("button", "mini", "trace");
      t.type = "button";
      t.onclick = () => {
        this.select(key); // the trace is drawn on its own job's network
        this.hooks.openTrace(r.trace!);
      };
      actions.append(t);
    }
    const res = el("button", "mini", "result");
    res.type = "button";
    res.onclick = () => this.hooks.openFile(r.result);
    actions.append(res);
    li.append(when, said, meta, actions);
    return li;
  }

  private renderBadges(key: string): void {
    const card = this.cards.get(key);
    const box = card?.querySelector(".job-badges");
    if (!box) return;
    box.replaceChildren();
    const net = this.described.get(key);
    if (net === undefined) return;
    if (net === null) {
      box.append(el("span", "badge bad", "the engine refuses it"));
      return;
    }
    const summary = card!.querySelector<HTMLElement>(".job-summary");
    if (summary && !summary.textContent) summary.textContent = net.description;
    box.append(el("span", "badge", `${net.neurons.length} neurons`));
    const writes = net.neurons.filter((n) => n.effect).map((n) => n.id);
    if (writes.length) {
      const b = el("span", "badge warn", "writes");
      b.title = `effect neurons: ${writes.join(", ")}`;
      box.append(b);
    }
    if (net.neurons.some((n) => n.kind === "human")) box.append(el("span", "badge person", "asks you"));
  }

  // -- Running -----------------------------------------------------------------

  private async start(key: string, what: { inputs?: string; text?: string; picks?: Picks }, mode: string): Promise<void> {
    const found = this.job(key);
    if (!found || this.live.has(key)) return;
    this.select(key);
    this.setLive(key, { state: "starting…", lines: [] });
    try {
      const started = await api.jobRun({ root: found.root.root, job: found.job.name, ...what, mode: mode || undefined });
      if (!started.run_id) throw new Error("the runner did not start");
      this.live.delete(key);
      this.attach(key, started.run_id, `running: ${started.command ?? found.job.name}`);
      this.hooks.status(`${found.job.name}: running (${started.trace_path ?? ""})`);
    } catch (e) {
      this.live.delete(key);
      this.setLive(key, { state: (e as Error).message, trouble: true }, true);
    }
  }

  private attach(key: string, runId: string, state: string): void {
    this.drawing = key;
    const net = this.described.get(key);
    if (net) this.hooks.show(net);
    this.hooks.beginLive();
    const live: Live = { runId, events: 0, lines: [], state, trouble: false, desk: null, close: () => {} };
    this.live.set(key, live);
    this.setLive(key, {});
    live.close = follow(`/api/cli-runs/${runId}/stream`, {
      log: (line) => this.setLive(key, { lines: [...live.lines, scrub(line)].slice(-LINES) }),
      events: (fresh, all) => {
        if (this.drawing === key) this.hooks.live(all);
        const last = fresh[fresh.length - 1];
        this.setLive(key, { events: all.length, state: `running: ${all.length} events${last ? ` · ${describeEvent(last)}` : ""}` });
      },
      desk: (url, people) => {
        this.hooks.desk(url, people);
        this.setLive(key, { desk: url, state: "waiting on you at the desk" });
      },
      done: (all, done) => {
        const trouble = done.code ? `exit ${done.code}` : "";
        const note = `${all.length} events${trouble ? ` · ${trouble}` : ""}`;
        if (this.drawing === key) this.hooks.finish(all, note, !!trouble);
        this.live.delete(key);
        this.hooks.status(`${key.split("/").pop()}: done, ${note}`, !!trouble);
        // The run's record is in the runs folder now: read the list again.
        void this.load().then(() => this.flash(key, trouble ? `finished with ${trouble}` : "finished", !!trouble));
      },
      error: (message) => {
        this.live.delete(key);
        this.setLive(key, { state: message, trouble: true }, true);
      },
    });
  }

  private flash(key: string, text: string, trouble: boolean): void {
    const box = this.cards.get(key)?.querySelector<HTMLElement>(".job-live");
    if (!box) return;
    box.hidden = false;
    const p = box.querySelector(".job-state")!;
    p.textContent = text;
    p.classList.toggle("error", trouble);
    box.querySelector(".job-log")!.replaceChildren();
  }

  private setLive(key: string, patch: Partial<Live>, ended = false): void {
    const live = this.live.get(key);
    if (live) Object.assign(live, patch);
    const now = live ?? ({ lines: [], state: "", trouble: false, desk: null, ...patch } as Live);
    const card = this.cards.get(key);
    if (!card) return;
    const box = card.querySelector<HTMLElement>(".job-live")!;
    box.hidden = false;
    const state = box.querySelector(".job-state")!;
    state.textContent = now.state;
    state.classList.toggle("error", !!now.trouble);
    if (now.desk) {
      const a = el("a", "desk-link", "open the desk ↗");
      a.href = now.desk;
      a.target = "_blank";
      a.rel = "noopener";
      state.append(" ", a);
    }
    box.querySelector(".job-log")!.replaceChildren(...now.lines.map((l) => el("li", undefined, l)));
    const running = !!live && !ended;
    card.querySelector<HTMLButtonElement>(".job-run")!.disabled = running;
    card.querySelector<HTMLButtonElement>(".job-stop")!.hidden = !running;
    card.classList.toggle("running", running);
  }
}
