// The studio's shell: one open file, four views, and the engine underneath.
//
// Design edits the file and asks the engine to check and describe it; Run
// executes it (through MCP, or on the command line when a person is at the
// desk); Trace lists the events of the run; Desk is the person's own page,
// embedded as the engine serves it. Nothing here decides what a network
// means: the engine does, every time.
import "./style.css";
import { api, networkOf, type CheckBody, type FileBody } from "./api.ts";
import { BoardView } from "./boardview.ts";
import { ChatView } from "./chatview.ts";
import { DesignView } from "./design.ts";
import { linksOf, neuronsOf } from "./ops.ts";
import { RunView } from "./runview.ts";
import { JobsView } from "./jobsview.ts";
import { listPlace } from "./listplace.ts";
import { Stage, describeEvent } from "./stage.ts";
import { TraceView } from "./traceview.ts";
import { RunFileEditor, type RunFileKind } from "./runfiles.ts";
import { Tree } from "./tree.ts";
import type { DescribeBody, NeuronDesc } from "./types.ts";

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

const filepath = $("#filepath");
const dirtyChip = $("#dirty");
const stateEl = $("#state");
const engineTag = $("#engine");
const saveBtn = $<HTMLButtonElement>("#save");
const checkBtn = $<HTMLButtonElement>("#check");
const formEl = $("#form");
const rootsEl = $("#roots");
const inspector = $("#inspector");
const deskDot = $("#deskdot");
const deskFrame = $<HTMLIFrameElement>("#desk-frame");
const deskState = $("#desk-state");
const deskOpen = $<HTMLAnchorElement>("#desk-open");
const deskPeople = $("#desk-people");
const deskBanner = $("#desk-banner");
const stageNote = $("#stage-note");

let described: { isError: boolean; body: DescribeBody } | null = null;
let mtime = 0;
let tab = "design";
let checkTimer = 0;
let running = false;

function status(text: string, error = false): void {
  stateEl.textContent = text;
  stateEl.classList.toggle("error", error);
}

/** Until something is opened or drawn, a narrow screen leaves the empty stage and its player out. */
function showSide(): void {
  document.body.classList.remove("blank");
}

const design = new DesignView(formEl, {
  changed: () => {
    markDirty();
    schedule(true);
    if (tab === "build") board.sync();
  },
  rendered: () => {
    if (tab === "build") showBuild();
  },
});

// -- Build: the board, and what sits beside it ---------------------------------

const boardLinks = {
  doc: () => design.network(),
  path: () => (design.kind === "network" ? design.path : null),
  selected: () => (design.network() ? design.chosen : null),
  select: (id: string) => design.focusNeuron(id),
};
const board = new BoardView($("#board"), $("#palette"), { ...boardLinks, apply: (doc, select) => design.apply(doc, select), status: (text) => status(text) });
const chat = new ChatView($("#dock-chat"), {
  ...boardLinks,
  flash: (id, how) => board.flash(id, how),
  desk: (url, people) => showDesk(url, people),
});
let dock = "chat";
let piecesFor = "";

function showBuild(): void {
  board.sync();
  chat.sync();
  showPiece();
  const path = boardLinks.path();
  if (path && path !== piecesFor) {
    piecesFor = path;
    api.pieces(path).then((r) => piecesFor === path && board.setPieces(r.pieces), (e: Error) => status(e.message, true));
  }
}

/** The chosen piece: its fields, as Design draws them, and its links without a drag. */
function showPiece(): void {
  const box = $("#dock-piece");
  box.replaceChildren();
  const doc = design.network();
  const id = design.chosen;
  const editor = doc && id ? design.chosenEditor() : null;
  if (!doc || !id || !editor) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Pick a piece on the board.";
    box.append(p);
    return;
  }
  const h = document.createElement("h3");
  h.textContent = "Clicks into";
  const list = document.createElement("div");
  list.className = "links";
  linksOf(doc).forEach((l, i) => {
    if (l.from !== id) return;
    const row = document.createElement("div");
    row.className = "link-row";
    const off = document.createElement("button");
    off.type = "button";
    off.className = "unset";
    off.textContent = "×";
    off.setAttribute("aria-label", `unlink ${l.to}`);
    off.onclick = () => board.unlink(i);
    row.append(`→ ${l.to} `, off);
    list.append(row);
  });
  const add = document.createElement("select");
  add.setAttribute("aria-label", `link ${id} to another piece`);
  add.append(new Option("link to…", ""));
  for (const n of neuronsOf(doc)) if (!n.source && n.id !== id && !linksOf(doc).some((l) => l.from === id && l.to === n.id)) add.append(new Option(String(n.id), String(n.id)));
  add.onchange = () => add.value && board.link(id, add.value);
  box.append(editor, h, list, add);
}

