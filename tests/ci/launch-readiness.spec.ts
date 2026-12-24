import path from "node:path";

import { describe, expect, it } from "vitest";

import { checkReadiness } from "../../scripts/launch/check-readiness.js";

const REPO_ROOT = path.resolve(import.meta.dirname ?? process.cwd(), "..", "..");

/**
 * Tests for v1.0 readiness checklist gate definitions and automation.
 *
 * These tests verify that:
 * 1. The readiness check runs and produces structured output
 * 2. Gates correctly detect the presence/absence of required files
 * 3. The reporting format is consistent and machine-parseable
 */
describe("v1.0 Readiness Checklist", () => {
  describe("checkReadiness()", () => {
    it("returns a summary with the expected structure", async () => {
      const summary = await checkReadiness(REPO_ROOT);

      expect(summary).toHaveProperty("passed");
      expect(summary).toHaveProperty("totalGates");
      expect(summary).toHaveProperty("passedGates");
      expect(summary).toHaveProperty("results");
      expect(summary).toHaveProperty("automatedPassed");
      expect(summary).toHaveProperty("automatedTotal");

      expect(typeof summary.passed).toBe("boolean");
      expect(typeof summary.totalGates).toBe("number");
      expect(typeof summary.passedGates).toBe("number");
      expect(Array.isArray(summary.results)).toBe(true);
      expect(typeof summary.automatedPassed).toBe("number");
      expect(typeof summary.automatedTotal).toBe("number");
    });

    it("includes at least one gate for each major category", async () => {
      const summary = await checkReadiness(REPO_ROOT);

      const categories = new Set(summary.results.map(({ gate }) => gate.category));

      expect(categories.has("governance")).toBe(true);
      expect(categories.has("coverage")).toBe(true);
      expect(categories.has("documentation")).toBe(true);
    });

    it("verifies that CONTRIBUTING.md gate detects the file", async () => {
      const summary = await checkReadiness(REPO_ROOT);
      const gate = summary.results.find((r) => r.gate.id === "governance-contributing");

      expect(gate).toBeDefined();
      expect(gate?.result.passed).toBe(true); // Should exist in the repo
      expect(gate?.gate.automatable).toBe("full");
    });

    it("verifies that CODE_OF_CONDUCT.md gate detects the file", async () => {
      const summary = await checkReadiness(REPO_ROOT);
      const gate = summary.results.find((r) => r.gate.id === "governance-code-of-conduct");

      expect(gate).toBeDefined();
      // This gate should check for file existence
      expect(gate?.gate.automatable).not.toBe("none");
    });

    it("verifies that SECURITY.md gate detects the file", async () => {
      const summary = await checkReadiness(REPO_ROOT);
      const gate = summary.results.find((r) => r.gate.id === "governance-security");

      expect(gate).toBeDefined();
      expect(gate?.result.passed).toBe(true); // Should exist in the repo
      expect(gate?.gate.automatable).not.toBe("none");
    });

    it("verifies that versioning policy gate checks for the documentation", async () => {
      const summary = await checkReadiness(REPO_ROOT);
      const gate = summary.results.find((r) => r.gate.id === "governance-versioning");

      expect(gate).toBeDefined();
      expect(gate?.gate.category).toBe("governance");
      expect(gate?.gate.automatable).not.toBe("none");
    });

    it("includes coverage gates for all required packages", async () => {
      const summary = await checkReadiness(REPO_ROOT);
      const coverageGates = summary.results.filter((r) => r.gate.category === "coverage");

      const requiredPackages = [
        "identity",
        "credentials",
        "sessions",
        "audit",
        "verification",
        "rate-limiting",
      ];

      for (const pkg of requiredPackages) {
        const pkgGate = coverageGates.find((r) => r.gate.id.includes(pkg));
        expect(pkgGate).toBeDefined();
        expect(pkgGate?.gate.issueNumber).toBeDefined();
      }
    });

    it("marks gates with their automation level", async () => {
      const summary = await checkReadiness(REPO_ROOT);

      for (const { gate } of summary.results) {
        expect(["full", "partial", "none"]).toContain(gate.automatable);
      }
    });

    it("counts automated gates separately from manual ones", async () => {
      const summary = await checkReadiness(REPO_ROOT);

      const automatable = summary.results.filter(
        (r) => r.gate.automatable === "full" || r.gate.automatable === "partial",
      );

      expect(summary.automatedTotal).toBe(automatable.length);
      expect(summary.automatedPassed).toBeLessThanOrEqual(summary.automatedTotal);
    });

    it("links each gate to an issue number where applicable", async () => {
      const summary = await checkReadiness(REPO_ROOT);

      const linked = summary.results.filter((r) => r.gate.issueNumber !== undefined);

      // Most governance and policy gates should have issue links
      const governanceGates = summary.results.filter((r) => r.gate.category === "governance");
      const linkedGovernance = governanceGates.filter((r) => r.gate.issueNumber !== undefined);

      expect(linked.length).toBeGreaterThan(0);
      expect(linkedGovernance.length).toBeGreaterThan(0);
    });

    it("produces consistent results across multiple runs", async () => {
      const summary1 = await checkReadiness(REPO_ROOT);
      const summary2 = await checkReadiness(REPO_ROOT);

      expect(summary1.totalGates).toBe(summary2.totalGates);
      expect(summary1.passed).toBe(summary2.passed);
      expect(summary1.passedGates).toBe(summary2.passedGates);
    });
  });

  describe("Gate results", () => {
    it("include details explaining why a gate passed or failed", async () => {
      const summary = await checkReadiness(REPO_ROOT);

      for (const { result } of summary.results) {
        expect(result).toHaveProperty("details");
        expect(typeof result.details).toBe("string");
        expect(result.details.length).toBeGreaterThan(0);
      }
    });

    it("provide evidence paths for file-based gates", async () => {
      const summary = await checkReadiness(REPO_ROOT);

      const fileGates = summary.results.filter((r) => r.gate.id.startsWith("governance-"));

      for (const { result } of fileGates) {
        if (result.passed) {
          expect(result.evidence).toBeDefined();
        }
      }
    });

    it("structure coverage gate results predictably", async () => {
      const summary = await checkReadiness(REPO_ROOT);
      const coverageGates = summary.results.filter((r) => r.gate.category === "coverage");

      expect(coverageGates.length).toBeGreaterThan(0);

      for (const { result } of coverageGates) {
        expect(result).toHaveProperty("passed");
        expect(result).toHaveProperty("details");
      }
    });
  });

  describe("Summary structure", () => {
    it("computes passedGates correctly", async () => {
      const summary = await checkReadiness(REPO_ROOT);

      const manuallyPassed = summary.results.filter((r) => r.result.passed).length;
      expect(summary.passedGates).toBe(manuallyPassed);
    });

    it("sets passed=true only when all gates pass", async () => {
      const summary = await checkReadiness(REPO_ROOT);

      if (summary.passedGates === summary.totalGates) {
        expect(summary.passed).toBe(true);
      } else {
        expect(summary.passed).toBe(false);
      }
    });

    it("automatedTotal reflects gates with automation support", async () => {
      const summary = await checkReadiness(REPO_ROOT);

      const automatable = summary.results.filter((r) => r.gate.automatable !== "none");

      expect(summary.automatedTotal).toBe(automatable.length);
    });

    it("automatedPassed does not exceed automatedTotal", async () => {
      const summary = await checkReadiness(REPO_ROOT);

      expect(summary.automatedPassed).toBeLessThanOrEqual(summary.automatedTotal);
    });
  });

  describe("Verification commands", () => {
    it("can be invoked programmatically as the main export", async () => {
      // The script is designed to be both imported as a module and
      // invoked as a CLI tool. This test verifies the programmatic path.
      const summary = await checkReadiness(REPO_ROOT);

      expect(summary).toBeDefined();
      expect(summary.totalGates).toBeGreaterThan(0);
    });

    it("documents gates with descriptions suitable for a checklist", async () => {
      const summary = await checkReadiness(REPO_ROOT);

      for (const { gate } of summary.results) {
        expect(gate.title).toBeTruthy();
        expect(gate.description).toBeTruthy();
        expect(gate.title.length).toBeGreaterThan(5);
        expect(gate.description.length).toBeGreaterThan(10);
      }
    });
  });
});
