/**
 * Performance regression gate for the Issue 059 repository benchmark.
 *
 * ```
 * tsx infra/ci/compare-benchmark-baseline.ts check --baseline <file> --current <file>
 *                                                       [--summary <file>] [--report <file>]
 * tsx infra/ci/compare-benchmark-baseline.ts update --current <file> --baseline <file>
 *                                                       [--source <text>]
 *                                                       [--tolerance-percent <n>]
 *                                                       [--min-delta-ms <n>]
 * ```
 *
 * `check` compares each baseline operation's p95 against the current benchmark
 * artifact. An operation regresses when its p95 exceeds either the relative
 * tolerance or the absolute noise floor. It exits `0` when within budget, `1`
 * on a regression or a missing operation, and `2` when inputs are missing or
 * malformed. See `docs/performance/performance-gate.md`.
 */

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

/* ------------------------------------------------------------------ *
 * Contracts
 * ------------------------------------------------------------------ */

interface LatencyMetrics {
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly min: number;
  readonly max: number;
}

interface BenchmarkBaseline {
  readonly source: string | null;
  readonly tolerancePercent: number;
  readonly minDeltaMs: number;
  readonly operations: Readonly<Record<string, LatencyMetrics>>;
}

interface BenchmarkRun {
  readonly generatedAt: string | null;
  readonly results: Readonly<Record<string, LatencyMetrics>>;
}

type OperationStatus = "ok" | "regressed" | "missing" | "unbaselined";

interface OperationResult {
  readonly operation: string;
  readonly status: OperationStatus;
  readonly baselineP95Ms: number | null;
  readonly limitP95Ms: number | null;
  readonly currentP95Ms: number | null;
  readonly deltaPercent: number | null;
  readonly baselineP50Ms: number | null;
  readonly currentP50Ms: number | null;
  readonly baselineP99Ms: number | null;
  readonly currentP99Ms: number | null;
}

interface Evaluation {
  readonly tolerancePercent: number;
  readonly minDeltaMs: number;
  readonly baselineSource: string | null;
  readonly generatedAt: string | null;
  readonly passed: boolean;
  readonly results: readonly OperationResult[];
}

/** Bad input: arguments, baseline, or current results cannot be used. Exit 2. */
class BenchmarkGateInputError extends Error {}

const DEFAULT_TOLERANCE_PERCENT = 50;
const DEFAULT_MIN_DELTA_MS = 2;

