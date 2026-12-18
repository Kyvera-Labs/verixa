/**
 * Benchmark regression gate. Pins each rule of
 * `infra/ci/compare-benchmark-baseline.ts`: within threshold passes, an
 * injected regression fails with a clear diff, a baseline operation cannot
 * silently disappear, malformed input exits 2, and the workflow runs against a
 * fresh database with an explicit trigger policy.
 */

import { promises as fs, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import { createOutputDirectory, REPO_ROOT, runBenchmarkGate } from "./helpers/ci-tooling.js";

const outputs: { directory: string; dispose(): void }[] = [];

afterAll(() => {
  for (const output of outputs) {
    output.dispose();
  }
});

const insertMetrics = { p50: 2, p95: 4, p99: 6, min: 1, max: 7 };
const findMetrics = { p50: 1, p95: 2, p99: 3, min: 0.5, max: 4 };

const BASELINE = {
  schemaVersion: 1,
  source: "fixture",
  tolerancePercent: 50,
  minDeltaMs: 2,
  operations: {
    "UserRepository.save (insert)": insertMetrics,
    "UserRepository.findById": findMetrics,
  },
};

function run(
  results: Array<{
    operation: string;
    p50: number;
    p95: number;
    p99: number;
    min: number;
    max: number;
  }>,
): unknown {
  return {
    schemaVersion: 1,
    generatedAt: "2026-12-18T00:00:00.000Z",
    runtime: { node: "v22.24.0", platform: "linux", arch: "x64" },
    iterations: 200,
    warmup: 20,
    results,
  };
}

function workspace(files: { baseline?: unknown; current?: unknown; rawBaseline?: string }): {
  readonly directory: string;
  readonly baseline: string;
  readonly current: string;
} {
  const output = createOutputDirectory();
  outputs.push(output);
  const baseline = join(output.directory, "benchmark-baseline.json");
  const current = join(output.directory, "current.json");
  if (files.rawBaseline !== undefined) {
    writeFileSync(baseline, files.rawBaseline, "utf8");
  } else if (files.baseline !== undefined) {
    writeFileSync(baseline, JSON.stringify(files.baseline), "utf8");
  }
  if (files.current !== undefined) {
    writeFileSync(current, JSON.stringify(files.current), "utf8");
  }
  return { directory: output.directory, baseline, current };
}

const SPAWNING_SUITE = { timeout: 30_000 };

describe("benchmark-gate check", SPAWNING_SUITE, () => {
  it("passes when p95 stays within the percentage tolerance and noise floor", () => {
    const files = workspace({
      baseline: BASELINE,
      current: run([
        { operation: "UserRepository.save (insert)", ...insertMetrics, p95: 5 },
        { operation: "UserRepository.findById", ...findMetrics, p95: 2.5 },
      ]),
    });

    const result = runBenchmarkGate([
      "check",
      "--baseline",
      files.baseline,
      "--current",
      files.current,
    ]);

    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      "| UserRepository.save (insert) | 4.00 | 6.00 | 5.00 | +25.0% | ok |",
    );
    expect(result.stdout).toContain(
      "| UserRepository.findById | 2.00 | 4.00 | 2.50 | +25.0% | ok |",
    );
  });

  it("fails with a clear diff when an injected p95 regression exceeds the threshold", () => {
    const files = workspace({
      baseline: BASELINE,
      current: run([
        { operation: "UserRepository.save (insert)", ...insertMetrics, p95: 6.5 },
        { operation: "UserRepository.findById", ...findMetrics, p95: 2.5 },
      ]),
    });

    const result = runBenchmarkGate([
      "check",
      "--baseline",
      files.baseline,
      "--current",
      files.current,
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      'operation "UserRepository.save (insert)" p95 took 6.5ms, over its limit of 6ms ' +
        "(baseline 4ms; 50% tolerance with a 2ms floor; +62.5% vs baseline)",
    );
    expect(result.stderr).not.toContain("UserRepository.findById");
    expect(result.stdout).toContain("| regressed |");
  });

  it("fails when a baseline operation is missing from the current run", () => {
    const files = workspace({
      baseline: BASELINE,
      current: run([{ operation: "UserRepository.save (insert)", ...insertMetrics }]),
    });

    const result = runBenchmarkGate([
      "check",
      "--baseline",
      files.baseline,
      "--current",
      files.current,
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      'operation "UserRepository.findById" has a baseline but was not measured',
    );
    expect(result.stdout).toContain("| missing |");
  });

  it("reports a new unbaselined operation without failing, so adding coverage is not blocked", () => {
    const files = workspace({
      baseline: BASELINE,
      current: run([
        { operation: "UserRepository.save (insert)", ...insertMetrics },
        { operation: "UserRepository.findById", ...findMetrics },
        { operation: "UserRepository.count", ...findMetrics },
      ]),
    });

    const result = runBenchmarkGate([
      "check",
      "--baseline",
      files.baseline,
      "--current",
      files.current,
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("| unbaselined |");
    expect(result.stdout).toContain('operation "UserRepository.count" has no baseline yet');
  });

  it("appends the diff table to the job summary and writes the JSON report", () => {
    const files = workspace({
      baseline: BASELINE,
      current: run([
        { operation: "UserRepository.save (insert)", ...insertMetrics, p95: 6.5 },
        { operation: "UserRepository.findById", ...findMetrics },
      ]),
    });
    const summary = join(files.directory, "summary.md");
    const report = join(files.directory, "reports", "benchmark-report.json");
    writeFileSync(summary, "earlier output\n", "utf8");

    const result = runBenchmarkGate([
      "check",
      "--baseline",
      files.baseline,
      "--current",
      files.current,
      "--summary",
      summary,
      "--report",
      report,
    ]);

    expect(result.exitCode).toBe(1);
    expect(readFileSync(summary, "utf8")).toContain("## Benchmark regression gate");
    const parsed = JSON.parse(readFileSync(report, "utf8")) as {
      passed: boolean;
      results: Array<{ operation: string; status: string; currentP95Ms: number }>;
    };
    expect(parsed.passed).toBe(false);
    expect(parsed.results).toContainEqual(
      expect.objectContaining({
        operation: "UserRepository.save (insert)",
        status: "regressed",
        currentP95Ms: 6.5,
      }),
    );
  });

  describe("unreadable input is an error (exit 2), never a pass", () => {
    it.each([
      ["is not JSON", "{ not json", "baseline file is not valid JSON"],
      [
        "has no schema version",
        JSON.stringify({ tolerancePercent: 10, operations: { x: insertMetrics } }),
        '"schemaVersion" must be 1',
      ],
      [
        "has a negative tolerance",
        JSON.stringify({
          schemaVersion: 1,
          tolerancePercent: -1,
          operations: { x: insertMetrics },
        }),
        '"tolerancePercent" must be a finite number >= 0',
      ],
      [
        "has no operations",
        JSON.stringify({ schemaVersion: 1, tolerancePercent: 10, operations: {} }),
        '"operations" must be an object with at least one operation',
      ],
    ])("baseline that %s", (_label, rawBaseline, message) => {
      const files = workspace({
        rawBaseline,
        current: run([{ operation: "x", ...insertMetrics }]),
      });

      const result = runBenchmarkGate([
        "check",
        "--baseline",
        files.baseline,
        "--current",
        files.current,
      ]);

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain(message);
    });

    it("missing baseline file", () => {
      const files = workspace({ current: run([{ operation: "x", ...insertMetrics }]) });

      const result = runBenchmarkGate([
        "check",
        "--baseline",
        files.baseline,
        "--current",
        files.current,
      ]);

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain("baseline file not found");
    });

    it("unknown subcommand", () => {
      const result = runBenchmarkGate(["verify"]);

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain('unknown subcommand "verify"');
    });
  });

  it("the committed baseline parses and accepts its own measurements", async () => {
    const baselineText = await fs.readFile(
      join(REPO_ROOT, "infra", "ci", "benchmark-baseline.json"),
      "utf8",
    );
    const baseline = JSON.parse(baselineText) as {
      operations: Record<
        string,
        { p50: number; p95: number; p99: number; min: number; max: number }
      >;
    };
    const current = run(
      Object.entries(baseline.operations).map(([operation, metrics]) => ({
        operation,
        ...metrics,
      })),
    );
    const files = workspace({ rawBaseline: baselineText, current });

    const result = runBenchmarkGate([
      "check",
      "--baseline",
      files.baseline,
      "--current",
      files.current,
    ]);

    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
  });
});

describe("benchmark-gate update", SPAWNING_SUITE, () => {
  it("writes a new baseline with explicit threshold provenance", () => {
    const files = workspace({
      current: run([
        { operation: "UserRepository.save (insert)", ...insertMetrics },
        { operation: "UserRepository.findById", ...findMetrics },
      ]),
    });

    const result = runBenchmarkGate([
      "update",
      "--current",
      files.current,
      "--baseline",
      files.baseline,
      "--tolerance-percent",
      "60",
      "--min-delta-ms",
      "3",
      "--source",
      "measured on fixture",
    ]);

    expect(result.exitCode).toBe(0);
    const written = JSON.parse(readFileSync(files.baseline, "utf8")) as {
      schemaVersion: number;
      source: string;
      tolerancePercent: number;
      minDeltaMs: number;
      operations: Record<string, unknown>;
    };
    expect(written.schemaVersion).toBe(1);
    expect(written.source).toBe("measured on fixture");
    expect(written.tolerancePercent).toBe(60);
    expect(written.minDeltaMs).toBe(3);
    expect(Object.keys(written.operations)).toEqual([
      "UserRepository.save (insert)",
      "UserRepository.findById",
    ]);
  });
});

describe("performance-gate workflow", () => {
  it("runs on schedule, dispatch, and the performance PR label against a fresh database", async () => {
    const workflowPath = join(REPO_ROOT, ".github", "workflows", "performance-gate.yml");
    const parsed = parseYaml(await fs.readFile(workflowPath, "utf8")) as {
      on: {
        schedule?: unknown;
        workflow_dispatch?: unknown;
        pull_request?: { types?: string[] };
      };
      permissions?: { contents?: string };
      jobs: Record<
        string,
        {
          if?: string;
          services?: { postgres?: { image?: string } };
          steps: Array<{ run?: string; uses?: string; if?: string }>;
        }
      >;
    };

    expect(parsed.on.schedule).toBeDefined();
    expect(parsed.on.workflow_dispatch).toBeDefined();
    expect(parsed.on.pull_request?.types).toEqual(expect.arrayContaining(["labeled"]));
    expect(parsed.permissions?.contents).toBe("read");

    const job = parsed.jobs["benchmark-gate"];
    expect(job?.if).toContain("performance");
    expect(job?.services?.postgres?.image).toBe("postgres:16-alpine");
    const runs = (job?.steps ?? []).map((step) => step.run ?? "").join("\n");
    expect(runs).toContain("pnpm db:migrate:deploy");
    expect(runs).toContain("pnpm db:benchmark");
    expect(runs).toContain("pnpm perf:benchmark-gate check");
    expect(runs).toContain("--baseline infra/ci/benchmark-baseline.json");
    expect(
      (job?.steps ?? []).some((step) => step.uses?.startsWith("actions/upload-artifact@")),
    ).toBe(true);
  });

  it("documents the baseline update process", async () => {
    const doc = await fs.readFile(
      join(REPO_ROOT, "docs", "performance", "performance-gate.md"),
      "utf8",
    );
    expect(doc).toContain("perf:benchmark-gate update");
    expect(doc).toContain("benchmark-baseline.json");
  });
});
