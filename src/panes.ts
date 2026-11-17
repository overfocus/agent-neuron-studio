// Which panes a file gets, and which one it opens on.
//
// The fields are only for what the studio has a schema for; JSON is for any
// file that is JSON — a network or not, and a .jsonl opens on its tree like
// any other, with its line editor beside it; code is for the programs a
// neuron file or a job's script is written in; the raw text is the way in to
// edit any of them. A note has its own three moods inside its page.
export type Pane = "fields" | "json" | "lines" | "code" | "text";

const PROGRAM = /\.(mjs|cjs|js|ts|mts|cts|sh|bash|zsh|py)$/i;

export function panesFor(kind: string, rel: string): Pane[] {
  if (kind === "network" || kind === "neuron") return ["fields", "json"];
  if (kind === "inputs") return ["json", "lines"];
  if (/\.json$/i.test(rel)) return ["json", "text"];
  if (PROGRAM.test(rel)) return ["code", "text"];
  return [];
}

/** The pane a file opens on: its first. A `.jsonl` opens as JSON, not as lines. */
export function defaultPane(kind: string, rel: string): Pane {
  return panesFor(kind, rel)[0] ?? "fields";
}

/** A pane the file does not have falls back to the one it does. */
export function settlePane(kind: string, rel: string, wanted: Pane): Pane {
  const panes = panesFor(kind, rel);
  return panes.length ? (panes.includes(wanted) ? wanted : panes[0]) : "fields";
}
