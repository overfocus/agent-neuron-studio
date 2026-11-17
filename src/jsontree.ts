// A JSON tree: the file as it is shaped, not as it is typed.
//
// The design's JSON panel opens in this view. A node expands on its own when
// it is shallow and small; a long array starts closed with its count, so a
// 400-event trace or a 29-neuron network is readable at a glance. A click on
// a value reports the path it sits at, which the design uses to put the
// matching field in front of you.

export type JsonPath = (string | number)[];

export interface TreeOptions {
  /** A value was clicked: its path from the root. */
  onPath?(path: JsonPath): void;
  /** Containers this deep start open. */
  expandDepth?: number;
  /** A container with more members than this starts closed. */
  maxOpen?: number;
}

const ELLIPSIS = 120;

export function typeOfValue(value: unknown): "object" | "array" | "string" | "number" | "boolean" | "null" {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  switch (typeof value) {
    case "object":
      return "object";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    default:
      return "string";
  }
}

/** The one-line form of a value: what the row says before it opens. */
export function nodeSummary(value: unknown): string {
  switch (typeOfValue(value)) {
    case "object": {
      const keys = Object.keys(value as Record<string, unknown>);
      return keys.length ? `{ ${keys.length} ${keys.length === 1 ? "key" : "keys"} }` : "{ }";
    }
    case "array": {
      const list = value as unknown[];
      return list.length ? `[ ${list.length} ${list.length === 1 ? "item" : "items"} ]` : "[ ]";
    }
    case "null":
      return "null";
    case "boolean":
      return String(value);
    case "number":
      return String(value);
    default: {
      const text = String(value);
      const flat = text.replace(/\n/g, "⏎");
      return `"${flat.length > ELLIPSIS ? `${flat.slice(0, ELLIPSIS)}…` : flat}"`;
    }
  }
}

/** A container opens by itself when it is shallow and holds little. */
export function opensByDefault(value: unknown, depth: number, opts: TreeOptions = {}): boolean {
  const depthLimit = opts.expandDepth ?? 3;
  const maxOpen = opts.maxOpen ?? 40;
  const type = typeOfValue(value);
  if (type !== "object" && type !== "array") return false;
  const size = type === "array" ? (value as unknown[]).length : Object.keys(value as object).length;
  return depth < depthLimit && size <= maxOpen;
}

/** A neuron-like object gets its id in the row: the tree reads like the network. */
export function nodeLabel(value: unknown): string | null {
  if (typeOfValue(value) !== "object") return null;
  const id = (value as Record<string, unknown>).id;
  return typeof id === "string" ? id : null;
}

/** `neurons.2.threshold`, the same spelling the form's rows carry. */
export function pathKey(path: JsonPath): string {
  return path.map(String).join(".");
}

export function jsonTree(value: unknown, opts: TreeOptions = {}): HTMLElement {
  const root = document.createElement("div");
  root.className = "jt";
  root.append(node(value, [], 0, opts));
  return root;
}

/** Open every container in a tree (a trace's events, a network's neurons). */
export function expandAll(root: HTMLElement): void {
  // Children are built on first open, so one pass never reaches them: go
  // again until nothing is left closed, with a ceiling for a runaway file.
  for (let pass = 0; pass < 12; pass++) {
    const closed = root.querySelectorAll<HTMLButtonElement>(".jt-twisty.closed");
    if (!closed.length) return;
    for (const button of closed) button.click();
  }
}

/** Close every container below the root. */
export function collapseAll(root: HTMLElement): void {
  const outer = root.querySelector(".jt-node");
  for (const button of root.querySelectorAll<HTMLButtonElement>(".jt-twisty.open")) {
    if (button.closest(".jt-node") !== outer) button.click();
  }
}

function node(value: unknown, path: JsonPath, depth: number, opts: TreeOptions): HTMLElement {
  const type = typeOfValue(value);
  const box = document.createElement("div");
  box.className = "jt-node";
  box.dataset.path = pathKey(path);
  const row = document.createElement("div");
  row.className = "jt-row";
  row.dataset.type = type;
  box.append(row);

  const container = type === "object" || type === "array";
  const key = path[path.length - 1];
  if (path.length) {
    const label = document.createElement("span");
    label.className = "jt-key";
    label.textContent = typeof key === "number" ? `[${key}]` : key;
    row.append(label);
    const sep = document.createElement("span");
    sep.className = "jt-sep";
    sep.textContent = ":";
    row.append(sep);
  }

  const summary = document.createElement("span");
  summary.className = `jt-value jt-${type}`;
  summary.textContent = nodeSummary(value);
  // A long string is cut in the row; the whole of it is one hover away.
  if (type === "string") summary.title = String(value);
  const label = nodeLabel(value);
  if (label) {
    const badge = document.createElement("span");
    badge.className = "jt-id";
    badge.textContent = label;
    row.append(badge);
  }
  row.append(summary);

  const report = () => opts.onPath?.(path);

  if (!container) {
    row.classList.add("jt-leaf");
    row.onclick = report;
    return box;
  }

  const twisty = document.createElement("button");
  twisty.type = "button";
  twisty.className = "jt-twisty";
  row.prepend(twisty);
  const kids = document.createElement("div");
  kids.className = "jt-kids";
  box.append(kids);

  let built = false;
  let isOpen = opensByDefault(value, depth, opts);
  const set = (open: boolean) => {
    isOpen = open;
    twisty.textContent = open ? "▾" : "▸";
    twisty.classList.toggle("open", open);
    twisty.classList.toggle("closed", !open);
    twisty.setAttribute("aria-expanded", String(open));
    kids.hidden = !open;
    if (open && !built) {
      built = true;
      const entries: [string | number, unknown][] =
        type === "array"
          ? (value as unknown[]).map((item, i) => [i, item])
          : Object.entries(value as Record<string, unknown>);
      for (const [k, v] of entries) kids.append(node(v, [...path, k], depth + 1, opts));
    }
  };

  twisty.onclick = (e) => {
    e.stopPropagation();
    set(!isOpen);
  };
  row.onclick = (e) => {
    if ((e.target as HTMLElement).classList.contains("jt-twisty")) return;
    // A container's row toggles it, and still reports where it is.
    set(!isOpen);
    report();
  };
  set(isOpen);
  return box;
}
