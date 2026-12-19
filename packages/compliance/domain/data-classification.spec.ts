import { describe, expect, it } from "vitest";

import { DATA_CLASSIFICATIONS, isDataClassification } from "./data-classification.js";

describe("data classification taxonomy", () => {
  it("defines the public, internal, sensitive and restricted levels", () => {
    expect(DATA_CLASSIFICATIONS).toEqual(["public", "internal", "sensitive", "restricted"]);
  });

  it.each(DATA_CLASSIFICATIONS)("accepts the %s classification", (value) => {
    expect(isDataClassification(value)).toBe(true);
  });

  it("rejects a value outside the taxonomy", () => {
    expect(isDataClassification("secret")).toBe(false);
  });
});
