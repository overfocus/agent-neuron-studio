// A field that is a string or an object (a composed neuron's `network`), against a made-up schema.
import { describe, expect, it } from "vitest";
import { blankOf, emptyValue, fits, neuronKinds } from "../src/schema.ts";

const schema = {
  $defs: {
    literal: { type: "string" },
    neuron: {
      oneOf: [
        {
          required: ["id", "network"],
          properties: {
            id: { type: "string" },
            network: {
              description: "a file, or a team",
              oneOf: [
                { $ref: "#/$defs/literal" },
                {
                  type: "object",
                  required: ["helpers", "most"],
                  properties: { helpers: { $ref: "#/$defs/literal" }, most: { type: "integer", minimum: 1, maximum: 1000 } },
                },
              ],
            },
          },
        },
      ],
    },
  },
};

describe("a field that is a string or an object", () => {
  const kinds = neuronKinds(schema);
  const field = kinds[0].fields.find((f) => f.key === "network")!;

  it("is kept, with the object's own fields", () => {
    expect(kinds[0].kind).toBe("network");
    expect(field.type).toBe("string-or-object");
    expect(field.description).toBe("a file, or a team");
    expect(field.fields!.map((f) => [f.key, f.type, f.required])).toEqual([
      ["helpers", "string", true],
      ["most", "integer", true],
    ]);
  });

  it("starts as an empty string and takes either form", () => {
    expect(blankOf(kinds, "network", "x")).toEqual({ id: "x", network: "" });
    expect(emptyValue(field)).toBe("");
    expect(fits(field, "inner.network.json")).toBe(true);
    expect(fits(field, { helpers: "helpers.json", most: 3 })).toBe(true);
    expect(fits(field, 3)).toBe(false);
    expect(fits(field, ["a"])).toBe(false);
  });
});
