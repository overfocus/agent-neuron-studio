// The files a run carries beside its network: who may answer what (grants),
// which machines run which neuron (peers), and what a program may touch
// (confine). Each is closed and small; the engine parses them when the run
// starts and refuses the run with its own message, so what is here is an
// early read, not the verdict.
import { api } from "./api.ts";

export type RunFileKind = "grants" | "peers" | "confine";

export interface RunFileSpec {
  kind: RunFileKind;
  title: string;
  blurb: string;
  starter(): string;
  /** Everything the studio can tell before the run: the engine still judges. */
  problems(text: string): string[];
}

const has = (obj: Record<string, unknown>, key: string) => obj[key] !== undefined;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

export const GRANTS_STARTER = {
  version: 0,
  people: [
    { id: "reviewer-a", name: "Reviewer A", roles: ["reviewer"], answers: ["signoff"] },
  ],
};

export const PEERS_STARTER = {
  version: 0,
  peers: [{ name: "worker-1", address: "127.0.0.1:7700", token: "0123456789abcdef0123456789abcdef" }],
  placement: { review: "worker-1" },
};

export const CONFINE_STARTER = {
  version: 0,
  tools: ["/bin", "/usr/bin"],
};

const ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const GRANT_ID = /^[a-z][a-z0-9_-]{0,31}$/;
const HOSTPORT = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?:([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5])$/i;
const HEX = /^[0-9a-fA-F]{16,128}$/;

function common(parsed: unknown, known: string[], out: string[]): Record<string, unknown> | null {
  if (!isObject(parsed)) {
    out.push("the file is not a JSON object");
    return null;
  }
  for (const key of Object.keys(parsed)) if (!known.includes(key)) out.push(`unknown field '${key}' (the file is closed)`);
  if (parsed.version !== 0) out.push('the file needs "version": 0');
  return parsed;
}

/** The grants file: `{version, people: [{id, name?, roles?, answers}]}` (decision 0010). */
export function grantProblems(text: string): string[] {
  const out: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return [`not JSON (${(e as Error).message})`];
  }
  const doc = common(parsed, ["$schema", "version", "people"], out);
  if (!doc) return out;
  if (!Array.isArray(doc.people) || !doc.people.length) {
    out.push("`people` is an array of at least one person");
    return out;
  }
  const seen = new Set<string>();
  doc.people.forEach((person, i) => {
    const at = `people[${i}]`;
    if (!isObject(person)) return out.push(`${at} is not an object`);
    for (const key of Object.keys(person)) if (!["id", "name", "roles", "answers"].includes(key)) out.push(`${at}: unknown field '${key}'`);
    const id = person.id;
    if (typeof id !== "string") return out.push(`${at} has no id`);
    if (!GRANT_ID.test(id)) out.push(`${at}: '${id}' is not lowercase letters, digits, - or _ (at most 32)`);
    if (id === "owner") out.push(`${at}: 'owner' is the run's own token, not a person`);
    if (seen.has(id)) out.push(`${at}: the id '${id}' is there twice`);
    seen.add(id);
    if (has(person, "name") && (typeof person.name !== "string" || !person.name.trim() || person.name.length > 64)) {
      out.push(`${at}: the name is 1 to 64 characters`);
    }
    for (const key of ["roles", "answers"]) {
      if (has(person, key) && !isStringList(person[key])) out.push(`${at}: ${key} is an array of strings`);
    }
    if (!isStringList(person.answers) || !person.answers.length) out.push(`${at}: the person answers no neuron (answers names the human neurons they may answer)`);
  });
  return out;
}

/** The peers file: `{version, self?, peers: [{name, address, token}], placement}` (decision 0013). */
export function peerProblems(text: string): string[] {
  const out: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return [`not JSON (${(e as Error).message})`];
  }
  const doc = common(parsed, ["version", "self", "peers", "placement"], out);
  if (!doc) return out;
  if (has(doc, "self") && (typeof doc.self !== "string" || !ID.test(doc.self))) out.push("`self` is a name: a letter, then letters, digits, - or _");
  if (!Array.isArray(doc.peers) || !doc.peers.length) {
    out.push("`peers` is an array of at least one peer");
    return out;
  }
  const names = new Set<string>();
  doc.peers.forEach((peer, i) => {
    const at = `peers[${i}]`;
    if (!isObject(peer)) return out.push(`${at} is not an object`);
    for (const key of Object.keys(peer)) if (!["name", "address", "token"].includes(key)) out.push(`${at}: unknown field '${key}'`);
    if (typeof peer.name !== "string" || !ID.test(peer.name)) out.push(`${at}: \`name\` is a name (a letter, then letters, digits, - or _)`);
    else if (names.has(peer.name)) out.push(`${at}: the name '${peer.name}' appears twice`);
    else names.add(peer.name);
    if (typeof peer.address !== "string" || !HOSTPORT.test(peer.address)) out.push(`${at}: \`address\` is host:port`);
    if (typeof peer.token !== "string" || !HEX.test(peer.token)) out.push(`${at}: \`token\` is 16 to 128 hex characters, shared with the worker`);
  });
  if (!isObject(doc.placement)) out.push("`placement` maps each placed neuron's id to a peer's name");
  else {
    for (const [neuron, who] of Object.entries(doc.placement)) {
      if (typeof who !== "string") out.push(`placement['${neuron}'] is not a peer name`);
      else if (!names.has(who)) out.push(`placement['${neuron}'] names '${who}', which is not a peer`);
    }
  }
  return out;
}

