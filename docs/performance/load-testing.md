# Load Testing

Single-query benchmarks answer how long one operation takes on an otherwise idle system. They do
not show what happens when many requests arrive at once: connection-pool exhaustion, garbage
collection pauses, database lock contention, event-loop starvation, and rate-limit behavior only
appear under sustained concurrent traffic. The k6 harness in `scripts/load-testing` generates that
traffic and reports tail latency and failures so those limits are visible before production finds
them.

## Harness layout

- [`scripts/load-testing/k6.config.js`](../../scripts/load-testing/k6.config.js) — shared options,
  environment parsing, request headers, and the summary handler used by every scenario.
- [`scripts/load-testing/scenarios/login.js`](../../scripts/load-testing/scenarios/login.js) — password
  login for one registered load-test account.
- [`scripts/load-testing/scenarios/registration.js`](../../scripts/load-testing/scenarios/registration.js)
  — registration with a unique email per iteration, exercising password hashing and writes.
- [`scripts/load-testing/scenarios/token-refresh.js`](../../scripts/load-testing/scenarios/token-refresh.js)
  — per-VU login followed by refresh-token rotation.
- [`scripts/load-testing/scenarios/admin-listings.js`](../../scripts/load-testing/scenarios/admin-listings.js)
  — permission-check-heavy admin reads across roles, permissions, and user role assignments.
- [`scripts/load-testing/scenarios/mfa-verification.js`](../../scripts/load-testing/scenarios/mfa-verification.js)
  — configurable MFA verification request for when the HTTP MFA routes are available.

Each scenario is a standalone k6 script. That keeps one workload's VUs, latency, and error rate
separate from the others, and lets an operator scale one scenario without accidentally scaling the
whole authentication surface. Every scenario uses k6's `constant-arrival-rate` executor and prints
the same summary fields: p50, p95, and p99 latency plus error rate.

## Local stack setup

The API reads its configuration from the process environment. The quickstart in the README starts
Postgres (and optionally Redis) from `docker-compose.yml`, applies migrations, and runs the API on
the host so hot reload and logs stay visible.

```bash
pnpm install
docker compose up -d postgres redis
pnpm db:wait
export DATABASE_URL=postgres://verixa:verixa@localhost:5432/verixa
pnpm db:migrate:deploy
pnpm --filter @verixa/database run db:seed
export SESSION_ACCESS_TOKEN_SECRET="$(openssl rand -base64 48)"
pnpm dev
```

In a second terminal, point the harness at the running API. There is no default host in any script.

```bash
export TARGET_URL=http://localhost:3000
```

The scripts also accept a base path by appending each route to `TARGET_URL` (for example,
`https://staging.example.com/verixa`).

### Create load-test accounts

The seeded users intentionally have no password credentials. Register one disposable account for
the login and refresh scenarios:

```bash
curl -sS -X POST "$TARGET_URL/auth/register" \
  -H 'content-type: application/json' \
  -d '{"email":"load-login@example.com","displayName":"Load Login","password":"correct horse battery staple"}'
```

Copy the `id` from the response and export the credentials:

```bash
export LOGIN_EMAIL=load-login@example.com
export LOGIN_PASSWORD='correct horse battery staple'
export ADMIN_USER_ID='<id from the registration response>'
export ADMIN_ORGANIZATION_ID=00000000-0000-4000-8000-00000000000a
```

Admin listing routes require a role with `roles:read` in the organization passed as
`x-organization-id`. The seed creates the Acme organization (`...00a`) and the `super-admin` and
`viewer` roles. Assign the role to the disposable account from the Postgres container:

```bash
docker compose exec -T postgres psql -U verixa -d verixa -v ON_ERROR_STOP=1 \
  -v load_user_id="$ADMIN_USER_ID" <<'SQL'
INSERT INTO user_role_assignments (id, user_id, role_id, organization_id, assigned_at)
SELECT gen_random_uuid(), :'load_user_id', r.id,
       '00000000-0000-4000-8000-00000000000a', now()
FROM roles r
WHERE r.name = 'super-admin'
ON CONFLICT (user_id, organization_id, role_id) DO NOTHING;
SQL
```

