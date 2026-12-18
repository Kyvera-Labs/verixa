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

// Module state is isolated per VU. Each VU establishes its own session lazily
// and then rotates only its own refresh token, because refresh-token reuse
// revokes the session.
let refreshToken = null;

export const options = buildScenarioOptions("token-refresh");

function login() {
  const response = http.post(
    joinUrl(BASE_URL, "/auth/login"),
    JSON.stringify({ email: EMAIL, password: PASSWORD }),
    requestParams(),
  );
  metrics.latency.add(response.timings.duration);

  const body = response.status === EXPECTED_STATUS ? parseJsonResponse(response) : null;
  const token =
    body !== null && typeof body === "object" && typeof body.refreshToken === "string"
      ? body.refreshToken
      : null;
  const ok = response.status === EXPECTED_STATUS && token !== null;
  metrics.errorRate.add(ok ? 0 : 1);

  check(response, {
    "refresh setup login returns 200": (result) => result.status === EXPECTED_STATUS,
    "refresh setup login returns a refresh token": () => token !== null,
  });
  return token;
}

export default function () {
  if (refreshToken === null) {
    refreshToken = login();
    if (refreshToken === null) {
      return;
    }
  }

  const previousToken = refreshToken;
  const response = http.post(
    joinUrl(BASE_URL, "/auth/refresh"),
    JSON.stringify({ refreshToken: previousToken }),
    requestParams(),
  );
  metrics.latency.add(response.timings.duration);

  const body = response.status === EXPECTED_STATUS ? parseJsonResponse(response) : null;
  const nextToken =
    body !== null && typeof body === "object" && typeof body.refreshToken === "string"
      ? body.refreshToken
      : null;
  const rotated = nextToken !== null && nextToken !== previousToken;
  const ok = response.status === EXPECTED_STATUS && rotated;
  metrics.errorRate.add(ok ? 0 : 1);

  check(response, {
    "refresh returns 200": (result) => result.status === EXPECTED_STATUS,
    "refresh rotates the token": () => rotated,
  });

  // A failed refresh may have consumed the old token or hit a rate limit.
  // Re-authenticate on the next iteration instead of cascading 401s.
  refreshToken = ok ? nextToken : null;
}

export const handleSummary = createSummaryHandler("token-refresh");