/** The confine file: `{version, tools: [absolute paths]}` (decision 0018). */
export function confineProblems(text: string): string[] {
  const out: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return [`not JSON (${(e as Error).message})`];
  }
  const doc = common(parsed, ["version", "tools"], out);
  if (!doc) return out;
  if (!isStringList(doc.tools)) out.push("`tools` is an array of absolute paths (the programs a confined run may execute)");
  else for (const tool of doc.tools) if (!tool.startsWith("/")) out.push(`'${tool}' is not an absolute path`);
  return out;
}

export const RUN_FILES: RunFileSpec[] = [
  {
    kind: "grants",
    title: "grants",
    blurb: "Who is at the table: each person's id, name, roles, and the human neurons their answers may reach (decision 0010).",
    starter: () => JSON.stringify(GRANTS_STARTER, null, 2) + "\n",
    problems: grantProblems,
  },
  {
    kind: "peers",
    title: "peers",
    blurb: "The machines that execute some of this run's neurons, and who runs which (decision 0013). A token is shared with the worker.",
    starter: () => JSON.stringify(PEERS_STARTER, null, 2) + "\n",
    problems: peerProblems,
  },
  {
    kind: "confine",
    title: "confine",
    blurb: "Holds every program to its neuron's `may`, and to these tools (decision 0018).",
    starter: () => JSON.stringify(CONFINE_STARTER, null, 2) + "\n",
    problems: confineProblems,
  },
];

export interface RunFileEls {
  container: HTMLElement;
  title: HTMLElement;
  blurb: HTMLElement;
  path: HTMLInputElement;
  load: HTMLButtonElement;
  save: HTMLButtonElement;
  starter: HTMLButtonElement;
  text: HTMLTextAreaElement;
  problems: HTMLElement;
  close: HTMLButtonElement;
}

/**
 * One of the three files, opened from beside the run options. The path is the
 * same `root:relative` the run takes; Load reads it, Save writes it, Starter
 * puts a shape the engine accepts in the box for a new one.
 */
export class RunFileEditor {
  private spec: RunFileSpec = RUN_FILES[0];
  private mtime = 0;
  private onPath: (kind: RunFileKind, path: string) => void = () => {};

  constructor(
    private els: RunFileEls,
    private status: (text: string, error?: boolean) => void,
  ) {
    els.close.onclick = () => this.close();
    els.starter.onclick = () => {
      els.text.value = this.spec.starter();
      this.check();
    };
    els.load.onclick = () => void this.load();
    els.save.onclick = () => void this.save();
    els.text.oninput = () => this.check();
  }

  open(kind: RunFileKind, path: string, onPath: (kind: RunFileKind, path: string) => void): void {
    this.spec = RUN_FILES.find((f) => f.kind === kind) ?? RUN_FILES[0];
    this.onPath = onPath;
    this.els.container.hidden = false;
    this.els.title.textContent = `the ${this.spec.title} file`;
    this.els.blurb.textContent = this.spec.blurb;
    this.els.path.value = path;
    this.mtime = 0;
    if (path) void this.load();
    else {
      this.els.text.value = this.spec.starter();
      this.check();
      this.els.text.focus();
    }
  }

  close(): void {
    this.els.container.hidden = true;
  }

  get kind(): RunFileKind {
    return this.spec.kind;
  }

  private async load(): Promise<void> {
    const path = this.els.path.value.trim();
    if (!path) return;
    try {
      const file = await api.file(path);
      this.els.text.value = file.text;
      this.mtime = file.mtime;
      this.check();
      this.status(`${path}: ${file.size} bytes`);
    } catch (e) {
      this.status((e as Error).message, true);
    }
  }

  private async save(): Promise<void> {
    const path = this.els.path.value.trim();
    if (!path) {
      this.status("a path is needed: root:relative, e.g. kftcda:jobs/x/grants.json", true);
      return;
    }
    try {
      const written = await api.write(path, this.els.text.value, this.mtime || undefined);
      this.mtime = written.mtime;
      this.onPath(this.spec.kind, path);
      this.status(`saved ${path}`);
    } catch (e) {
      this.status((e as Error).message, true);
    }
  }

  private check(): void {
    const problems = this.spec.problems(this.els.text.value);
    this.els.problems.replaceChildren();
    if (!problems.length) {
      const p = document.createElement("p");
      p.className = "ok small";
      p.textContent = "this looks like the shape the engine reads — the run itself still judges it";
      this.els.problems.append(p);
      return;
    }
    const ul = document.createElement("ul");
    ul.className = "diag";
    for (const problem of problems) {
      const li = document.createElement("li");
      li.className = "error";
      li.textContent = problem;
      ul.append(li);
    }
    this.els.problems.append(ul);
  }
}
