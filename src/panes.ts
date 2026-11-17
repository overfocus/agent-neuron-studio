// Which panes a file gets, and which one it opens on.
//
// The fields are only for what the studio has a schema for; the JSON tree is
// for any file that is JSON, a network or not; the raw text is always a
// second way in for a JSON file. A note has its own three moods inside its
// page, and a bare text file is a text box.
export type Pane = "fields" | "json" | "text";

export function panesFor(kind: string, rel: string): Pane[] {
  if (kind === "network" || kind === "neuron" || kind === "inputs") return ["fields", "json"];
  if (/\.json$/i.test(rel)) return ["json", "text"];
  return [];
}

/** The pane a file opens on: the fields when there are fields, else the tree. */
export function defaultPane(kind: string, rel: string): Pane {
  return panesFor(kind, rel)[0] ?? "fields";
}

/** A pane the file does not have falls back to the one it does. */
export function settlePane(kind: string, rel: string, wanted: Pane): Pane {
  const panes = panesFor(kind, rel);
  return panes.length ? (panes.includes(wanted) ? wanted : panes[0]) : "fields";
}
