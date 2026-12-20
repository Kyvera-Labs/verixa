import { check } from "k6";
import http from "k6/http";

import {
  buildScenarioOptions,
  createScenarioMetrics,
  createSummaryHandler,
  joinUrl,
  parseJsonResponse,
  requestParams,
  requiredEnv,
  targetUrl,
} from "../k6.config.js";

const BASE_URL = targetUrl();
const EMAIL = requiredEnv("LOGIN_EMAIL", "Use a registered load-test account.");
const PASSWORD = requiredEnv("LOGIN_PASSWORD", "Use a registered load-test account.");
const EXPECTED_STATUS = 200;
const metrics = createScenarioMetrics();

export const options = buildScenarioOptions("login");

export default function () {
  const response = http.post(
    joinUrl(BASE_URL, "/auth/login"),
    JSON.stringify({ email: EMAIL, password: PASSWORD }),
    requestParams(),
  );
  metrics.latency.add(response.timings.duration);

  const statusOk = response.status === EXPECTED_STATUS;
  const body = statusOk ? parseJsonResponse(response) : null;
  const hasTokens =
    body !== null &&
    typeof body === "object" &&
    typeof body.accessToken === "string" &&
    typeof body.refreshToken === "string";
  metrics.errorRate.add(statusOk && hasTokens ? 0 : 1);

  check(response, {
    "login returns 200": () => statusOk,
    "login returns session tokens": () => hasTokens,
  });
}

export const handleSummary = createSummaryHandler("login");