function showDock(name: string): void {
  dock = name;
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-dock]")) b.setAttribute("aria-pressed", String(b.dataset.dock === name));
  for (const d of ["chat", "piece", "check"]) $(`#dock-${d}`).hidden = d !== name;
}
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-dock]")) b.onclick = () => showDock(b.dataset.dock as string);

function showCheck(check: CheckBody): void {
  const found = [...(check.errors ?? []).map((d) => ["bad", d.message]), ...(check.warnings ?? []).map((d) => ["warn", d.message])];
  if (check.error) found.push(["bad", check.error]);
  const button = document.querySelector<HTMLButtonElement>('[data-dock="check"]')!;
  button.textContent = found.length ? `check (${found.length})` : "check ✓";
  $("#dock-check").replaceChildren(
    ...(found.length ? found : [["muted", "The engine accepts this network as it stands."]]).map(([cls, text]) => {
      const p = document.createElement("p");
      p.className = cls;
      p.textContent = text;
      return p;
    }),
  );
}

$("#new-network").onclick = () => {
  const form = $("#new-form");
  form.hidden = !form.hidden;
  if (!form.hidden) $("#new-path").focus();
};
$<HTMLFormElement>("#new-form").onsubmit = (e) => {
  e.preventDefault();
  const name = $<HTMLInputElement>("#new-path").value.trim().replace(/(\.network)?\.json$/, "");
  const path = `${$<HTMLSelectElement>("#new-root").value}:${name}.network.json`;
  if (!leave()) return;
  api.create(path, "network").then(
    async () => {
      $("#new-form").hidden = true;
      await open(path);
    },
    (err: Error) => status(err.message, true),
  );
};

/** Another file is about to take this one's place: unsaved work is asked about. */
function leave(): boolean {
  return !design.dirty || window.confirm(`${design.path} has unsaved changes. Leave them behind?`);
}

const stage = new Stage(
  {
    container: $("#stage"),
    scrub: $<HTMLInputElement>("#scrub"),
    play: $<HTMLButtonElement>("#play"),
    clock: $<HTMLOutputElement>("#clock"),
    speed: $<HTMLSelectElement>("#speed"),
    legend: $("#legend"),
    count: $("#count"),
  },
  (key) => renderInspector(key),
);

const trace = new TraceView(
  {
    filter: $<HTMLInputElement>("#trace-filter"),
    errors: $<HTMLInputElement>("#trace-errors"),
    body: $("#trace-body"),
    count: $("#trace-count"),
    detail: $("#trace-detail"),
    load: $<HTMLButtonElement>("#trace-load"),
    play: $<HTMLButtonElement>("#trace-play"),
  },
  {
    seek: (t) => {
      stage.player.seek(t);
      status(`playhead at ${t} ms`);
    },
    replay: (events) => {
      showSide();
      stage.replay(events);
      setTab("design");
    },
    status,
  },
);

const run = new RunView(
  {
    mcp: $<HTMLButtonElement>("#run-mcp"),
    cli: $<HTMLButtonElement>("#run-cli"),
    stop: $<HTMLButtonElement>("#stop"),
    timeout: $<HTMLInputElement>("#timeout"),
    atOnce: $<HTMLInputElement>("#at-once"),
    grants: $<HTMLInputElement>("#grants"),
    peers: $<HTMLInputElement>("#peers"),
    confine: $<HTMLInputElement>("#confine"),
    ping: $<HTMLInputElement>("#ping"),
    inputs: $<HTMLTextAreaElement>("#inputs"),
    loadInputs: $<HTMLButtonElement>("#load-inputs"),
    inputsNote: $("#inputs-note"),
    log: $<HTMLOListElement>("#runlog"),
    state: $("#run-state"),
    banner: deskBanner,
    deskOpen,
    deskDot,
  },
  {
    save: () => (design.dirty ? save() : Promise.resolve(true)),
    defaultSource: () => design.neuronIds()[0] ?? null,
    hasHuman,
    onDesk: (url, people) => showDesk(url, people),
    onLive: (events) => {
      if (!running) {
        running = true;
        stage.beginLive();
      }
      stage.live(events);
    },
    onDone: (events, note, trouble) => {
      running = false;
      deskState.textContent = "the run is over: the desk is closed";
      deskBanner.hidden = true;
      deskDot.hidden = true;
      if (events.length) {
        stage.finish(events);
        // The note counts the events already; the table counts them itself.
        trace.setEvents(events, note.replace(/^\d+ events(?:\s*·\s*)?/, ""));
      }
      // A run that was stopped leaves calls "waiting" that nobody will answer.
      if (trouble) stage.forget();
    },
  },
);

