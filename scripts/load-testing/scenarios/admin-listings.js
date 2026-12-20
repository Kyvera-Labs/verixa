import { check } from "k6";
import http from "k6/http";

import {
  buildScenarioOptions,
  createScenarioMetrics,
  createSummaryHandler,
  joinUrl,
  recordRequest,
  requestParams,
  requiredEnv,
  targetUrl,
} from "../k6.config.js";

const BASE_URL = targetUrl();
const ADMIN_USER_ID = requiredEnv("ADMIN_USER_ID", "Assign this user a roles:read role first.");
const ADMIN_ORGANIZATION_ID = requiredEnv("ADMIN_ORGANIZATION_ID", "Use the organization id.");
const TARGET_USER_ID = __ENV.ADMIN_TARGET_USER_ID || ADMIN_USER_ID;
const EXPECTED_STATUS = 200;
const metrics = createScenarioMetrics();
const paths = [
  "/admin/roles",
  "/admin/permissions",
  `/admin/users/${encodeURIComponent(TARGET_USER_ID)}/roles`,
];

export const options = buildScenarioOptions("admin-listings");

export default function () {
  const path = paths[__ITER % paths.length];
  const response = http.get(
    joinUrl(BASE_URL, path),
    requestParams({
      "x-user-id": ADMIN_USER_ID,
      "x-organization-id": ADMIN_ORGANIZATION_ID,
    }),
  );
  const ok = recordRequest(metrics, response, EXPECTED_STATUS);

  check(response, {
    "admin listing returns 200": () => ok,
  });
}

export const handleSummary = createSummaryHandler("admin-listings");