Use `viewer` instead of `super-admin` when testing a least-privilege read-only account; it carries
`roles:read` as well.

## Running scenarios

Install k6 from the Grafana k6 distribution and run a scenario with `k6 run`. Every setting can be
exported in the shell or passed with k6's `-e` flag.

```bash
export TARGET_RPS=5
export DURATION=30s

k6 run scripts/load-testing/scenarios/login.js
k6 run scripts/load-testing/scenarios/token-refresh.js
k6 run scripts/load-testing/scenarios/admin-listings.js
```

Registration creates a new user row, credential, and audit event for every iteration. Start it with
a low rate and reset the disposable database afterwards:

```bash
TARGET_RPS=1 DURATION=10s k6 run scripts/load-testing/scenarios/registration.js
```

The MFA scenario targets a configurable path and JSON payload because the HTTP MFA routes are still
tracked by the MFA routes issue (see [MFA design](../security/mfa-design.md)). Until those routes
exist, the default path `/auth/mfa/verify` returns 404 and the summary correctly reports a 100%
error rate. Once the route is available, set the path, payload, and optional headers:

```bash
MFA_VERIFY_PATH=/auth/mfa/verify \
MFA_VERIFY_PAYLOAD='{"challengeId":"00000000-0000-4000-8000-000000000101","code":"123456"}' \
MFA_EXPECTED_STATUS=200 \
k6 run scripts/load-testing/scenarios/mfa-verification.js
```

MFA challenges and backup codes are single-use by design. A sustained verification test therefore
needs a fresh challenge per iteration (usually through a staging or mock fixture) rather than one
static payload reused for the whole run.

### Low-rate smoke run

Use a one request per second run for a few seconds whenever a script or API contract changes. It is
enough to catch bad imports, wrong status codes, missing response fields, and broken environment
handling without producing a meaningful load sample:

```bash
TARGET_RPS=1 DURATION=5s k6 run scripts/load-testing/scenarios/login.js
TARGET_RPS=1 DURATION=5s k6 run scripts/load-testing/scenarios/registration.js
TARGET_RPS=1 DURATION=5s k6 run scripts/load-testing/scenarios/token-refresh.js
TARGET_RPS=1 DURATION=5s k6 run scripts/load-testing/scenarios/admin-listings.js
```

Run a smoke job against a disposable stack, never against shared staging: registration and login
write real database rows.

## Environment variables

- `TARGET_URL` — required for every scenario. Absolute `http://` or `https://` URL; a trailing slash
  is removed. There is no hardcoded fallback.
- `TARGET_RPS` — target iterations per second, positive integer. Default `1`.
- `DURATION` — k6 duration such as `30s`, `2m`, or `1m30s`. Default `30s`.
- `PRE_ALLOCATED_VUS` — VUs created before the run starts. Defaults to `max(5, 2 * TARGET_RPS)`.
- `MAX_VUS` — upper bound k6 may scale to under load. Defaults to `max(50, 2 * PRE_ALLOCATED_VUS)`
  and must be at least `PRE_ALLOCATED_VUS`.
- `HTTP_TIMEOUT` — per-request timeout as a k6 duration. Default `30s`.
- `P50_THRESHOLD_MS`, `P95_THRESHOLD_MS`, `P99_THRESHOLD_MS` — optional latency thresholds for
  `scenario_latency_ms`. When set, k6 exits non-zero if the corresponding percentile exceeds the
  limit.
- `ERROR_RATE_THRESHOLD` — optional ratio between `0` and `1`, for example `0.01` for a 1% error
  budget. When set, k6 fails the run if `scenario_error_rate` reaches the threshold.
- `LOGIN_EMAIL`, `LOGIN_PASSWORD` — required by the login and token-refresh scenarios.
- `REGISTRATION_PASSWORD` — password for generated registration users. Defaults to the clearly fake
  `load-test-only-password`; override it if your environment enforces stronger password rules.
- `RUN_ID` — optional alphanumeric prefix for registration emails. Defaults to the current epoch
  timestamp so repeated runs do not collide on the unique email constraint.
