// A program, read: the studio's own highlighter for the few languages a
// neuron's file or a job's script is written in (JavaScript, shell, Python).
//
// It is a tokenizer, not a parser: comments, strings, numbers and keywords get
// a class, everything else stays as it is, and every slice is escaped before a
// span is made — a program that prints HTML shows it as text. The view is
// read-only; editing happens in the text tab, so the two never fight.

export type Lang = "js" | "sh" | "py" | "plain";

export function langOf(rel: string): Lang {
  if (/\.(mjs|cjs|js|ts|mts|cts)$/i.test(rel)) return "js";
  if (/\.(sh|bash|zsh)$/i.test(rel)) return "sh";
  if (/\.py$/i.test(rel)) return "py";
  return "plain";
}

const KEYWORDS: Record<Lang, string[]> = {
  js: "const let var function return if else for while do switch case break continue class extends new this super import export from default async await try catch finally throw typeof instanceof delete void yield of in static get set null true false undefined".split(
    " ",
  ),
  sh: "if then else elif fi for while until do done case esac in function return local export readonly unset shift exit break continue".split(" "),
  py: "def class return if elif else for while import from as with try except finally raise pass break continue lambda yield global nonlocal assert del in is not and or None True False async await".split(
    " ",
  ),
  plain: [],
};

interface Rule {
  re: RegExp;
  cls: string;
}

function rulesFor(lang: Lang): Rule[] {
  if (lang === "plain") return [];
  const rules: Rule[] = [];
  if (lang === "js") {
    rules.push({ re: /\/\/[^\n]*/g, cls: "comment" });
    rules.push({ re: /\/\*[\s\S]*?\*\//g, cls: "comment" });
    rules.push({ re: /`(?:[^`\\]|\\.)*`/g, cls: "string" });
  } else {
    rules.push({ re: /#[^\n]*/g, cls: "comment" });
  }
  rules.push({ re: /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, cls: "string" });
  rules.push({ re: /\b\d+(?:\.\d+)?\b/g, cls: "number" });
  const words = KEYWORDS[lang];
  if (words.length) rules.push({ re: new RegExp(`\\b(?:${words.join("|")})\\b`, "g"), cls: "keyword" });
  if (lang !== "js") rules.push({ re: /\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*/g, cls: "variable" });
  return rules;
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

/** The program as HTML: escaped everywhere, with a span around each token. */
export function highlight(code: string, lang: Lang): string {
  const rules = rulesFor(lang);
  if (!rules.length) return escapeHtml(code);
  let out = "";
  let at = 0;
  while (at < code.length) {
    let best: { index: number; text: string; cls: string } | null = null;
    for (const rule of rules) {
      rule.re.lastIndex = at;
      const found = rule.re.exec(code);
      if (!found) continue;
      if (!best || found.index < best.index) best = { index: found.index, text: found[0], cls: rule.cls };
    }
    if (!best) {
      out += escapeHtml(code.slice(at));
      break;
    }
    out += escapeHtml(code.slice(at, best.index));
    out += `<span class="tok-${best.cls}">${escapeHtml(best.text)}</span>`;
    at = best.index + best.text.length;
  }
  return out;
}
