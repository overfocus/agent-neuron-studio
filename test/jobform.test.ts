// A job's form turned into input lines (src/jobform.ts), with made-up fields.
import { describe, expect, it } from "vitest";
import { buildLines, slugify, valueOf, type Form } from "../src/jobform.ts";

const form: Form = {
  source: "request",
  fields: [
    { key: "repo", label: "Site", type: "choice", required: true },
    { key: "feature", label: "What", type: "text", lines: 4, required: true },
    { key: "slug", label: "Branch", type: "slug", from: "feature", required: true },
    { key: "announce", label: "Announce", type: "include" },
    { key: "skip", label: "Skip", type: "choices", join: "," },
    { key: "fresh", label: "Fresh", type: "boolean" },
    { key: "checks", label: "Checks", type: "list" },
  ],
  rest: { conventions: "keep it small", announce: { file: "u.ts" } },
};

describe("job forms", () => {
  it("makes a branch name from a sentence", () => {
    expect(slugify("Change the banner's button to open /offers instead")).toBe("change-banners-button-open-offers");
    expect(slugify("")).toBe("");
  });

  it("says what is missing and makes no line", () => {
    const r = buildLines(form, { repo: "" });
    expect(r.lines).toEqual([]);
    expect(r.errors).toEqual(["Site: needed", "What: needed", "Branch: needed"]);
  });

  it("builds one line: the rest, the typed values, an include that is off dropped", () => {
    const r = buildLines(form, { repo: "/r", feature: "Add a hint over 100", skip: ["probes", "cwv"], fresh: false, checks: "one\n\n two " });
    expect(r.errors).toEqual([]);
    expect(r.lines).toEqual([
      { at: 0, source: "request", payload: { conventions: "keep it small", repo: "/r", feature: "Add a hint over 100", slug: "add-hint-over-100", skip: "probes,cwv", checks: ["one", "two"] } },
    ]);
    expect((buildLines(form, { repo: "/r", feature: "x y", announce: true }).lines[0] as { payload: { announce: unknown } }).payload.announce).toEqual({ file: "u.ts" });
  });

  it("makes one line per value of an each field", () => {
    const sites: Form = { source: "request", fields: [{ key: "site", label: "Sites", type: "choices", each: true, required: true }], rest: {} };
    expect(buildLines(sites, { site: ["bakery", "florist"] }).lines).toEqual([
      { at: 0, source: "request", payload: { site: "bakery" } },
      { at: 0, source: "request", payload: { site: "florist" } },
    ]);
    expect(buildLines(sites, { site: [] }).errors).toEqual(["Sites: needed"]);
  });

  it("a typed slug wins, made branch-safe", () => {
    expect(valueOf({ key: "slug", label: "", type: "slug", from: "f" }, { slug: "My Branch!", f: "other words" })).toBe("my-branch");
  });
});
