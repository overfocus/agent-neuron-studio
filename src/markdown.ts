// A small Markdown renderer, for reading a .md in the studio.
//
// It is deliberately a subset — the shapes a repo's README and planning notes
// actually use: headings, paragraphs, lists (with task boxes), fenced code,
// block quotes, rules, tables, and the inline four (code, bold, italic, links
// and images). Everything is escaped before any tag is made, so a note that
// carries HTML shows it as text; a link only becomes a link when its scheme is
// one of http(s), mailto, a fragment or a relative path.

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

/** A link is safe unless it names a scheme the page should not follow. */
export function safeHref(url: string): boolean {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  if (!scheme) return true; // a relative path, ./, ../, /x or #fragment
  return ["http", "https", "mailto"].includes(scheme[1].toLowerCase());
}

export function renderMarkdown(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    const fence = /^\s*```(\S*)\s*$/.exec(line);
    if (fence) {
      i++;
      const body: string[] = [];
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++; // the closing fence (or the end of the file)
      const lang = fence[1] ? ` class="language-${escapeHtml(fence[1])}"` : "";
      out.push(`<pre><code${lang}>${escapeHtml(body.join("\n"))}</code></pre>`);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }

    if (isTable(lines, i)) {
      const header = cells(lines[i]);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push(
        `<table><thead><tr>${header.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows
          .map((row) => `<tr>${row.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table>`,
      );
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) quoted.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${renderMarkdown(quoted.join("\n"))}</blockquote>`);
      continue;
    }

    if (listAt(line)) {
      const parsed = parseList(lines, i);
      out.push(parsed.html);
      i = parsed.next;
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    // A paragraph: lines until a blank one or the start of a block.
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) para.push(lines[i++].trim());
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return out.join("\n");
}

function startsBlock(lines: string[], i: number): boolean {
  const line = lines[i];
  return (
    /^\s*```/.test(line) ||
    /^(#{1,6})\s+/.test(line) ||
    /^\s*([-*_])(\s*\1){2,}\s*$/.test(line) ||
    /^\s*>\s?/.test(line) ||
    /^\s*([-*+]|\d+[.)])\s+/.test(line) ||
    isTable(lines, i)
  );
}

/** `| a | b |` followed by `| --- | :--: |` is a table. */
function isTable(lines: string[], i: number): boolean {
  if (!lines[i]?.includes("|")) return false;
  const next = lines[i + 1];
  return !!next && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(next);
}

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());
}

interface ListItem {
  indent: number;
  ordered: boolean;
  text: string;
}

function listAt(line: string | undefined): ListItem | null {
  if (line === undefined) return null;
  const m = /^(\s*)([-*+]|\d+[.)])\s+/.exec(line);
  return m ? { indent: m[1].length, ordered: /\d/.test(m[2]), text: line.slice(m[0].length) } : null;
}

/**
 * One list, from its first item to the first line that is not part of it:
 * a continuation line belongs to the item above, and an indented marker is a
 * list inside that item.
 */
function parseList(lines: string[], start: number): { html: string; next: number } {
  const first = listAt(lines[start])!;
  const items: string[] = [];
  let i = start;
  while (i < lines.length) {
    const item = listAt(lines[i]);
    if (!item || item.indent !== first.indent || item.ordered !== first.ordered) break;
    i++;
    let text = item.text;
    let nested = "";
    while (i < lines.length) {
      const next = listAt(lines[i]);
      if (next && next.indent > first.indent) {
        const sub = parseList(lines, i);
        nested += sub.html;
        i = sub.next;
        continue;
      }
      if (next || !lines[i].trim() || startsBlock(lines, i)) break;
      if (/^\s+/.test(lines[i])) {
        text += ` ${lines[i].trim()}`;
        i++;
        continue;
      }
      break;
    }
    items.push(`<li>${listItem(text)}${nested}</li>`);
  }
  const tag = first.ordered ? "ol" : "ul";
  return { html: `<${tag}>${items.join("")}</${tag}>`, next: i };
}

function listItem(text: string): string {
  const task = /^\[( |x|X)\]\s+(.*)$/.exec(text);
  if (!task) return inline(text);
  const box = task[1].trim() ? "☑" : "☐";
  return `<span class="task">${box}</span> ${inline(task[2])}`;
}

/**
 * The span-level four. Code spans are lifted out first and put back last, so
 * their own asterisks stay literal and `**bold `code` more**` still bolds the
 * whole of it.
 */
export function inline(text: string): string {
  const codes: string[] = [];
  const lifted = text.replace(/`([^`]*)`/g, (_match, code: string) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  const rendered = spans(escapeHtml(lifted));
  return rendered.replace(/\u0000(\d+)\u0000/g, (_match, at: string) => `<code>${escapeHtml(codes[Number(at)] ?? "")}</code>`);
}

function spans(escaped: string): string {
  let out = escaped;
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (match, alt: string, href: string) =>
    safeHref(href) ? `<img src="${href}" alt="${alt}" loading="lazy">` : match,
  );
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label: string, href: string) =>
    safeHref(href) ? `<a href="${href}" target="_blank" rel="noopener">${label}</a>` : match,
  );
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  out = out.replace(/(^|[^_])_([^_\n]+)_/g, "$1<em>$2</em>");
  return out;
}

/** The document's headings, for a small table of contents. */
export function headings(source: string): { level: number; text: string }[] {
  const out: { level: number; text: string }[] = [];
  let fenced = false;
  for (const line of source.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (m) out.push({ level: m[1].length, text: m[2].replace(/[*_`]/g, "") });
  }
  return out;
}
