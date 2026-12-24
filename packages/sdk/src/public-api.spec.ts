import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

import * as sdk from "../index.js";

const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * The complete runtime surface of `@verixa/sdk`. Adding a name here is a public API decision: it
 * becomes something consumers can depend on and we must keep stable. Type-only exports are not
 * listed because they do not exist at runtime; the compiler covers them.
 */
const PUBLIC_RUNTIME_EXPORTS = [
  "AuditResource",
  "AuthError",
  "ConflictError",
  "DEFAULT_PAGE_LIMIT",
  "FetchTransport",
  "ForbiddenError",
  "IdentityResource",
  "MAX_PAGE_LIMIT",
  "NotFoundError",
  "OrganizationsResource",
  "QueryParamsBuilder",
  "RateLimitError",
  "RolesResource",
  "ServerError",
  "UsersResource",
  "ValidationError",
  "VerixaApiError",
  "VerixaClient",
  "auditFilters",
  "createAuditFilters",
  "errorFromResponse",
  "paginate",
  "paginatePages",
  "sortParams",
];

describe("@verixa/sdk public API", () => {
  it("exports exactly the intended runtime surface", () => {
    expect(Object.keys(sdk).sort()).toEqual([...PUBLIC_RUNTIME_EXPORTS].sort());
  });

  it.each([
    "RetryPolicy",
    "withRetry",
    "sendWithInterceptors",
    "parseRetryAfter",
    "convertOpenApiToPostman",
    "createPostmanEnvironment",
  ])("does not expose the internal helper %s", (name) => {
    expect(sdk).not.toHaveProperty(name);
  });
});

/**
 * Runs the repository's real ESLint configuration, so the rule contributors actually hit is what
 * is verified, not a copy that could drift. Same shape as packages/testing-kit/index.spec.ts.
 */
// Type-aware linting starts the TypeScript project service on first use, which takes several
// seconds on a CI runner. The default 5s timeout passes locally and fails in CI.
const LINT_TIMEOUT_MS = 60_000;

describe("deep-import boundary rule for @verixa/sdk", { timeout: LINT_TIMEOUT_MS }, () => {
  const eslint = new ESLint({ cwd: repositoryRoot });

  async function boundaryViolations(code: string, filePath: string): Promise<string[]> {
    const [result] = await eslint.lintText(code, { filePath: `${repositoryRoot}${filePath}` });
    return (result?.messages ?? [])
      .filter((message) => message.ruleId === "no-restricted-imports")
      .map((message) => message.message);
  }

  const consumer =
    "packages/notifications/infrastructure/testing/notification-sender.contract.spec.ts";

  it("rejects a deep import from another package", async () => {
    const violations = await boundaryViolations(
      'export { RetryPolicy } from "@verixa/sdk/src/retry-policy.js";\n',
      consumer,
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("`@verixa/sdk`");
  });

  it("rejects a deep import from the integration suite", async () => {
    const violations = await boundaryViolations(
      'export { paginate } from "@verixa/sdk/src/pagination.js";\n',
      "tests/examples/approve-verification.spec.ts",
    );

    expect(violations).toHaveLength(1);
  });

  it("allows an import from the package root", async () => {
    const violations = await boundaryViolations(
      'export { VerixaClient } from "@verixa/sdk";\n',
      consumer,
    );

    expect(violations).toEqual([]);
  });
});
