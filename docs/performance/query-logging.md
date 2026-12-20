# Slow-Query Logging (Issue 442)

Non-production Prisma query-event capture and threshold filtering for surfacing
slow database operations before they reach production.

## Configuration

`SLOW_QUERY_THRESHOLD_MS` is validated by `@verixa/config`
(`packages/config/schema.ts`):

- **Default:** `100` (milliseconds).
- **Minimum:** `0` (`0` logs every query for targeted local debugging).
- **Production behavior:** Disabled (`NODE_ENV === "production"` does not
  subscribe to Prisma `query` events).

When `NODE_ENV !== "production"`, `apps/api/src/composition-root.ts` configures
`createPrismaClient()` with Prisma's `{ emit: "event", level: "query" }` log
stream and forwards any query whose `duration >= SLOW_QUERY_THRESHOLD_MS` to the
structured Pino logger (`@verixa/observability`).

## Parameter redaction

Every logged query passes through `redactQueryParams(rawParams, sql)` in
`packages/database/index.ts` before leaving the database boundary:

- **Sensitive column names:** Queries referencing `password_hash`,
  `password_history`, `token_hash`, `secret`, `refresh_token`, `access_token`,
  `mfa_secret`, or `totp_secret` have all string parameters replaced with
  `"[REDACTED]"`.
- **Sensitive value shapes:** PHC password hashes (`$argon2...`, `$2a$`,
  `$2b$`, `$scrypt$`), 64+ character hex digests (SHA-256 token hashes), and JWTs
  are redacted regardless of SQL text.
- **Non-secret scalars:** UUIDs, counts, and timestamps remain visible so
  engineers can reproduce slow plans without exposing credentials.

## Tradeoffs: sampling vs. full-capture in production

The rejected alternative was enabling `query` event capture in production with a
sampling rate. Prisma's `query` event emitter serializes SQL and binds parameter
arrays across the driver boundary on **every** query before any JavaScript
threshold check or sampler can discard it, adding allocation and serialization
overhead under peak load. Enabling event capture only outside production gives
zero production runtime overhead while still catching N+1 queries and missing
indexes during development, integration tests, and staging load runs.
