import { check } from "k6";
import http from "k6/http";

import {
  buildScenarioOptions,
  createScenarioMetrics,
  createSummaryHandler,
  joinUrl,
  jsonPayloadFromEnv,
  recordRequest,
  requestParams,
  statusCodeFromEnv,
  targetUrl,
} from "../k6.config.js";

const BASE_URL = targetUrl();
const VERIFY_PATH = __ENV.MFA_VERIFY_PATH || "/auth/mfa/verify";
const EXPECTED_STATUS = statusCodeFromEnv("MFA_EXPECTED_STATUS", 200);
const PAYLOAD = jsonPayloadFromEnv("MFA_VERIFY_PAYLOAD", {});
const EXTRA_HEADERS = {};
if (__ENV.MFA_USER_ID) {
  EXTRA_HEADERS["x-user-id"] = __ENV.MFA_USER_ID;
}
if (__ENV.MFA_AUTHORIZATION) {
  EXTRA_HEADERS.Authorization = __ENV.MFA_AUTHORIZATION;
}
const metrics = createScenarioMetrics();

export const options = buildScenarioOptions("mfa-verification");

export default function () {
  const response = http.post(
    joinUrl(BASE_URL, VERIFY_PATH),
    JSON.stringify(PAYLOAD),
    requestParams(EXTRA_HEADERS),
  );
  const ok = recordRequest(metrics, response, EXPECTED_STATUS);

  check(response, {
    [`MFA verification returns ${EXPECTED_STATUS}`]: () => ok,
  });
}

export const handleSummary = createSummaryHandler("mfa-verification");
