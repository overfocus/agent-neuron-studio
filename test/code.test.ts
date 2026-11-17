// The program view: tokens get a class, and nothing a program says becomes markup.
import { describe, expect, it } from "vitest";
import { highlight, langOf } from "../src/code.ts";

describe("the language of a program", () => {
  it("names the ones it reads", () => {
    expect(langOf("neurons/write/write.mjs")).toBe("js");
    expect(langOf("bin/neuron.js")).toBe("js");
    expect(langOf("examples/detect-logs.sh")).toBe("sh");
    expect(langOf("tools/gather.py")).toBe("py");
    expect(langOf("notes.txt")).toBe("plain");
  });
});

describe("the highlighted source", () => {
  it("classes a comment, a string, a number and a keyword", () => {
    const html = highlight("// a note\nconst answer = 42, why = \"because\";", "js");
    expect(html).toContain('<span class="tok-comment">// a note</span>');
    expect(html).toContain('<span class="tok-keyword">const</span>');
    expect(html).toContain('<span class="tok-number">42</span>');
    expect(html).toContain('<span class="tok-string">&quot;because&quot;</span>');
  });

  it("takes a shell comment and a variable", () => {
    const html = highlight("# reads stdin\ncat \"$1\" $FILES | tr -d ' '", "sh");
    expect(html).toContain('<span class="tok-comment"># reads stdin</span>');
    expect(html).toContain('<span class="tok-string">&quot;$1&quot;</span>');
    expect(html).toContain('<span class="tok-variable">$FILES</span>');
  });

  it("takes a python def and its keyword", () => {
    const html = highlight("def gather(items):\n    return [i for i in items]", "py");
    expect(html).toContain('<span class="tok-keyword">def</span>');
    expect(html).toContain('<span class="tok-keyword">return</span>');
    expect(html).toContain('<span class="tok-keyword">for</span>');
  });

  it("escapes a program that prints markup, and leaves plain files alone", () => {
    expect(highlight('echo "<b>hi</b>"', "sh")).toContain("&lt;b&gt;");
    expect(highlight('echo "<b>hi</b>"', "sh")).not.toContain("<b>");
    expect(highlight("<b>plain</b>", "plain")).toBe("&lt;b&gt;plain&lt;/b&gt;");
  });

  it("keeps every character of the source", () => {
    const src = 'const x = `a ${1 + 2} b`; // end\n';
    const stripped = highlight(src, "js").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    expect(stripped).toBe(src);
  });
});