- `ADMIN_USER_ID`, `ADMIN_ORGANIZATION_ID` — required by the admin listing scenario. The user must
  hold a role with `roles:read` in that organization.
- `ADMIN_TARGET_USER_ID` — optional user id used for `/admin/users/:userId/roles`. Defaults to
  `ADMIN_USER_ID`.
- `MFA_VERIFY_PATH` — verification route. Defaults to `/auth/mfa/verify`.
- `MFA_VERIFY_PAYLOAD` — JSON object sent as the POST body. Defaults to `{}`.
- `MFA_EXPECTED_STATUS` — expected HTTP status. Defaults to `200`.
- `MFA_USER_ID`, `MFA_AUTHORIZATION` — optional `x-user-id` and `Authorization` headers for the
  verification request.

## Reading the results

Every scenario prints a summary like this (values are illustrative, not a measured baseline):

```text
load test summary: login
  requests: 149
  latency p50: 23.41ms
  latency p95: 48.92ms
  latency p99: 76.10ms
  error rate: 0.67%
```

- **p50** is the typical request. A rising p50 usually means a shared resource is saturated.
- **p95** is the tail one request in twenty sees. It exposes pool waits, lock contention, and GC
  pauses that an average hides.
- **p99** is the worst one percent. A p99 far above p95 often points at queueing or a timeout path.
- **Error rate** counts any response whose status is not the expected status, any network failure,
  and any response missing the fields the scenario requires (for example session tokens). A 429
  from the rate limiter is therefore an error in the summary, which is the honest result for that
  run.

Set thresholds when a run should fail automatically:

```bash
ERROR_RATE_THRESHOLD=0.01 P95_THRESHOLD_MS=250 \
  TARGET_RPS=10 DURATION=2m k6 run scripts/load-testing/scenarios/admin-listings.js
```

## Rate limits and data growth

The API starts with a global rate-limit plugin using 100 requests per minute per route and
principal (the `x-user-id` header when present, otherwise the client IP). Credential use cases also
apply their own limits, including login at 100 per minute per email, registration at 50 per minute
per email, refresh at 60 per minute per client IP, and MFA at 5 per minute per user. Successful
login, registration, and refresh calls reset their credential counter, but the global route limiter
still applies.

As a result, a single-IP run above roughly 100 requests per minute on one route will observe 429
responses. That is useful when the goal is to verify rate limiting; for capacity testing, use a
dedicated environment with the limiter configured for the test, or distribute traffic across
principals and IPs before drawing conclusions about database or CPU capacity.

Registration writes a user row, credential row, and audit entry per iteration, and login/refresh
write session rows. Use a disposable database and reset its volumes between meaningful runs:

```bash
docker compose down -v
```

Compare results only against runs on the same hardware and with the same k6 version, the same
database size, and the same limiter configuration. See the
[persistence performance baseline](baseline.md) for the same portability warning applied to
single-query benchmarks.

## Design decisions and rejected alternatives

- **Open model (`constant-arrival-rate`) over ramping VUs.** A fixed VU count is a closed loop: when
  the API slows down, each VU waits longer, so the offered load falls and the overload disappears.
  Asking for a fixed request rate forces the system to reveal where latency grows and errors begin.
- **Per-VU lazy login in token refresh.** A token obtained once in `setup()` would be shared across
  VUs. Refresh tokens rotate and reuse revokes the session, so the first VU would succeed and the
  rest would test reuse detection instead of normal refresh load. Each VU keeps its own rotating
  token and re-authenticates after a failed refresh.
- **No hardcoded target host.** The scripts must work against local Compose, a CI smoke target, and
  a staging deployment without source edits. `TARGET_URL` is required and validated at startup.
- **Status-aware custom error rate.** k6's built-in HTTP failure metric only knows the status code.
  Login and refresh also require tokens in the response; the scenarios count a 200 that lacks the
  expected fields as an error.
- **One runnable script per scenario.** Combining every workload into one k6 invocation makes the
  latency and error rate a blend of unrelated flows and makes it hard to attribute a breaking point
  to login, registration, refresh, or authorization.
