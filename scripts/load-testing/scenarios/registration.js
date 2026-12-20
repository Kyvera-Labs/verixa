import { check } from "k6";
import http from "k6/http";

import {
  buildScenarioOptions,
  createScenarioMetrics,
  createSummaryHandler,
  joinUrl,
  parseJsonResponse,
  requestParams,
  targetUrl,
} from "../k6.config.js";

const BASE_URL = targetUrl();
const PASSWORD = __ENV.REGISTRATION_PASSWORD || "load-test-only-password";
const rawRunId = __ENV.RUN_ID || String(Date.now());
const RUN_ID = rawRunId.replace(/[^a-zA-Z0-9]/g, "") || String(Date.now());
const EXPECTED_STATUS = 201;
const metrics = createScenarioMetrics();

export const options = buildScenarioOptions("registration");

function nextEmail() {
  return `load-${RUN_ID}-${__VU}-${__ITER}@example.com`;
}

export default function () {
  const response = http.post(
    joinUrl(BASE_URL, "/auth/register"),
    JSON.stringify({
      email: nextEmail(),
      displayName: `Load Test ${__VU}-${__ITER}`,
      password: PASSWORD,
    }),
    requestParams(),
  );
  metrics.latency.add(response.timings.duration);

  const statusOk = response.status === EXPECTED_STATUS;
  const body = statusOk ? parseJsonResponse(response) : null;
  const hasUserId = body !== null && typeof body === "object" && typeof body.id === "string";
  metrics.errorRate.add(statusOk && hasUserId ? 0 : 1);

  check(response, {
    "registration returns 201": () => statusOk,
    "registration returns a user id": () => hasUserId,
  });
}

export const handleSummary = createSummaryHandler("registration");
