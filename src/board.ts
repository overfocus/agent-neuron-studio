// The puzzle's geometry, with no DOM in it: which piece sits in which, where
// each one lands, and what a dragged piece would click into.
//
// The layout IS the links. A neuron's first incoming link seats it against the
// piece it comes from; every other link (a join, a loop) is a cord drawn over
// the board. So nothing about the drawing is written into the network file;
// only a loose cluster's place on the board is the page's own, and it is kept
// in the browser.

export const W = 196;
export const H = 72;
/** Where a socket and its tab meet, down from a row's top. */
export const PORT = 36;
export const KNOB = 11;
export const SNAP = 46;

export interface Link {
  from: string;
  to: string;
}
export type Point = [number, number];

export interface Forest {
  roots: string[];
  parent: Map<string, string>;
  children: Map<string, string[]>;
  /** Indexes into the links that no seat stands for: drawn as cords. */
  cords: number[];
}

export interface Placed {
  x: number;
  y: number;
  h: number;
}

/** Seat every neuron: breadth first from the pieces nothing feeds, then from whatever a loop left over. */
export function forestOf(ids: string[], links: Link[]): Forest {
  const known = new Set(ids);
  const parent = new Map<string, string>();
  const children = new Map<string, string[]>(ids.map((id) => [id, []]));
  const seats = new Set<number>();
  const fed = new Set(links.filter((l) => l.from !== l.to && known.has(l.from)).map((l) => l.to));
  const seen = new Set<string>();
  const roots: string[] = [];
  const grow = (root: string) => {
    roots.push(root);
    seen.add(root);
    const queue = [root];
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      links.forEach((l, i) => {
        if (l.from !== id || !known.has(l.to) || seen.has(l.to)) return;
        seen.add(l.to);
        seats.add(i);
        parent.set(l.to, l.from);
        children.get(l.from)!.push(l.to);
        queue.push(l.to);
      });
    }
  };
  for (const id of ids) if (!fed.has(id) && !seen.has(id)) grow(id);
  for (const id of ids) if (!seen.has(id)) grow(id);
  const cords = links.map((_, i) => i).filter((i) => !seats.has(i) && known.has(links[i].from) && known.has(links[i].to));
  return { roots, parent, children, cords };
}

/** A piece is as tall as everything seated in it. */
export function heightOf(forest: Forest, id: string): number {
  const kids = forest.children.get(id) ?? [];
  return Math.max(H, kids.reduce((sum, k) => sum + heightOf(forest, k), 0));
}

export function place(forest: Forest, origins: Record<string, Point>): Map<string, Placed> {
  const out = new Map<string, Placed>();
  const seat = (id: string, x: number, y: number) => {
    out.set(id, { x, y, h: heightOf(forest, id) });
    let at = y;
    for (const kid of forest.children.get(id) ?? []) {
      seat(kid, x + W, at);
      at += heightOf(forest, kid);
    }
  };
  // Clusters somebody placed keep their place; the rest go below everything.
  let below = 0;
  for (const root of forest.roots) {
    const at = origins[root];
    if (!at) continue;
    seat(root, at[0], at[1]);
    below = Math.max(below, at[1] + heightOf(forest, root) + 36);
  }
  for (const root of forest.roots) {
    if (origins[root]) continue;
    seat(root, 0, below);
    below += heightOf(forest, root) + 36;
  }
  return out;
}

/** A piece and everything seated in it, however deep. */
export function groupOf(forest: Forest, id: string): string[] {
  return [id, ...(forest.children.get(id) ?? []).flatMap((k) => groupOf(forest, k))];
}

/** Where the next piece would seat against this one. */
export function openTab(forest: Forest, placed: Map<string, Placed>, id: string): Point {
  const p = placed.get(id)!;
  const kids = forest.children.get(id) ?? [];
  const used = kids.reduce((sum, k) => sum + heightOf(forest, k), 0);
  return [p.x + W, p.y + used + PORT];
}

/**
 * What a dragged group would click into: the piece's own socket against
 * somebody's open tab, or a tab of the group against a loose piece's socket.
 * `takes` says whether a piece has a socket at all (a source has none).
 */
export function snapFor(
  forest: Forest,
  placed: Map<string, Placed>,
  dragged: string,
  by: Point,
  takes: (id: string) => boolean,
): (Link & { at: Point }) | null {
  const group = groupOf(forest, dragged);
  const inGroup = new Set(group);
  let best: (Link & { at: Point }) | null = null;
  let near = SNAP;
  const offer = (from: string, to: string, tab: Point, socket: Point, at: Point) => {
    const d = Math.hypot(tab[0] - socket[0], tab[1] - socket[1]);
    if (d < near) {
      near = d;
      best = { from, to, at };
    }
  };
  const me = placed.get(dragged)!;
  const mine: Point = [me.x + by[0], me.y + by[1] + PORT];
  for (const id of placed.keys()) {
    if (inGroup.has(id)) continue;
    if (takes(dragged)) {
      // Lifted off its parent, its old seat is open again.
      const tab: Point = forest.parent.get(dragged) === id ? [me.x, me.y + PORT] : openTab(forest, placed, id);
      offer(id, dragged, tab, mine, tab);
    }
    if (!forest.parent.has(id) && takes(id)) {
      const p = placed.get(id)!;
      for (const g of group) {
        const tab = openTab(forest, placed, g);
        offer(g, id, [tab[0] + by[0], tab[1] + by[1]], [p.x, p.y + PORT], [p.x, p.y + PORT]);
      }
    }
  }
  return best;
}

/** The outline of a piece: a notch where it is fed, a knob for each piece it feeds. */
export function outline(h: number, socket: boolean, tabs: number[]): string {
  const r = 9;
  const k = KNOB;
  const w = W;
  const knobs = tabs.map((y) => `V${y - k} a${k} ${k} 0 0 1 0 ${2 * k}`).join(" ");
  const notch = socket ? `V${PORT + k} a${k} ${k} 0 0 0 0 ${-2 * k}` : "";
  return `M${r} 0 H${w - r} a${r} ${r} 0 0 1 ${r} ${r} ${knobs} V${h - r} a${r} ${r} 0 0 1 ${-r} ${r} H${r} a${r} ${r} 0 0 1 ${-r} ${-r} ${notch} V${r} a${r} ${r} 0 0 1 ${r} ${-r} Z`;
}

/** Down each piece's right edge: a knob per seated piece, or the one that is open. */
export function tabsOf(forest: Forest, id: string): number[] {
  const kids = forest.children.get(id) ?? [];
  if (!kids.length) return [PORT];
  let at = 0;
  return kids.map((k) => {
    const y = at + PORT;
    at += heightOf(forest, k);
    return y;
  });
}