const jobs = new JobsView($("#view-jobs"), {
  show: (net) => {
    showSide(); // before the stage frames the network: it needs a size to do that
    stageNote.hidden = true;
    stage.show(net);
  },
  beginLive: () => {
    running = true;
    stage.beginLive();
  },
  live: (events) => stage.live(events),
  finish: (events, note, trouble) => {
    running = false;
    if (events.length) {
      stage.finish(events);
      trace.setEvents(events, note);
    }
    if (trouble) stage.forget();
  },
  desk: (url, people) => showDesk(url, people),
  openFile: (path) => void open(path),
  // The trace's events in the table, replayed on the stage (the replay hook shows Design; the table is what was asked for).
  openTrace: (path) => void trace.loadRef(path).then(() => setTab("trace")),
  status,
});

const tree = new Tree(rootsEl, $<HTMLInputElement>("#filter"), $("#tree-mode"), {
  open: (path) => void open(path),
});

// -- Opening and saving --------------------------------------------------------

async function open(path: string): Promise<void> {
  const keep = design.dirty && design.path === path ? design.text() : undefined;
  try {
    const file: FileBody = await api.file(path);
    if (keep !== undefined) file.text = keep;
    design.open(file, keep === undefined ? file.text : undefined);
    showSide();
    mtime = file.mtime;
    filepath.textContent = path;
    filepath.title = file.path;
    showUrl();
    void tree.reveal(path);
    run.setNetwork(path);
    // The right column draws a network; anything else says so rather than
    // leaving a black square with no explanation.
    const notes: Record<string, string> = {
      neuron: "A neuron file is drawn where a network names it — open a network that uses it.",
      inputs: "Inputs draw nothing on their own: they are the traffic a run carries.",
      doc: "A note has no shape to draw.",
      file: "This file is not a network: there is nothing to draw.",
    };
    if (design.kind === "network") stageNote.hidden = true;
    else {
      stage.clear();
      stageNote.hidden = false;
      const program = /\.(mjs|cjs|js|ts|sh|bash|zsh|py)$/i.test(path);
      stageNote.textContent = program ? "A program has no shape to draw; a run lights it up." : notes[design.kind] ?? notes.file;
    }
    markDirty();
    schedule(true);
    setTab(tab === "build" && design.kind === "network" ? "build" : "design");
  } catch (e) {
    status((e as Error).message, true);
  }
}

function markDirty(): void {
  const dirty = design.dirty;
  dirtyChip.hidden = !dirty;
  saveBtn.disabled = !design.path || !dirty;
  // The engine has a check for a network tree, not for a note or a program.
  checkBtn.disabled = !design.path || !["network", "neuron"].includes(design.kind);
  checkBtn.title = checkBtn.disabled ? "the engine checks network files and their neurons, not this" : "ask the engine to check the file (⌘↵)";
  if (design.path) filepath.textContent = `${design.path}${dirty ? " •" : ""}`;
}

async function save(): Promise<boolean> {
  if (!design.path) return false;
  const text = design.text();
  try {
    const written = await api.write(design.path, text, mtime);
    mtime = written.mtime;
    design.markSaved(text);
    markDirty();
    status(`saved ${design.path}`);
    schedule(false);
    return true;
  } catch (e) {
    const err = e as Error & { current?: { text: string; mtime: number } };
    if (err.current) {
      status(`${err.message} — the file on disk is shown below; save again to overwrite`, true);
    } else status(err.message, true);
    return false;
  }
}

function schedule(preview: boolean): void {
  window.clearTimeout(checkTimer);
  checkTimer = window.setTimeout(() => void refresh(preview), 350);
}

/** Ask the engine to judge the file, and draw it when it does. */
async function refresh(preview: boolean): Promise<void> {
  if (!design.path) return;
  const text = design.dirty ? design.text() : undefined;
  const path = design.path;
  try {
    if (design.kind === "network") {
      const [check, describe] = await Promise.all([api.check(path, text), api.describe(path, text)]);
      design.showDiagnostics(check);
      showCheck(check);
      described = describe;
      const net = networkOf(describe.body);
      if (net && preview) stage.show(net);
      const errors = check.errors?.length ?? 0;
      const warnings = check.warnings?.length ?? 0;
      status(errors ? `${errors} error${errors === 1 ? "" : "s"} — the engine refuses this file` : warnings ? `${warnings} warning${warnings === 1 ? "" : "s"}` : "checked: the engine accepts it", errors > 0);
      run.setNetwork(path);
    } else if (design.kind === "neuron") {
      const check = await api.check(path, text);
      design.showDiagnostics(check);
      described = null;
      const errors = check.errors?.length ?? 0;
      status(errors ? `${errors} error${errors === 1 ? "" : "s"} in this file's tree` : "checked: the engine accepts it", errors > 0);
    } else {
      // A note, a program or an inputs list: the engine has no check for it
      // (an inputs file is only ever judged by the run that carries it).
      described = null;
      design.showDiagnostics(null);
      status(design.dirty ? "edited (unsaved)" : "ready");
    }
  } catch (e) {
    design.showDiagnostics({ ok: false, error: (e as Error).message });
    status((e as Error).message, true);
  }
}

