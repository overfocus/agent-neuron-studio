// The file tree: the workspace roots, one directory at a time.
//
// It is read-only, and deliberately so: a click opens a file, a click on a
// directory opens it, and nothing in this list renames, creates or deletes.
// A stray click in a 40-row job tree is too close to losing a network, and the
// tree is not where those decisions belong.
//
// It is also filtered: by default it shows what a network is made of and what
// a run leaves behind — network files, neuron files, and the `.jsonl` lists
// that are inputs, streams and traces — and the rest of a checkout is one
// switch away. A directory always shows, because it is the way in.
import { api, type Entry, type Workspace } from "./api.ts";

export interface TreeHooks {
  open(path: string): void;
}

export type TreeMode = "networks" | "all";

const ICONS: Record<Entry["kind"], string> = {
  dir: "▸",
  network: "◆",
  neuron: "◇",
  inputs: "≡",
  doc: "¶",
  file: "·",
};

/** The kinds a network is made of, and the ones a run leaves behind. */
const NETWORKISH = new Set<Entry["kind"]>(["network", "neuron", "inputs"]);

/**
 * What the tree shows. In `networks` mode: a file only when it is one a network
 * is made of or a run leaves behind, and a directory only when something under
 * it is (a `docs/` with no networks in it is not a way in to anything). In
 * `all` mode everything shows. The filter box narrows names, directories too.
 */
export function visible(entries: Entry[], mode: TreeMode, filter: string): Entry[] {
  const needle = filter.trim().toLowerCase();
  return entries.filter((entry) => {
    if (mode === "networks") {
      if (entry.kind === "dir" ? entry.networks === false : !NETWORKISH.has(entry.kind)) return false;
    }
    if (needle && !entry.name.toLowerCase().includes(needle)) return false;
    return true;
  });
}

const MODE_KEY = "studio.tree";

function readMode(): TreeMode {
  try {
    return localStorage.getItem(MODE_KEY) === "all" ? "all" : "networks";
  } catch {
    return "networks";
  }
}

export class Tree {
  private cache = new Map<string, Entry[]>();
  private open = new Set<string>();
  private current: string | null = null;
  private filter = "";
  private roots: Workspace["roots"] = [];
  private mode: TreeMode = readMode();

  constructor(
    private el: HTMLElement,
    private filterEl: HTMLInputElement,
    private modeEl: HTMLElement,
    private hooks: TreeHooks,
  ) {
    filterEl.addEventListener("input", () => {
      this.filter = filterEl.value.trim().toLowerCase();
      this.render();
    });
    for (const button of modeEl.querySelectorAll<HTMLButtonElement>("button[data-mode]")) {
      button.onclick = () => this.setMode(button.dataset.mode as TreeMode);
    }
    this.showMode();
  }

  setMode(mode: TreeMode): void {
    this.mode = mode;
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      /* no storage: the choice just does not stick */
    }
    this.showMode();
    this.render();
  }

  get treeMode(): TreeMode {
    return this.mode;
  }

  private showMode(): void {
    for (const button of this.modeEl.querySelectorAll<HTMLButtonElement>("button[data-mode]")) {
      button.setAttribute("aria-pressed", String(button.dataset.mode === this.mode));
    }
  }

  async load(workspace: Workspace): Promise<void> {
    this.roots = workspace.roots;
    this.cache.clear();
    // One level per root is enough to start: a checkout's top names its jobs.
    for (const root of this.roots) if (root.exists) await this.list(`${root.id}:`).catch(() => []);
    this.render();
    const params = new URLSearchParams(location.search);
    const want = params.get("open");
    if (want) this.hooks.open(want);
  }

  select(path: string | null): void {
    this.current = path;
    this.render();
  }

  /** Open every directory on the way to a file, then show it as chosen. */
  async reveal(path: string): Promise<void> {
    const [root, ...parts] = path.split(":");
    const rel = parts.join(":").split("/");
    let here = `${root}:`;
    this.open.add(here);
    for (let i = 0; i < rel.length - 1; i++) {
      here = `${root}:${rel.slice(0, i + 1).join("/")}`;
      this.open.add(here);
      await this.list(here).catch(() => []);
    }
    this.select(path);
  }

  private async list(path: string): Promise<Entry[]> {
    const cached = this.cache.get(path);
    if (cached) return cached;
    const { entries } = await api.tree(path);
    this.cache.set(path, entries);
    return entries;
  }

  private async toggle(path: string): Promise<void> {
    if (this.open.has(path)) this.open.delete(path);
    else {
      this.open.add(path);
      await this.list(path).catch(() => []);
    }
    this.render();
  }

  render(): void {
    this.el.replaceChildren();
    for (const root of this.roots) {
      const head = document.createElement("div");
      head.className = "root";
      const name = document.createElement("span");
      name.textContent = root.label;
      name.title = root.dir;
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = root.id;
      head.append(name, tag);
      if (!root.exists) {
        const missing = document.createElement("p");
        missing.className = "muted small";
        missing.textContent = "not checked out here";
        this.el.append(head, missing);
        continue;
      }
      this.el.append(head, this.branch(`${root.id}:`, 0));
    }
  }

  private branch(path: string, depth: number): HTMLElement {
    const box = document.createElement("div");
    box.className = "branch";
    box.style.setProperty("--depth", String(depth));
    const entries = this.cache.get(path) ?? [];
    const matching = visible(entries, this.mode, this.filter);
    // What the mode and the filter left out, so an empty-looking directory
    // says why it is empty and offers the way to the rest.
    const afterMode = visible(entries, this.mode, "");
    const hiddenByMode = entries.length - afterMode.length;
    const hiddenByFilter = afterMode.length - matching.length;
    for (const entry of matching) {
      if (entry.kind === "dir") {
        const row = document.createElement("div");
        row.className = "row dir";
        const open = this.open.has(entry.path);
        const twisty = document.createElement("button");
        twisty.type = "button";
        twisty.className = "twisty";
        twisty.textContent = open ? "▾" : "▸";
        twisty.onclick = () => void this.toggle(entry.path);
        const label = document.createElement("span");
        label.textContent = entry.name;
        label.onclick = () => void this.toggle(entry.path);
        row.append(twisty, label);
        box.append(row);
        if (open) box.append(this.branch(entry.path, depth + 1));
        continue;
      }
      const row = document.createElement("div");
      row.className = `row file kind-${entry.kind}`;
      row.classList.toggle("chosen", this.current === entry.path);
      const icon = document.createElement("span");
      icon.className = "icon";
      icon.textContent = ICONS[entry.kind] ?? ICONS.file;
      const label = document.createElement("button");
      label.type = "button";
      label.className = "link";
      label.textContent = entry.name;
      label.title = entry.path;
      label.onclick = () => this.hooks.open(entry.path);
      row.append(icon, label);
      box.append(row);
    }

    if (hiddenByMode || hiddenByFilter) {
      const hint = document.createElement("div");
      hint.className = "row hint";
      hint.style.setProperty("--depth", String(depth));
      const text = document.createElement("span");
      if (hiddenByMode) {
        text.textContent = `${hiddenByMode} more item${hiddenByMode === 1 ? "" : "s"}`;
        const show = document.createElement("button");
        show.type = "button";
        show.className = "mini-text";
        show.textContent = "show all";
        show.onclick = () => this.setMode("all");
        hint.append(text, show);
      } else {
        text.textContent = `${hiddenByFilter} hidden by the filter`;
        hint.append(text);
      }
      box.append(hint);
    }
    return box;
  }
}
