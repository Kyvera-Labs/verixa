import { Rate, Trend } from "k6/metrics";

/**
 * Shared configuration and reporting helpers for the k6 load scenarios.
 *
 * Every scenario uses an open model (`constant-arrival-rate`): the operator
 * chooses requests per second and k6 adds VUs as needed. A closed model (a
 * fixed number of VUs) slows down when the API slows down, which hides the
 * overload behavior a load test exists to expose.
 *
 * Rejected alternatives:
 * - Hardcoded target hosts: the same scripts have to run against local Compose,
 *   CI smoke targets, and staging without edits.
 * - Ramping VUs: the quantity under test is request rate, not VU count. A VU
 *   ramp produces a different request rate depending on how fast the API is.
 */

const DEFAULT_TARGET_RPS = 1;
const DEFAULT_DURATION = "30s";
const DEFAULT_PRE_ALLOCATED_VUS = 5;
const DEFAULT_MAX_VUS = 50;
const DEFAULT_HTTP_TIMEOUT = "30s";
const SUMMARY_TREND_STATS = ["min", "avg", "med", "p(50)", "p(95)", "p(99)", "max"];

function envValue(name) {
  const raw = __ENV[name];
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

function readDuration(name, fallback) {
  const value = envValue(name) || fallback;
  if (!/^(?:\d+(?:ms|s|m|h))+$/.test(value)) {
    throw new Error(`${name} must be a k6 duration such as "30s" or "2m", received "${value}".`);
  }
  return value;
}

function readPositiveInteger(name, fallback) {
  const raw = envValue(name);
  if (raw === undefined) {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, received "${raw}".`);
  }
  return value;
}

function readOptionalPositiveNumber(name) {
  const raw = envValue(name);
  if (raw === undefined) {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number, received "${raw}".`);
  }
  return value;
}

function readOptionalRate(name) {
  const raw = envValue(name);
  if (raw === undefined) {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${name} must be between 0 and 1, received "${raw}".`);
  }
  return value;
}

export function requiredEnv(name, hint) {
  const value = envValue(name);
  if (value === undefined) {
    const suffix = hint === undefined ? "" : ` ${hint}`;
    throw new Error(`${name} is required.${suffix}`);
  }
  return value;
}

/** Normalized target origin/base path; there is deliberately no default host. */
export function targetUrl() {
  const raw = envValue("TARGET_URL");
  if (raw === undefined) {
    throw new Error(
      "TARGET_URL is required. Set it to the API origin or base path before running k6.",
    );
  }
  const normalized = raw.replace(/\/+$/, "");
  if (!/^https?:\/\/[^/?#\s]+(?:\/[^?#\s]*)?$/i.test(normalized)) {
    throw new Error(`TARGET_URL must be an absolute http:// or https:// URL, received "${raw}".`);
  }
  return normalized;
}

export function joinUrl(baseUrl, path) {
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${baseUrl}${suffix}`;
}

export function requestParams(headers) {
  const mergedHeaders = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (headers !== undefined) {
    for (const name of Object.keys(headers)) {
      mergedHeaders[name] = headers[name];
    }
  }
  return {
    headers: mergedHeaders,
    timeout: readDuration("HTTP_TIMEOUT", DEFAULT_HTTP_TIMEOUT),
  };
}

export function statusCodeFromEnv(name, fallback) {
  const raw = envValue(name);
  if (raw === undefined) {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 100 || value > 599) {
    throw new Error(`${name} must be an HTTP status code between 100 and 599, received "${raw}".`);
  }
  return value;
}

export function jsonPayloadFromEnv(name, fallback) {
  const raw = envValue(name);
  if (raw === undefined) {
    return fallback;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${name} must be valid JSON.`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${name} must be a JSON object.`);
  }
  return parsed;
}

export function parseJsonResponse(response) {
  try {
    return response.json();
  } catch {
    return null;
  }
}

export function createScenarioMetrics() {
  return {
    latency: new Trend("scenario_latency_ms", true),
    errorRate: new Rate("scenario_error_rate"),
  };
}

export function recordRequest(metrics, response, expectedStatus) {
  metrics.latency.add(response.timings.duration);
  const ok = response.status === expectedStatus;
  metrics.errorRate.add(ok ? 0 : 1);
  return ok;
}

export function buildScenarioOptions(scenarioName) {
  const rate = readPositiveInteger("TARGET_RPS", DEFAULT_TARGET_RPS);
  const duration = readDuration("DURATION", DEFAULT_DURATION);
  const preAllocatedVUs = readPositiveInteger(
    "PRE_ALLOCATED_VUS",
    Math.max(DEFAULT_PRE_ALLOCATED_VUS, rate * 2),
  );
  const maxVUs = readPositiveInteger("MAX_VUS", Math.max(DEFAULT_MAX_VUS, preAllocatedVUs * 2));
  if (maxVUs < preAllocatedVUs) {
    throw new Error(
      `MAX_VUS (${maxVUs}) must be greater than or equal to PRE_ALLOCATED_VUS (${preAllocatedVUs}).`,
    );
  }

  const thresholds = {};
  const latencyThresholds = [];
  const latencyThresholdEnv = [
    ["p(50)", "P50_THRESHOLD_MS"],
    ["p(95)", "P95_THRESHOLD_MS"],
    ["p(99)", "P99_THRESHOLD_MS"],
  ];
  for (const [percentile, envName] of latencyThresholdEnv) {
    const limit = readOptionalPositiveNumber(envName);
    if (limit !== undefined) {
      latencyThresholds.push(`${percentile}<${limit}`);
    }
  }
  if (latencyThresholds.length > 0) {
    thresholds.scenario_latency_ms = latencyThresholds;
  }
  const errorRateLimit = readOptionalRate("ERROR_RATE_THRESHOLD");
  if (errorRateLimit !== undefined) {
    thresholds.scenario_error_rate = [`rate<${errorRateLimit}`];
  }

  return {
    scenarios: {
      [scenarioName]: {
        executor: "constant-arrival-rate",
        rate,
        timeUnit: "1s",
        duration,
        preAllocatedVUs,
        maxVUs,
        gracefulStop: "10s",
        tags: { scenario: scenarioName },
      },
    },
    summaryTrendStats: SUMMARY_TREND_STATS,
    thresholds,
  };
}

function formatMilliseconds(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "n/a";
  }
  return `${value.toFixed(2)}ms`;
}

export function createSummaryHandler(scenarioName) {
  return (data) => {
    const latency =
      data.metrics.scenario_latency_ms && data.metrics.scenario_latency_ms.values
        ? data.metrics.scenario_latency_ms.values
        : {};
    const errors =
      data.metrics.scenario_error_rate && data.metrics.scenario_error_rate.values
        ? data.metrics.scenario_error_rate.values
        : {};
    const requests =
      data.metrics.http_reqs && data.metrics.http_reqs.values ? data.metrics.http_reqs.values : {};
    const p50 = latency["p(50)"] !== undefined ? latency["p(50)"] : latency.med;
    const errorRate = typeof errors.rate === "number" ? errors.rate : 0;
    const requestCount = typeof requests.count === "number" ? requests.count : 0;
    const lines = [
      `load test summary: ${scenarioName}`,
      `  requests: ${requestCount}`,
      `  latency p50: ${formatMilliseconds(p50)}`,
      `  latency p95: ${formatMilliseconds(latency["p(95)"])}`,
      `  latency p99: ${formatMilliseconds(latency["p(99)"])}`,
      `  error rate: ${(errorRate * 100).toFixed(2)}%`,
    ];
    return { stdout: `${lines.join("\n")}\n` };
  };
}