function hasHuman(): boolean {
  const net = described?.body.ok ? described.body.network : null;
  return !!net?.neurons.some((n: NeuronDesc) => n.kind === "human");
}

// -- The files a run carries ---------------------------------------------------

const RUN_FILE_INPUT: Record<RunFileKind, string> = { grants: "#grants", peers: "#peers", confine: "#confine" };
const runFileEditor = new RunFileEditor(
  {
    container: $("#run-file-editor"),
    title: $("#rfe-title"),
    blurb: $("#rfe-blurb"),
    path: $<HTMLInputElement>("#rfe-path"),
    load: $<HTMLButtonElement>("#rfe-load"),
    save: $<HTMLButtonElement>("#rfe-save"),
    starter: $<HTMLButtonElement>("#rfe-starter"),
    text: $<HTMLTextAreaElement>("#rfe-text"),
    problems: $("#rfe-problems"),
    close: $<HTMLButtonElement>("#rfe-close"),
  },
  status,
);
for (const button of document.querySelectorAll<HTMLButtonElement>(".edit-runfile")) {
  button.onclick = () => {
    const kind = button.dataset.kind as RunFileKind;
    const field = document.querySelector<HTMLInputElement>(RUN_FILE_INPUT[kind]);
    runFileEditor.open(kind, field?.value.trim() ?? "", (k, path) => {
      const target = document.querySelector<HTMLInputElement>(RUN_FILE_INPUT[k]);
      if (target) target.value = path;
    });
  };
}

// -- The inspector: the neuron a click picked --------------------------------

function renderInspector(key: string | null): void {
  inspector.replaceChildren();
  const placed = key ? stage.neuron(key) : undefined;
  if (!key || !placed) {
    inspector.hidden = true;
    return;
  }
  inspector.hidden = false;
  const neuron: NeuronDesc = placed.neuron;
  const h = document.createElement("h2");
  const dot = document.createElement("span");
  dot.className = "kind";
  dot.style.background = kindColor(neuron.kind);
  h.append(dot, key);
  const desc = document.createElement("p");
  desc.textContent = neuron.description;
  const facts = document.createElement("p");
  facts.className = "muted small";
  const options = neuron.options ? Object.entries(neuron.options).map(([k, v]) => `${k} ${v}`).join(", ") : "";
  facts.textContent = [neuron.kind, options, neuron.effect ? "effect: never cut; a crash is unknown" : "", placed.cycle ? "its file loops back on itself" : ""]
    .filter(Boolean)
    .join(" · ");
  inspector.append(h, desc);
  if (facts.textContent) inspector.append(facts);
  if (placed.level === 0) {
    const stats = stage.stats(key);
    if (stats) {
      const dl = document.createElement("dl");
      dl.className = "stats";
      for (const [k, v] of Object.entries(stats)) {
        const dt = document.createElement("dt");
        dt.textContent = k;
        const dd = document.createElement("dd");
        dd.textContent = String(v);
        dl.append(dt, dd);
      }
      inspector.append(dl);
    }
    const edit = document.createElement("button");
    edit.type = "button";
    edit.textContent = "edit this neuron";
    edit.onclick = () => {
      design.focusNeuron(key);
      setTab("design");
    };
    inspector.append(edit);
  } else {
    const sealed = document.createElement("p");
    sealed.className = "muted small";
    sealed.textContent = "Inside a composed neuron: sealed, so a run's events never name it.";
    inspector.append(sealed);
  }
}

function kindColor(kind: string): string {
  return { source: "#39ff00", run: "#ff9f43", serve: "#22d3ee", http: "#facc15", human: "#f472b6", composed: "#a78bfa" }[kind] ?? "#b4b4bc";
}

// -- The desk ----------------------------------------------------------------

