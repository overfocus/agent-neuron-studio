// The Markdown preview: a subset, escaped, and honest about its limits.
import { describe, expect, it } from "vitest";
import { escapeHtml, headings, inline, renderMarkdown } from "../src/markdown.ts";

describe("escaping", () => {
  it("turns every markup character into text", () => {
    expect(escapeHtml(`<a href="x">&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;");
  });

  it("shows HTML in a note as HTML, never as tags", () => {
    const html = renderMarkdown(`A note with <script>alert(1)</script> in it.`);
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });
});

describe("the blocks a note is made of", () => {
  it("renders headings at their level", () => {
    expect(renderMarkdown("# One\n## Two\n###### Six")).toBe("<h1>One</h1>\n<h2>Two</h2>\n<h6>Six</h6>");
  });

  it("joins a paragraph's lines and keeps paragraphs apart", () => {
    expect(renderMarkdown("one\ntwo\n\nthree")).toBe("<p>one two</p>\n<p>three</p>");
  });

  it("renders a fenced block verbatim, with its language", () => {
    const html = renderMarkdown("```js\nconst x = 1 < 2;\n```");
    expect(html).toBe('<pre><code class="language-js">const x = 1 &lt; 2;</code></pre>');
  });

  it("renders lists, ordered and not, with task boxes", () => {
    expect(renderMarkdown("- a\n- b")).toBe("<ul><li>a</li><li>b</li></ul>");
    expect(renderMarkdown("1. a\n2. b")).toBe("<ol><li>a</li><li>b</li></ol>");
    expect(renderMarkdown("- [x] done\n- [ ] todo")).toBe('<ul><li><span class="task">☑</span> done</li><li><span class="task">☐</span> todo</li></ul>');
  });

  it("keeps a multi-line item one item, and a nested list inside it", () => {
    expect(renderMarkdown("- one\n  continued\n- two")).toBe("<ul><li>one continued</li><li>two</li></ul>");
    expect(renderMarkdown("- a\n  - b")).toBe("<ul><li>a<ul><li>b</li></ul></li></ul>");
  });

  it("renders a quote as a block of its own, recursively", () => {
    expect(renderMarkdown("> a note\n> **loud**")).toBe('<blockquote><p>a note <strong>loud</strong></p></blockquote>');
  });

  it("renders a rule", () => {
    expect(renderMarkdown("---")).toBe("<hr>");
  });

  it("renders a table with its header", () => {
    const html = renderMarkdown("| what | who |\n| --- | --- |\n| gate | lead |");
    expect(html).toContain("<th>what</th><th>who</th>");
    expect(html).toContain("<td>gate</td><td>lead</td>");
  });

  it("does not mistake a pipe in prose for a table", () => {
    expect(renderMarkdown("a | b")).toBe("<p>a | b</p>");
  });
});

describe("the span-level four", () => {
  it("renders code, bold, italic", () => {
    expect(inline("`x` **y** *z* _w_")).toBe("<code>x</code> <strong>y</strong> <em>z</em> <em>w</em>");
  });

  it("renders a link, and refuses a scheme that is not safe", () => {
    expect(inline("[the spec](docs/SPEC.md)")).toBe('<a href="docs/SPEC.md" target="_blank" rel="noopener">the spec</a>');
    expect(inline("[x](javascript:alert(1))")).toBe("[x](javascript:alert(1))");
    expect(inline("[x](https://example.com/a?b=1&c=2)")).toContain('href="https://example.com/a?b=1&amp;c=2"');
  });

  it("renders an image only from a safe source", () => {
    expect(inline("![a mark](assets/icon.png)")).toBe('<img src="assets/icon.png" alt="a mark" loading="lazy">');
    expect(inline("![x](data:text/html;base64,xxx)")).toBe("![x](data:text/html;base64,xxx)");
  });

  it("keeps a code span's own asterisks alone", () => {
    expect(inline("`**not bold**`")).toBe("<code>**not bold**</code>");
  });

  it("bolds across a code span: the marks are read around it, not split by it", () => {
    expect(inline("**`threshold` decides**")).toBe("<strong><code>threshold</code> decides</strong>");
  });
});

describe("the table of contents", () => {
  it("lists the headings and skips a fenced block", () => {
    const doc = "# One\ntext\n```\n# not a heading\n```\n## Two *em*\n";
    expect(headings(doc)).toEqual([
      { level: 1, text: "One" },
      { level: 2, text: "Two em" },
    ]);
  });
});
