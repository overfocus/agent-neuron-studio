// What changed since the file was last saved, line by line.
//
// A plain longest-common-subsequence diff: a network file is a few dozen
// lines, so the quadratic table is nothing, and the point is to read the edit
// at a glance rather than to be fast. A long file falls back to a block diff
// so the table cannot grow past what a panel can show.

export type DiffKind = "same" | "add" | "del" | "gap";

export interface DiffRow {
  kind: DiffKind;
  text: string;
  /** The line's number in the saved file (1-based), for a kept or deleted line. */
  before?: number;
  /** The line's number in the file as it stands (1-based), for a kept or added line. */
  after?: number;
}

/** Above this many lines on either side, a block diff replaces the table. */
const LCS_LIMIT = 1500;

export function lineDiff(before: string, after: string): DiffRow[] {
  const a = before.split("\n");
  const b = after.split("\n");
  // A trailing newline splits into an empty last line on both sides: drop it.
  if (a.length && a[a.length - 1] === "") a.pop();
  if (b.length && b[b.length - 1] === "") b.pop();
  if (a.length > LCS_LIMIT || b.length > LCS_LIMIT) return blockDiff(a, b);
  return lcsDiff(a, b);
}

function lcsDiff(a: string[], b: string[]): DiffRow[] {
  const n = a.length;
  const m = b.length;
  const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ kind: "same", text: a[i], before: i + 1, after: j + 1 });
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      rows.push({ kind: "del", text: a[i], before: i + 1 });
      i++;
    } else {
      rows.push({ kind: "add", text: b[j], after: j + 1 });
      j++;
    }
  }
  while (i < n) rows.push({ kind: "del", text: a[i++], before: i });
  while (j < m) rows.push({ kind: "add", text: b[j++], after: j });
  return collapse(rows);
}

/** Every line changed: the honest picture when the two are nothing alike. */
function blockDiff(a: string[], b: string[]): DiffRow[] {
  const rows: DiffRow[] = a.map((text, i) => ({ kind: "del", text, before: i + 1 }));
  for (const [j, text] of b.entries()) rows.push({ kind: "add", text, after: j + 1 });
  return rows;
}

/** Unchanged runs longer than this become one `gap` row. */
const KEEP = 2;

function collapse(rows: DiffRow[]): DiffRow[] {
  // Nothing changed: say so by showing the lines themselves.
  if (!rows.some((r) => r.kind !== "same")) return rows;
  const out: DiffRow[] = [];
  for (let i = 0; i < rows.length; ) {
    if (rows[i].kind !== "same") {
      out.push(rows[i++]);
      continue;
    }
    let end = i;
    while (end < rows.length && rows[end].kind === "same") end++;
    const run = rows.slice(i, end);
    const head = i === 0 ? 0 : KEEP;
    const tail = end === rows.length ? 0 : KEEP;
    const dropped = run.length - head - tail;
    if (dropped <= 0) out.push(...run);
    else {
      if (head) out.push(...run.slice(0, head));
      out.push({ kind: "gap", text: `${dropped} unchanged line${dropped === 1 ? "" : "s"}` });
      if (tail) out.push(...run.slice(-tail));
    }
    i = end;
  }
  return out;
}

/** How many lines the edit changed, for a one-line summary. */
export function diffSummary(rows: DiffRow[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.kind === "add") added++;
    else if (row.kind === "del") removed++;
  }
  return { added, removed };
}