function showDesk(url: string, people: { id?: string; name?: string; roles?: string[]; url?: string }[]): void {
  deskFrame.src = url;
  deskFrame.hidden = false;
  deskState.textContent = "a person is answering";
  deskOpen.href = url;
  deskOpen.hidden = false;
  deskDot.hidden = false;
  deskPeople.replaceChildren(
    ...(people ?? []).map((p) => {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = (p.url ?? url) as string;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = p.name ?? p.id ?? "a person";
      li.append(a, ` ${(p.roles ?? []).join(", ")}`);
      return li;
    }),
  );
  deskBanner.hidden = false;
  deskBanner.replaceChildren();
  const text = document.createElement("span");
  text.textContent = "The desk is open: this run is waiting on a person.";
  const go = document.createElement("button");
  go.type = "button";
  go.textContent = "open the desk here";
  go.onclick = () => setTab("desk");
  const out = document.createElement("a");
  out.href = url;
  out.target = "_blank";
  out.rel = "noopener";
  out.textContent = "open in a browser ↗";
  deskBanner.append(text, go, out);
}

// -- Tabs and keys -----------------------------------------------------------

/** The address names what is open, and the board when it is shown, so a reload comes back to both. */
function showUrl(): void {
  const view = tab === "build" ? "view=build" : "";
  const file = design.path ? `open=${encodeURIComponent(design.path)}` : "";
  history.replaceState(null, "", `?${[view, file].filter(Boolean).join("&")}`);
}

function setTab(name: string): void {
  tab = name;
  for (const button of document.querySelectorAll<HTMLButtonElement>("#tabs [data-tab]")) {
    button.setAttribute("aria-selected", String(button.dataset.tab === name));
  }
  for (const view of ["jobs", "build", "design", "run", "trace"]) $(`#view-${view}`).hidden = view !== name;
  $("#view-desk").hidden = name !== "desk";
  document.body.classList.toggle("at-desk", name === "desk");
  document.body.classList.toggle("at-build", name === "build");
  if (name === "build") showBuild();
  if (name === "jobs") history.replaceState(null, "", "?view=jobs");
  else showUrl();
  if (name === "desk" && !deskFrame.src) deskState.textContent = "no run has opened a desk yet: a network with a human neuron opens one when it runs on the command line";
}

for (const button of document.querySelectorAll<HTMLButtonElement>("#tabs [data-tab]")) {
  button.onclick = () => setTab(button.dataset.tab as string);
}

saveBtn.onclick = () => void save();
checkBtn.onclick = () => void refresh(true);
addEventListener("keydown", (e) => {
  const meta = e.metaKey || e.ctrlKey;
  const typing = (e.target as HTMLElement | null)?.closest?.("input, textarea, select");
  if (meta && !e.shiftKey && e.key.toLowerCase() === "z" && tab === "build" && !typing) {
    e.preventDefault();
    board.undo();
  } else if (meta && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void save();
  } else if (meta && e.key === "Enter") {
    e.preventDefault();
    void refresh(true);
  }
});

// -- Start -------------------------------------------------------------------

async function start(): Promise<void> {
  // Read first: the tree opens the file the address names, and that rewrites the address.
  const params = new URLSearchParams(location.search);
  if (params.get("view") === "build") tab = "build";
  try {
    const workspace = await api.workspace();
    const schema = await api.schema();
    design.setSchemas(schema.network, schema.neuron);
    board.setKinds(design.neuronKinds);
    $("#new-root").append(...workspace.roots.filter((r) => r.exists).map((r) => new Option(r.label, r.id)));
    engineTag.textContent = workspace.engine.commit ? `engine ${workspace.engine.commit.slice(0, 7)}` : "engine";
    engineTag.title = workspace.engine.text || workspace.engine.path;
    await tree.load(workspace);
    design.render();
    await jobs.load();
    // `?view=jobs` (what `npm run studio` opens), or a workspace with jobs and nothing asked for: the dashboard.
    const wantBuild = params.get("view") === "build";
    const wantJobs = params.get("view") === "jobs" || (!wantBuild && !params.get("open") && jobs.count > 0);
    setTab(wantJobs ? "jobs" : wantBuild ? "build" : "design");
    const asked = params.get("open");
    if (asked && !wantJobs) void open(asked);
    if (wantJobs) status(`ready — ${jobs.count} jobs`);
    else {
      status("ready — pick a network ");
      stateEl.append(...listPlace());
    }
  } catch (e) {
    status(`the bridge is not answering: ${(e as Error).message}`, true);
  }
}

void start();

// Dev only: handles for a browser check.
if (import.meta.env.DEV) Object.assign(window, { __studio: { design, stage, trace, run, tree, api, jobs, board, chat } });
