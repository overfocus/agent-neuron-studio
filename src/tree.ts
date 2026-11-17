// The file tree: the workspace roots, one directory at a time.
//
// The studio may only touch what a root holds (the bridge refuses anything
// else), so the tree is the whole of what it can edit: networks, the neuron
// files beside them, their inputs, and any program or note in the same tree.
import { api, type Entry, type Workspace } from "./api.ts";

export interface TreeHooks {
  open(path: string): void;
  /** A file was made or removed: the caller may want to reload the open one. */
  changed(): void;
}

const ICONS: Record<Entry["kind"], string> = {
  dir: "▸",
  network: "◆",
  neuron: "◇",
  inputs: "≡",
  doc: "¶",
  file: "·",
};

export class Tree {
  private cache = new Map<string, Entry[]>();
  private open = new Set<string>();
  private current: string | null = null;
  private filter = "";
  private roots: Workspace["roots"] = [];

  constructor(
    private el: HTMLElement,
    private filterEl: HTMLInputElement,
    private hooks: TreeHooks,
  ) {
    filterEl.addEventListener("input", () => {
      this.filter = filterEl.value.trim().toLowerCase();
      this.render();
    });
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
    const matching = this.filter ? entries.filter((e) => e.name.toLowerCase().includes(this.filter) || e.kind === "dir") : entries;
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
        const make = document.createElement("button");
        make.type = "button";
        make.className = "mini";
        make.title = `a new file in ${entry.name}`;
        make.textContent = "+";
        make.onclick = () => void this.create(entry.path);
        row.append(twisty, label, make);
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
      const del = document.createElement("button");
      del.type = "button";
      del.className = "mini";
      del.title = `delete ${entry.name}`;
      del.textContent = "×";
      del.onclick = () => void this.remove(entry.path);
      row.append(icon, label, del);
      box.append(row);
    }
    return box;
  }

  private async create(dirPath: string): Promise<void> {
    const name = window.prompt(`A new file in ${dirPath.replace(/^[^:]*:/, "") || "/"}: a name ending .network.json, .neuron.json or .inputs.jsonl`, "");
    if (!name) return;
    const path = `${dirPath.replace(/\/$/, "")}/${name}`;
    const kind = name.endsWith(".network.json") ? "network" : name.endsWith(".neuron.json") ? "neuron" : name.endsWith(".jsonl") ? "inputs" : "network";
    try {
      await api.create(path, kind);
      this.cache.delete(dirPath);
      this.open.add(dirPath);
      await this.list(dirPath);
      this.render();
      this.hooks.open(path);
    } catch (e) {
      window.alert((e as Error).message);
    }
  }

  private async remove(path: string): Promise<void> {
    if (!window.confirm(`Delete ${path}? The file goes; nothing keeps a copy.`)) return;
    try {
      await api.remove(path);
      for (const key of [...this.cache.keys()]) this.cache.delete(key);
      for (const root of this.roots) if (root.exists) await this.list(`${root.id}:`).catch(() => []);
      this.render();
      this.hooks.changed();
    } catch (e) {
      window.alert((e as Error).message);
    }
  }
}