/* ------------------------------------------------------------------ *
 * Parsing
 * ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonNegativeNumber(value: unknown, context: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new BenchmarkGateInputError(
      `${context} must be a finite number >= 0, found ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function positiveNumber(value: unknown, context: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new BenchmarkGateInputError(
      `${context} must be a finite number > 0, found ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function parseMetrics(raw: unknown, context: string): LatencyMetrics {
  if (!isRecord(raw)) {
    throw new BenchmarkGateInputError(`${context} must be an object`);
  }
  return {
    p50: nonNegativeNumber(raw["p50"], `${context}.p50`),
    p95: positiveNumber(raw["p95"], `${context}.p95`),
    p99: nonNegativeNumber(raw["p99"], `${context}.p99`),
    min: nonNegativeNumber(raw["min"], `${context}.min`),
    max: nonNegativeNumber(raw["max"], `${context}.max`),
  };
}

function parseBaseline(raw: unknown, source = "baseline"): BenchmarkBaseline {
  if (!isRecord(raw)) {
    throw new BenchmarkGateInputError(`${source}: expected a JSON object`);
  }
  if (raw["schemaVersion"] !== 1) {
    throw new BenchmarkGateInputError(
      `${source}: "schemaVersion" must be 1, found ${JSON.stringify(raw["schemaVersion"])}`,
    );
  }

  const tolerancePercent = nonNegativeNumber(
    raw["tolerancePercent"],
    `${source}: "tolerancePercent"`,
  );
  const minDeltaMs =
    raw["minDeltaMs"] === undefined
      ? 0
      : nonNegativeNumber(raw["minDeltaMs"], `${source}: "minDeltaMs"`);
  const rawOperations = raw["operations"];
  if (!isRecord(rawOperations) || Object.keys(rawOperations).length === 0) {
    throw new BenchmarkGateInputError(
      `${source}: "operations" must be an object with at least one operation`,
    );
  }

  const operations: Record<string, LatencyMetrics> = {};
  for (const [operation, metrics] of Object.entries(rawOperations)) {
    operations[operation] = parseMetrics(metrics, `${source}: operation "${operation}"`);
  }

  return {
    source: typeof raw["source"] === "string" && raw["source"].length > 0 ? raw["source"] : null,
    tolerancePercent,
    minDeltaMs,
    operations,
  };
}

function parseBenchmarkRun(raw: unknown, source = "current"): BenchmarkRun {
  if (!isRecord(raw)) {
    throw new BenchmarkGateInputError(`${source}: expected a JSON object`);
  }
  if (raw["schemaVersion"] !== 1) {
    throw new BenchmarkGateInputError(
      `${source}: "schemaVersion" must be 1, found ${JSON.stringify(raw["schemaVersion"])}`,
    );
  }
  const rawResults = raw["results"];
  if (!Array.isArray(rawResults) || rawResults.length === 0) {
    throw new BenchmarkGateInputError(`${source}: "results" must be a non-empty array`);
  }

  const results: Record<string, LatencyMetrics> = {};
  for (const [index, entry] of rawResults.entries()) {
    if (!isRecord(entry) || typeof entry["operation"] !== "string" || entry["operation"] === "") {
      throw new BenchmarkGateInputError(
        `${source}: results[${String(index)}] must have a non-empty "operation" string`,
      );
    }
    const operation = entry["operation"];
    if (Object.hasOwn(results, operation)) {
      throw new BenchmarkGateInputError(`${source}: duplicate operation "${operation}"`);
    }
    results[operation] = parseMetrics(entry, `${source}: operation "${operation}"`);
  }

  return {
    generatedAt:
      typeof raw["generatedAt"] === "string" && raw["generatedAt"].length > 0
        ? raw["generatedAt"]
        : null,
    results,
  };
}

function readJson(file: string, what: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new BenchmarkGateInputError(`${what} file not found: ${file}`);
    }
    throw error;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new BenchmarkGateInputError(
      `${what} file is not valid JSON: ${file} (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

/* ------------------------------------------------------------------ *
 * Evaluation
 * ------------------------------------------------------------------ */

function round(value: number, places = 2): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/**
 * Computes the largest p95 the current run may report for an operation.
 *
 * The floor (`minDeltaMs`) keeps sub-millisecond jitter on shared runners
 * from failing the gate; the percentage handles meaningful regressions on
 * slower operations.
 */
function p95Limit(baselineP95Ms: number, tolerancePercent: number, minDeltaMs: number): number {
  const toleranceLimit = baselineP95Ms * (1 + tolerancePercent / 100);
  return Math.max(toleranceLimit, baselineP95Ms + minDeltaMs);
}

function evaluate(baseline: BenchmarkBaseline, run: BenchmarkRun): Evaluation {
  const results: OperationResult[] = [];

  for (const [operation, base] of Object.entries(baseline.operations)) {
    const current = run.results[operation];
    const limit = p95Limit(base.p95, baseline.tolerancePercent, baseline.minDeltaMs);
    if (current === undefined) {
      results.push({
        operation,
        status: "missing",
        baselineP95Ms: round(base.p95),
        limitP95Ms: round(limit),
        currentP95Ms: null,
        deltaPercent: null,
        baselineP50Ms: round(base.p50),
        currentP50Ms: null,
        baselineP99Ms: round(base.p99),
        currentP99Ms: null,
      });
      continue;
    }

    results.push({
      operation,
      status: current.p95 > limit ? "regressed" : "ok",
      baselineP95Ms: round(base.p95),
      limitP95Ms: round(limit),
      currentP95Ms: round(current.p95),
      deltaPercent: round(((current.p95 - base.p95) / base.p95) * 100, 1),
      baselineP50Ms: round(base.p50),
      currentP50Ms: round(current.p50),
      baselineP99Ms: round(base.p99),
      currentP99Ms: round(current.p99),
    });
  }

  for (const [operation, current] of Object.entries(run.results)) {
    if (Object.hasOwn(baseline.operations, operation)) {
      continue;
    }
    results.push({
      operation,
      status: "unbaselined",
      baselineP95Ms: null,
      limitP95Ms: null,
      currentP95Ms: round(current.p95),
      deltaPercent: null,
      baselineP50Ms: null,
      currentP50Ms: round(current.p50),
      baselineP99Ms: null,
      currentP99Ms: round(current.p99),
    });
  }

  return {
    tolerancePercent: baseline.tolerancePercent,
    minDeltaMs: baseline.minDeltaMs,
    baselineSource: baseline.source,
    generatedAt: run.generatedAt,
    passed: results.every((result) => result.status === "ok" || result.status === "unbaselined"),
    results,
  };
}

