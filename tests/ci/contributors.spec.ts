import { describe, expect, it } from "vitest";

import {
  addContributor,
  renderTable,
  TABLE_END,
  TABLE_START,
  typesFromLabels,
  updateReadme,
} from "../../scripts/update-contributors.mjs";

describe("contributor recognition", () => {
  it("maps recognition labels to types and ignores everything else", () => {
    expect(
      typesFromLabels([
        { name: "recognition:doc" },
        { name: "recognition:review" },
        { name: "recognition:nonsense" },
        { name: "bug" },
        "recognition:design",
      ]),
    ).toEqual(["design", "doc", "review"]);
  });

  it("adds a contributor and merges types on repeat recognition", () => {
    const once = addContributor({ contributors: [] }, "ada", ["doc"]);
    const twice = addContributor(once, "ada", ["review", "doc"]);
    expect(twice.contributors).toEqual([
      { login: "ada", name: "ada", contributions: ["doc", "review"] },
    ]);
  });

  it("renders non-code contributions distinctly", () => {
    const table = renderTable({
      contributors: [{ login: "ada", name: "ada", contributions: ["design", "review"] }],
    });
    expect(table).toContain("[@ada](https://github.com/ada) | Design, Review |");
  });

  it("rewrites only the marked README section", () => {
    const readme = `before\n${TABLE_START}\nstale\n${TABLE_END}\nafter\n`;
    const updated = updateReadme(readme, {
      contributors: [{ login: "ada", name: "ada", contributions: ["code"] }],
    });
    expect(updated.startsWith("before\n")).toBe(true);
    expect(updated.endsWith("after\n")).toBe(true);
    expect(updated).not.toContain("stale");
    expect(() => updateReadme("no markers", { contributors: [] })).toThrow(/markers/);
  });
});
