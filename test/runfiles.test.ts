// The run's own files: the studio's early read of shapes the engine parses.
import { describe, expect, it } from "vitest";
import { CONFINE_STARTER, GRANTS_STARTER, PEERS_STARTER, RUN_FILES, confineProblems, grantProblems, peerProblems } from "../src/runfiles.ts";

const json = (value: unknown) => JSON.stringify(value, null, 2);

describe("the starters", () => {
  it("each passes its own check, so a new file begins accepted", () => {
    expect(grantProblems(json(GRANTS_STARTER))).toEqual([]);
    expect(peerProblems(json(PEERS_STARTER))).toEqual([]);
    expect(confineProblems(json(CONFINE_STARTER))).toEqual([]);
  });

  it("every kind is listed once, with a blurb and a starter", () => {
    expect(RUN_FILES.map((f) => f.kind)).toEqual(["grants", "peers", "confine"]);
    for (const file of RUN_FILES) {
      expect(file.blurb.length).toBeGreaterThan(20);
      expect(file.problems(file.starter())).toEqual([]);
    }
  });
});

describe("the grants", () => {
  const withPerson = (person: Record<string, unknown>) => json({ version: 0, people: [{ id: "rev", answers: ["signoff"], ...person }] });

  it("wants version 0 and at least one person", () => {
    expect(grantProblems(json({ version: 1, people: [{ id: "a", answers: ["x"] }] }))).toContain('the file needs "version": 0');
    expect(grantProblems(json({ version: 0, people: [] }))).toContain("`people` is an array of at least one person");
  });

  it("refuses a field the engine does not know", () => {
    expect(grantProblems(json({ version: 0, people: [{ id: "a", answers: ["x"] }], owner: true })).join(" ")).toContain("unknown field 'owner'");
    expect(grantProblems(withPerson({ email: "a@b" })).join(" ")).toContain("unknown field 'email'");
  });

  it("holds the id to the engine's own rule", () => {
    expect(grantProblems(withPerson({ id: "Reviewer-A" })).join(" ")).toContain("not lowercase letters");
    expect(grantProblems(withPerson({ id: "owner" })).join(" ")).toContain("'owner' is the run's own token");
    expect(grantProblems(json({ version: 0, people: [{ id: "a", answers: ["x"] }, { id: "a", answers: ["y"] }] })).join(" ")).toContain("there twice");
  });

  it("wants each person to answer a neuron, and lists to be lists of strings", () => {
    expect(grantProblems(withPerson({ answers: [] })).join(" ")).toContain("answers no neuron");
    expect(grantProblems(withPerson({ roles: "reviewer" })).join(" ")).toContain("roles is an array of strings");
    expect(grantProblems(withPerson({ name: "" })).join(" ")).toContain("the name is 1 to 64 characters");
  });

  it("says plainly when the text is not JSON", () => {
    expect(grantProblems("{ nope")[0]).toContain("not JSON");
  });
});

describe("the peers", () => {
  const withPeer = (peer: Record<string, unknown>) =>
    json({ version: 0, peers: [{ name: "w1", address: "127.0.0.1:7700", token: "0123456789abcdef", ...peer }], placement: { review: "w1" } });

  it("wants a peer, an address and a token", () => {
    expect(peerProblems(withPeer({ address: "127.0.0.1" })).join(" ")).toContain("`address` is host:port");
    expect(peerProblems(withPeer({ token: "abc" })).join(" ")).toContain("`token` is 16 to 128 hex characters");
    expect(peerProblems(withPeer({ name: "9lives" })).join(" ")).toContain("name` is a name");
  });

  it("wants placement to name a peer that exists", () => {
    expect(peerProblems(json({ version: 0, peers: [{ name: "w1", address: "127.0.0.1:7700", token: "0123456789abcdef" }], placement: { review: "w2" } })).join(" ")).toContain(
      "which is not a peer",
    );
    expect(peerProblems(json({ version: 0, peers: [{ name: "w1", address: "127.0.0.1:7700", token: "0123456789abcdef" }] })).join(" ")).toContain("placement");
  });

  it("refuses two peers with one name", () => {
    const both = json({
      version: 0,
      peers: [
        { name: "w1", address: "127.0.0.1:7700", token: "0123456789abcdef" },
        { name: "w1", address: "127.0.0.1:7701", token: "0123456789abcdef" },
      ],
      placement: { review: "w1" },
    });
    expect(peerProblems(both).join(" ")).toContain("appears twice");
  });
});

describe("the confine", () => {
  it("wants absolute tool paths", () => {
    expect(confineProblems(json({ version: 0, tools: ["/bin", "usr/bin"] })).join(" ")).toContain("'usr/bin' is not an absolute path");
    expect(confineProblems(json({ version: 0, tools: "/bin" })).join(" ")).toContain("tools` is an array");
    expect(confineProblems(json({ version: 0, tools: ["/bin"], root: "/" })).join(" ")).toContain("unknown field 'root'");
  });
});