function formatDelta(deltaPercent: number | null): string {
  if (deltaPercent === null) {
    return "—";
  }
  const sign = deltaPercent > 0 ? "+" : "";
  return `${sign}${deltaPercent.toFixed(1)}%`;
}

function renderMarkdown(evaluation: Evaluation): string {
  const lines: string[] = ["## Benchmark regression gate", ""];
  if (evaluation.baselineSource !== null) {
    lines.push(`Baseline source: ${evaluation.baselineSource}`, "");
  }
  if (evaluation.generatedAt !== null) {
    lines.push(`Measured at: ${evaluation.generatedAt}`, "");
  }
  lines.push(
    "| Operation | Baseline p95 (ms) | Limit p95 (ms) | Current p95 (ms) | Change | Status |",
    "| --- | ---: | ---: | ---: | ---: | --- |",
  );
  for (const result of evaluation.results) {
    lines.push(
      `| ${result.operation} | ${result.baselineP95Ms === null ? "—" : result.baselineP95Ms.toFixed(2)} | ` +
        `${result.limitP95Ms === null ? "—" : result.limitP95Ms.toFixed(2)} | ` +
        `${result.currentP95Ms === null ? "—" : result.currentP95Ms.toFixed(2)} | ` +
        `${formatDelta(result.deltaPercent)} | ${result.status} |`,
    );
  }
  lines.push(
    "",
    `Threshold: p95 > max(baseline × ${(1 + evaluation.tolerancePercent / 100).toFixed(2)}, baseline + ${String(evaluation.minDeltaMs)} ms).`,
  );
  return `${lines.join("\n")}\n`;
}

function failureMessages(evaluation: Evaluation): string[] {
  const messages: string[] = [];
  for (const result of evaluation.results) {
    if (result.status === "regressed") {
      messages.push(
        `operation "${result.operation}" p95 took ${String(result.currentP95Ms)}ms, over its limit of ` +
          `${String(result.limitP95Ms)}ms (baseline ${String(result.baselineP95Ms)}ms; ` +
          `${String(evaluation.tolerancePercent)}% tolerance with a ${String(evaluation.minDeltaMs)}ms floor; ` +
          `${formatDelta(result.deltaPercent)} vs baseline)`,
      );
    } else if (result.status === "missing") {
      messages.push(
        `operation "${result.operation}" has a baseline but was not measured. Run the benchmark and ` +
          "update the results instead of silently dropping an operation from the gate.",
      );
    }
  }
  return messages;
}

/* ------------------------------------------------------------------ *
 * CLI
 * ------------------------------------------------------------------ */

function requireFlag(argv: readonly string[], name: string): string {
  const value = flag(argv, name);
  if (value === undefined || value === "") {
    throw new BenchmarkGateInputError(`missing required flag ${name}`);
  }
  return value;
}

function flag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  return argv[index + 1];
}

function numericFlag(argv: readonly string[], name: string): number | undefined {
  const raw = flag(argv, name);
  if (raw === undefined) {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new BenchmarkGateInputError(`${name} must be a number >= 0, got ${JSON.stringify(raw)}`);
  }
  return value;
}

