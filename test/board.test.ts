import { describe, expect, it } from "vitest";
import { forestOf, groupOf, H, openTab, place, snapFor, tabsOf, W } from "../src/board.ts";

const link = (s: string) => ({ from: s.split(">")[0], to: s.split(">")[1] });
const yes = () => true;

describe("seating the pieces", () => {
  it("seats a chain end to end, in the order of its links", () => {
    const f = forestOf(["c", "in", "b"], ["b>c", "in>b"].map(link));
    expect(f.roots).toEqual(["in"]);
    const p = place(f, {});
    expect(["in", "b", "c"].map((id) => [p.get(id)!.x, p.get(id)!.y])).toEqual([[0, 0], [W, 0], [2 * W, 0]]);
    expect(f.cords).toEqual([]);
  });

  it("stretches a piece over everything it feeds", () => {
    const f = forestOf(["in", "a", "b", "c"], ["in>a", "in>b", "a>c"].map(link));
    const p = place(f, {});
    expect(p.get("in")!.h).toBe(2 * H);
    expect(p.get("b")!.y).toBe(H);
    expect(tabsOf(f, "in")).toEqual([36, 36 + H]);
  });

  it("draws a join, a loop and a self link as cords, and seats every neuron once", () => {
    const f = forestOf(["in", "a", "b", "c"], ["in>a", "in>b", "a>c", "b>c", "c>a", "c>c"].map(link));
    expect(f.cords).toEqual([3, 4, 5]);
    expect([...place(f, {}).keys()].sort()).toEqual(["a", "b", "c", "in"]);
  });

  it("seats a loop nothing feeds, and leaves out a link to a neuron that is gone", () => {
    const f = forestOf(["a", "b"], ["a>b", "b>a", "a>gone"].map(link));
    expect(f.roots).toEqual(["a"]);
    expect(f.cords).toEqual([1]);
  });

  it("puts a cluster nobody placed below the ones somebody did", () => {
    const f = forestOf(["a", "b"], []);
    const p = place(f, { a: [50, 40] });
    expect(p.get("a")).toMatchObject({ x: 50, y: 40 });
    expect(p.get("b")!.y).toBeGreaterThanOrEqual(40 + H);
  });
});

describe("snapping", () => {
  const f = forestOf(["in", "a", "x", "y"], ["in>a", "x>y"].map(link));
  const p = place(f, { in: [0, 0], x: [0, 400] });

  it("clicks a piece into the open tab it is dropped beside", () => {
    const [tx, ty] = openTab(f, p, "a");
    expect(snapFor(f, p, "x", [tx + 10, ty - 36 - 400 - 5], yes)).toMatchObject({ from: "a", to: "x" });
  });

  it("clicks a group's own tab into a loose piece", () => {
    // `in` and `a` brought to the left of `x`.
    expect(snapFor(f, p, "in", [-2 * W + 6, 400], yes)).toMatchObject({ from: "a", to: "x" });
  });

  it("does nothing out of reach, never snaps a group to itself, and gives a source no socket", () => {
    expect(snapFor(f, p, "x", [900, 900], yes)).toBeNull();
    const [tx, ty] = openTab(f, p, "a");
    expect(snapFor(f, p, "x", [tx, ty - 36 - 400], (id) => id !== "x")).toBeNull();
    expect(groupOf(f, "x")).toEqual(["x", "y"]);
  });

  it("finds its old seat again when it is barely moved", () => {
    expect(snapFor(f, p, "a", [8, 8], yes)).toMatchObject({ from: "in", to: "a" });
  });
});