function check(argv: readonly string[]): number {
  const baselineFile = path.resolve(requireFlag(argv, "--baseline"));
  const currentFile = path.resolve(requireFlag(argv, "--current"));
  const summaryFile = flag(argv, "--summary");
  const reportFile = flag(argv, "--report");

  const baseline = parseBaseline(readJson(baselineFile, "baseline"), baselineFile);
  const run = parseBenchmarkRun(readJson(currentFile, "current"), currentFile);
  const evaluation = evaluate(baseline, run);
  const markdown = renderMarkdown(evaluation);

  process.stdout.write(markdown);
  if (summaryFile !== undefined && summaryFile !== "") {
    appendFileSync(summaryFile, `${markdown}\n`, "utf8");
  }
  if (reportFile !== undefined && reportFile !== "") {
    const resolved = path.resolve(reportFile);
    mkdirSync(path.dirname(resolved), { recursive: true });
    writeFileSync(resolved, `${JSON.stringify(evaluation, null, 2)}\n`, "utf8");
  }

  for (const result of evaluation.results) {
    if (result.status === "unbaselined") {
      process.stdout.write(
        `benchmark-gate: operation "${result.operation}" has no baseline yet; add it once its p95 is known\n`,
      );
    }
  }

  const failures = failureMessages(evaluation);
  for (const message of failures) {
    process.stderr.write(`benchmark-gate: ${message}\n`);
  }
  return failures.length === 0 ? 0 : 1;
}

function update(argv: readonly string[]): number {
  const currentFile = path.resolve(requireFlag(argv, "--current"));
  const baselineFile = path.resolve(requireFlag(argv, "--baseline"));

  let existingTolerance = DEFAULT_TOLERANCE_PERCENT;
  let existingMinDelta = DEFAULT_MIN_DELTA_MS;
  try {
    const existing = parseBaseline(readJson(baselineFile, "baseline"), baselineFile);
    existingTolerance = existing.tolerancePercent;
    existingMinDelta = existing.minDeltaMs;
  } catch (error) {
    if (!(error instanceof BenchmarkGateInputError) || !error.message.includes("file not found")) {
      throw error;
    }
  }

  const run = parseBenchmarkRun(readJson(currentFile, "current"), currentFile);
  const tolerancePercent = numericFlag(argv, "--tolerance-percent") ?? existingTolerance;
  const minDeltaMs = numericFlag(argv, "--min-delta-ms") ?? existingMinDelta;
  const source = flag(argv, "--source");

  const operations: Record<string, LatencyMetrics> = {};
  for (const [operation, metrics] of Object.entries(run.results)) {
    operations[operation] = {
      p50: round(metrics.p50, 3),
      p95: round(metrics.p95, 3),
      p99: round(metrics.p99, 3),
      min: round(metrics.min, 3),
      max: round(metrics.max, 3),
    };
  }

  const baseline = {
    schemaVersion: 1,
    description:
      "p95 latency baseline for `pnpm db:benchmark`, enforced by `pnpm perf:benchmark-gate check` in .github/workflows/performance-gate.yml. Update process: docs/performance/performance-gate.md.",
    source:
      source ??
      `Recorded from benchmark run${run.generatedAt === null ? "" : ` at ${run.generatedAt}`}. Update the source note with hardware and database details before committing.`,
    tolerancePercent,
    minDeltaMs,
    operations,
  };

  mkdirSync(path.dirname(baselineFile), { recursive: true });
  writeFileSync(baselineFile, `${JSON.stringify(baseline, null, 2)}\n`, "utf8");
  process.stdout.write(
    `benchmark-gate: wrote baseline ${baselineFile} with ${String(Object.keys(operations).length)} operations ` +
      `(tolerance ${String(tolerancePercent)}%, floor ${String(minDeltaMs)}ms)\n`,
  );
  return 0;
}

function run(argv: readonly string[]): number {
  const [subcommand, ...rest] = argv;
  switch (subcommand) {
    case "check":
      return check(rest);
    case "update":
      return update(rest);
    default:
      throw new BenchmarkGateInputError(
        `unknown subcommand ${JSON.stringify(subcommand)}; expected "check" or "update"`,
      );
  }
}

try {
  process.exitCode = run(process.argv.slice(2));
} catch (error) {
  if (error instanceof BenchmarkGateInputError) {
    process.stderr.write(`benchmark-gate: ${error.message}\n`);
    process.exitCode = 2;
  } else {
    throw error;
  }
}
