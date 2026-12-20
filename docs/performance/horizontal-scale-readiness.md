# Horizontal Scale Readiness

This document covers what running more than one API instance needs: separate liveness and readiness probes, graceful shutdown during rolling deploys, and the audit of process-local state.

## Health probes

An autoscaler needs two different answers from an instance:

- **Is the process alive?** If not, restart the container.
- **Should this instance receive traffic?** If not, remove it from the load
  balancer without killing it.

Verixa exposes those as separate endpoints. Conflating them causes either
restart loops while dependencies are down or traffic sent to an instance whose
connection pool is already saturated.

### Probes

| Endpoint        | Purpose                            | Healthy response                   | Unhealthy response                       | Depends on Postgres / Redis / drain state? |
| --------------- | ---------------------------------- | ---------------------------------- | ---------------------------------------- | ------------------------------------------ |
| `/health/live`  | Liveness                           | `200 {"status":"ok"}`              | Never, while the process can answer HTTP | No                                         |
| `/health`       | Liveness alias for existing probes | `200 {"status":"ok"}`              | Same as `/health/live`                   | No                                         |
| `/health/ready` | Readiness                          | `200` with per-dependency statuses | `503` with the failing dependency        | Yes                                        |

`/health/live` and `/health` intentionally touch no dependency. A slow database
or an unreachable Redis must not make Kubernetes kill and restart a process
that is still handling in-flight work; doing so makes an outage worse.

`/health/ready` runs the registered dependency checks in parallel with bounded
timeouts and returns `503` when any required check fails. With no registry
configured (for example, a minimal in-process test app), it returns `200`.

#### Example responses

Healthy:

```json
{
  "status": "healthy",
  "timestamp": "2026-12-18T09:00:00.000Z",
  "durationMs": 2,
  "dependencies": {
    "postgres": { "status": "up", "latencyMs": 1 },
    "redis": { "status": "up", "latencyMs": 0 }
  }
}
```

Postgres pool above the configured threshold (the query is skipped so the
probe remains fast while the pool is saturated):

```json
{
  "status": "unhealthy",
  "timestamp": "2026-12-18T09:00:00.000Z",
  "durationMs": 0,
  "dependencies": {
    "postgres": {
      "status": "down",
      "latencyMs": 0,
      "error": "Postgres pool utilization 90% (9/10 active, 2 waiting) exceeds the 80% readiness threshold"
    },
    "redis": { "status": "up", "latencyMs": 0 }
  }
}
```

Redis unreachable:

```json
{
  "status": "unhealthy",
  "timestamp": "2026-12-18T09:00:00.000Z",
  "durationMs": 12,
  "dependencies": {
    "postgres": { "status": "up", "latencyMs": 1 },
    "redis": {
      "status": "down",
      "latencyMs": 11,
      "error": "connect ECONNREFUSED 127.0.0.1:6379"
    }
  }
}
```

During graceful shutdown the instance stops receiving new traffic before the
HTTP listener closes. Readiness reports the drain while liveness stays `200`:

```json
{
  "status": "unhealthy",
  "timestamp": "2026-12-18T09:00:00.000Z",
  "durationMs": 0,
  "dependencies": {
    "draining": {
      "status": "down",
      "latencyMs": 0,
      "error": "Instance is draining and no longer accepting new traffic"
    }
  }
}
```

### Configuration

The readiness signals are configured by the validated application
environment (see `docs/guides/deployment.md` for the full matrix):

| Variable                               | Default                  | Meaning                                                                                         |
| -------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------- |
| `DATABASE_POOL_SIZE`                   | `10`                     | Maximum Postgres connections per instance. A `connection_limit` in `DATABASE_URL` overrides it. |
| `DATABASE_POOL_TIMEOUT_SECONDS`        | `10`                     | How long a request waits for a free Postgres connection before failing.                         |
| `HEALTH_DB_POOL_UTILIZATION_THRESHOLD` | `80`                     | Readiness fails when active connections exceed this percentage of the pool (integer `1`-`100`). |
| `REDIS_URL`                            | `redis://localhost:6379` | Redis endpoint checked by the readiness probe.                                                  |

#### How pool utilization is measured

Utilization is `(totalCount - idleCount) / max`, expressed as a percentage. The
check fails only when utilization is **strictly greater** than the threshold, so
the default allows an instance to run at 80% and removes it from rotation once
it exceeds 80%.

`totalCount` alone is not a usable signal. node-postgres keeps idle clients open
after a burst, so a healthy pool that once reached its maximum would report
100% indefinitely and readiness would never recover. Subtracting `idleCount`
measures connections actually in use.

`waitingCount` is included in the failure message for diagnosis. A waiting
request already implies the pool is saturated, so there is no separate
configuration knob for it.

Setting the threshold to `100` effectively disables pool-based readiness
failures; fast failover is still available through Redis or Postgres
connectivity checks. The documented default is `80` because leaving a fifth of
the pool free gives in-flight work room to finish before new traffic is
diverted. Tune it only with load-test evidence for the deployment's pool size.

### Kubernetes / orchestrator configuration

Give readiness a shorter period than liveness and leave enough timeout budget
for the registry's bounded dependency probes (2 seconds each, run in parallel).

```yaml
ports:
  - name: http
    containerPort: 3000

livenessProbe:
  httpGet:
    path: /health/live
    port: http
  initialDelaySeconds: 10
  periodSeconds: 10
  timeoutSeconds: 2
  failureThreshold: 3

readinessProbe:
  httpGet:
    path: /health/ready
    port: http
  initialDelaySeconds: 5
  periodSeconds: 5
  timeoutSeconds: 3
  failureThreshold: 2

startupProbe:
  httpGet:
    path: /health/live
    port: http
  periodSeconds: 2
  failureThreshold: 30
```

`startupProbe` uses liveness on purpose: startup should not fail because Redis
is temporarily unavailable. Once startup succeeds, only readiness controls
traffic.

Set `terminationGracePeriodSeconds` at least as high as the API's graceful
shutdown timeout (`10s` by default, `DEFAULT_SHUTDOWN_TIMEOUT_MS`). On `SIGTERM`
the process marks readiness as draining, stops accepting new connections,
waits for in-flight requests, then disconnects Redis and Prisma. Kubernetes
removes the pod from endpoints when readiness turns `503`; the grace period
must cover the time it takes the load balancer to observe that change.

### Load balancer configuration

Configure the health check to call `GET /health/ready` and treat `200` as
healthy and `503` as unhealthy:

- **AWS ALB / NLB target group:** path `/health/ready`, matcher `200`,
  interval `5-10s`, timeout `3s`, healthy threshold `2`, unhealthy threshold
  `2`, deregistration delay at least `15s`.
- **Nginx `upstream`:** `max_fails=2 fail_timeout=10s` with a separate active
  health check (or an external prober) against `/health/ready`; probe
  `/health/live` only for process-supervision alerts.
- **Docker Compose healthcheck:** use `/health/ready` when other services
  depend on the API being able to serve, and `/health/live` for the
  container's own restart policy.

Do not point both the liveness and readiness checks at the same endpoint. If
both use `/health/ready`, a Redis failover will make the orchestrator restart
every API instance, which cannot restore Redis and turns a routing problem
into a restart storm.

### Judgement calls and rejected alternatives

- **Rejected: make liveness return `503` for dependency failures.** Kubernetes
  restarts containers when liveness fails. Restarting every API pod because
  Postgres or Redis is down destroys in-flight work and adds a thundering herd
  when the dependency recovers. Liveness answers only "is the process wedged?"
- **Rejected: check pool utilization as a separate HTTP round trip after
  `SELECT 1`.** When the pool is exhausted, `SELECT 1` queues behind the same
  saturated connections, so the probe takes until its timeout to report a
  condition already known from pool counters. The check fails fast before
  issuing the query when utilization exceeds the threshold.
- **Rejected: use `totalCount / max` as utilization.** See above: node-postgres
  keeps idle clients in the pool, so `totalCount` stays at `max` after ordinary
  warm-up traffic and would permanently mark healthy instances unready.
- **Rejected: an unbounded readiness probe.** A hung dependency would exhaust
  the orchestrator's probe budget and make every instance look dead at once.
  Every dependency check runs under a bounded timeout (2 seconds by default).
- **Rejected: rely on process termination for drain.** Closing the listener
  immediately drops traffic the load balancer has not yet rerouted. Marking
  readiness unhealthy first and waiting for the load balancer to observe it is
  what makes rolling deploys and scale-in zero-downtime.

### Verification

- `apps/api/src/routes/health.spec.ts` covers healthy, pool-saturated,
  Redis-unavailable, and draining readiness responses alongside liveness.
- `tests/integration/health-readiness.spec.ts` drives the real composition
  root and HTTP app through pool exhaustion, Redis loss, recovery, and drain,
  asserting readiness flips while `/health/live` and `/health` stay `200`.
- `packages/observability/application/health-check-registry.spec.ts` covers
  utilization math, threshold boundaries, the fast-fail path, and drain state.

## Graceful shutdown

This document explains how `apps/api` leaves a load-balancer rotation during a rolling
deploy or autoscaling event without dropping requests. The implementation lives in
`apps/api/src/shutdown.ts`, `apps/api/src/server.ts`, and `apps/api/src/routes/health.ts`.

### Why naive shutdown drops requests

When an orchestrator replaces an instance it sends `SIGTERM` and starts a termination
grace period. Two things then race:

1. The load balancer still has the instance in its healthy target set until its next probe
   fails or the target is removed through an API call.
2. The process closes its listening socket and exits.

Calling `app.close()` immediately on `SIGTERM` wins that race in the wrong direction.
Requests routed in the gap are refused at the socket, and if the process exits without
waiting for active handlers the clients see connection resets for work that had already
started. Conversely, keeping `/health` at `200` while closing means the load balancer keeps
routing until the connection itself fails, which turns every rolling update into a burst of
5xx responses.

Readiness and liveness solve different problems. Liveness tells the orchestrator whether
the process is alive and should be restarted. Readiness tells the load balancer whether
this instance should receive new traffic. A process that is shutting down is still alive,
but it is no longer ready. `/health/live` therefore stays `200` through the drain window,
while `/health/ready` and the backward-compatible `/health` probe return `503`.

### Shutdown sequence

`createShutdownHandler` coordinates the following sequence after `SIGTERM` or `SIGINT`:

1. Ignore duplicate signals while shutdown is already in progress.
2. Start a single fallback timer for `SHUTDOWN_TIMEOUT_MS`.
3. Flip the shared draining flag so `/health/ready` and `/health` return `503` with
   `status: "draining"`. `/health/live` remains `200`.
4. Hold the drain window for `SHUTDOWN_DRAIN_DELAY_MS` so the load balancer can observe
   the failed readiness probe and stop sending new requests.
5. Call `app.close()` to stop accepting new connections and wait for active requests.
6. Call `container.dispose()` to drain the batched audit writer, stop the notification
   worker, and disconnect Prisma.
7. Exit with code `0`.

If step 3 through 6 does not finish within `SHUTDOWN_TIMEOUT_MS`, the fallback timer logs
an error and exits with code `1`. That is the forced-kill escape hatch for a stuck socket
or dependency; the orchestrator can then reclaim the process with `SIGKILL` at the end of
its own grace period.

The important ordering detail is that readiness fails _before_ the listener closes. If the
listener closed first, the health probe could only observe a refused connection, and there
would be no window in which the load balancer sees an explicit unhealthy response while the
existing requests are still finishing.

### Deploy configuration

| Variable                  | Default | Constraint                                            | Purpose                                                                       |
| ------------------------- | ------: | ----------------------------------------------------- | ----------------------------------------------------------------------------- |
| `SHUTDOWN_TIMEOUT_MS`     | `10000` | `1` to `120000`                                       | Total budget for the drain window, in-flight requests, and resource disposal. |
| `SHUTDOWN_DRAIN_DELAY_MS` |  `5000` | `0` to `120000`, strictly below `SHUTDOWN_TIMEOUT_MS` | Time to advertise `503` before closing the HTTP listener.                     |

Both values are validated by `@verixa/config` at startup. Startup fails fast when
`SHUTDOWN_DRAIN_DELAY_MS >= SHUTDOWN_TIMEOUT_MS`, because that configuration would spend
the whole budget advertising unreadiness and leave no time for active requests to finish.

The orchestrator's own termination grace period must be longer than
`SHUTDOWN_TIMEOUT_MS`. `infra/docker/platform.toml` already sets `kill_timeout = "15s"` for
the 10 second default. For Kubernetes, set `terminationGracePeriodSeconds` to at least the
application timeout plus a small margin, and point the probes at the right endpoints:

```yaml
readinessProbe:
  httpGet:
    path: /health/ready
    port: 3000
  periodSeconds: 5
livenessProbe:
  httpGet:
    path: /health/live
    port: 3000
  periodSeconds: 10
```

For deployments whose load balancer only supports one health-check path, `/health` mirrors
readiness during shutdown while still remaining a cheap compatibility check. This is the
path used by `infra/docker/platform.toml`.

### Why these choices

**Explicit drain delay instead of closing immediately.** Fastify's `app.close()` does the
right thing for in-flight requests, but it cannot tell an external load balancer to remove
the instance before the listening socket disappears. A configurable delay makes that
coordination explicit and tunable to the probe interval.

**Liveness stays independent.** Making `/health/live` return `503` during shutdown would
invite the orchestrator to restart the process in the middle of a drain, which is the
opposite of zero downtime. Only readiness and the compatibility health check flip.

**Dependency checks short-circuit during drain.** Once shutdown starts, the Prisma pool may
already be closing. Running a readiness query at that point would add noise and latency to
a probe whose answer is already known: this instance should receive no new traffic.

**One timer bounds the whole sequence.** A per-step timeout could allow the drain delay and
request draining to consume two separate budgets and exceed the orchestrator's grace
period. One timer started when the signal arrives makes `SHUTDOWN_TIMEOUT_MS` a real
upper bound.

### Verification

The behaviour is covered by:

- `apps/api/src/routes/health.spec.ts`: readiness and `/health` return `503` while draining,
  `/health/live` stays `200`, and dependency checks are skipped during drain.
- `tests/integration/graceful-shutdown.spec.ts`: drain state is set before `app.close()`,
  an in-flight request completes while probes return `503`, duplicate signals are ignored,
  and the timeout forces exit with code `1` when draining hangs.

Run those focused suites with:

```bash
pnpm --filter @verixa/api test
pnpm --filter @verixa/integration-tests test -- graceful-shutdown
```

## Shared state audit

Issue #409 (roadmap 455). This document records the audit of `apps/api` for
process-local state that breaks when more than one instance serves traffic, the
adapters that now hold that state, and the assumptions a deployment still has
to honour.

Running two API processes without crashing is not the same property as being
stateless. A session cache, a rate-limit bucket, or an in-flight WebAuthn
challenge kept only in one process works perfectly in development and fails as
soon as a load balancer sends the follow-up request to another replica. The
audit therefore looks for state that is _correctness-relevant_, not just state
that exists.

### Scale test topology

`infra/docker/docker-compose.scale-test.yml` runs two production API images,
`api-1` and `api-2`, behind a round-robin nginx load balancer. Both instances
share one Postgres, one Redis, the same session signing secret, and
`TRUST_PROXY=true`, so no request depends on which replica receives it. No
sticky sessions or `ip_hash` directives are used on purpose.

```bash
docker compose -f infra/docker/docker-compose.scale-test.yml up --build
for i in 1 2 3 4; do
  curl -s http://localhost:8080/version
  echo
done
```

The responses alternate between `{"version":"api-1"}` and
`{"version":"api-2"}`. The load balancer configuration is in
`infra/docker/scale-test-nginx.conf`; unlike the TLS production proxy it keeps
HTTP because it exists only to exercise balancing and shared state.

For database-backed integration coverage, point the test suite at the same
Postgres and Redis containers:

```bash
SCALE_TEST_DATABASE_URL=postgres://verixa:verixa@localhost:5433/verixa_test
DATABASE_URL="$SCALE_TEST_DATABASE_URL" pnpm --filter @verixa/database run db:migrate:deploy
TEST_DATABASE_URL="$SCALE_TEST_DATABASE_URL" \
TEST_REDIS_URL=redis://localhost:6380 \
REQUIRE_DATABASE_TESTS=1 REQUIRE_REDIS_TESTS=1 \
  pnpm --filter @verixa/integration-tests run test
```

The integration suites build the Fastify app in-process, so this run verifies
the shared persistence layer rather than nginx balancing. The `curl /version`
loop above verifies that requests actually reach both replicas. A sticky
session or instance-local counter would show up as a mismatch between the
two checks: the same token, challenge, or lockout would work on one replica
and fail on the other.

### Audit checklist

| Area                               | State before this change                                                                                     | Production wiring now                                                                                               | Why this choice                                                                                                                                                                                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Session storage                    | Prisma rows, but revocation and session audit were in memory; nothing read `SESSION_MAX_CONCURRENT_SESSIONS` | Prisma sessions, `RedisRevocationList`, `StructuredSessionAuditLogger`, and the configured concurrent-session limit | Sessions and refresh tokens are durable relational data. A revocation deny-list is read on every protected request, so it belongs in shared Redis with fail-closed behavior. Audit events go to the structured log stream instead of a per-process array.          |
| Session revocation on logout/reset | `NoSessionsRevoker` did nothing; `LogoutEverywhere` was not wired                                            | `LogoutEverywhere` plus `SessionsPackageRevoker` share `RedisRevocationList` across instances                       | Password reset and "log out everywhere" must revoke tokens on every replica, not only the one that handled the request.                                                                                                                                            |
| Credential rate-limit counters     | Per-process `Map`                                                                                            | Shared Redis fixed-window script in `composition/redis-fixed-window.ts`                                             | Two replicas each allowing the full quota doubles the effective limit. The Lua script increments and sets expiry atomically, avoiding a key with no TTL if the process dies between commands.                                                                      |
| HTTP rate-limit counters           | Per-process `RateLimiterStore`; Redis path used non-atomic `INCR` and `PTTL`                                 | `RateLimiterStore` uses the same atomic fixed-window script and inherits `container.redis` in `buildApp`            | Route limits must be global across replicas, and an in-memory fallback in production would silently make limits per-instance.                                                                                                                                      |
| Brute-force attempt counters       | Per-process `InMemoryBruteForceAttemptStore`                                                                 | `RedisBruteForceAttemptStore` with an atomic Lua update                                                             | Password spraying and unknown-account lockouts need a shared view. The script preserves the longer of the existing and incoming lockout so concurrent failures cannot shorten an active ban.                                                                       |
| WebAuthn challenges                | In-memory map                                                                                                | Redis keys with TTL plus an atomic consume script, retaining a grace period for expired-challenge reporting         | A ceremony starts on one replica and finishes on another. Redis TTL removes abandoned challenges without a cleanup job; the consume script makes single use atomic across instances.                                                                               |
| WebAuthn credentials               | In-memory map                                                                                                | `RedisWebAuthnCredentialRepository` with credential, user, and MFA-method indexes                                   | The durable WebAuthn credential table has not been migrated. Redis is already persisted with AOF in production, and the indexes support every lookup the use cases perform.                                                                                        |
| MFA methods                        | In-memory `InMemoryMfaMethodRepository`                                                                      | `PrismaMfaMethodRepository`                                                                                         | MFA method records already have a Prisma model and must survive restarts and be visible to every instance.                                                                                                                                                         |
| Compliance cases                   | In-memory `InMemoryComplianceCaseRepository`                                                                 | `RedisComplianceCaseRepository` with an atomic Lua compare-and-set on version and organization                      | A governance case opened on one instance must be visible and approvable on another. The Lua script enforces the same optimistic-concurrency contract as the in-memory adapter.                                                                                     |
| Authorization, identity, audit     | Prisma repositories                                                                                          | Unchanged Prisma repositories                                                                                       | Already shared through Postgres; no process-local copy participates in decisions.                                                                                                                                                                                  |
| Caches                             | No cross-request application cache                                                                           | None added                                                                                                          | Phase 23's caching strategy (roadmap 446 / #400) is still open. Adding an uncoordinated in-process cache now would create a new consistency problem without a stampede-protection design.                                                                          |
| Local files and temp directories   | No request-path writes                                                                                       | None added                                                                                                          | Logs, CSP reports, and audit events go to stdout/stderr or Postgres. The API does not upload, extract, or stage files, so there is no shared filesystem requirement.                                                                                               |
| Idempotency storage                | Plugin supports Redis or an in-memory map, but is not registered on the server                               | Documented as unused                                                                                                | Registering it is outside this issue. If it is enabled later, it must receive the shared Redis client rather than run in memory.                                                                                                                                   |
| Domain event publishers            | Per-process publishers                                                                                       | Still per-process                                                                                                   | The event bus is not a cross-instance transport. Audit subscribers persist through the shared audit repository, and the governance publisher currently has no cross-process subscribers. This remains an accepted residual risk until a durable outbox/bus exists. |

### Redis failure behavior and accepted residual risks

**Redis is a shared dependency, not a cache that can silently disappear.**
Revocation checks fail closed: if Redis is unreachable, a session is treated as
revoked rather than admitted. That trades availability of token validation for
not re-admitting a stolen token, which is the right bias for a security
primitive, but operators must alert on Redis health and size it with headroom.
The readiness endpoint owns surfacing dependency failures (roadmap 457).

The in-memory adapters remain in the composition root for `NODE_ENV=test` and
for deployments that explicitly inject no Redis client. They are not a
production fallback: an instance that quietly fell back to memory after a Redis
outage would make lockouts, limits, and WebAuthn challenges instance-local
again. Startup wiring chooses the adapter once; there is no per-request
downgrade.

Several lower-impact pieces stay per-process and are accepted for now:

- `CaptchaTriggerPolicy` counters are process-local, and the HTTP request path
  currently does not consult the policy for enforcement. Moving it to Redis is
  worthwhile when CAPTCHA enforcement is wired into routes.
- The MFA method domain still has no server-side replay/lockout state beyond
  the shared brute-force store already used by credential login and password
  reset. MFA endpoints must adopt that same store when exposed over HTTP.
- `SESSION_MAX_CONCURRENT_SESSIONS` eviction is read-then-write across
  instances. Two simultaneous logins for the same user can transiently exceed
  the limit before one eviction settles; a database constraint or advisory lock
  should replace the loop if the limit becomes a hard security control.
- `AUDIT_BATCHED_WRITES=1` intentionally keeps a bounded per-process queue. Its
  loss window and shutdown requirement are documented in
  [`audit-write-throughput.md`](./audit-write-throughput.md); batching is not a
  shared event bus.
- Compliance cases stored in Redis require an eviction policy that does not
  drop governance keys (`noeviction` or an explicit key policy in managed
  Redis). Moving them to a Postgres table is the long-term fit once the table is
  designed.

### Deployment contract

A deployment that wants correct horizontal behavior must provide all of the
following to every replica:

- the same `DATABASE_URL`;
- the same `REDIS_URL` with persistence enabled;
- the same `SESSION_ACCESS_TOKEN_SECRET`;
- `TRUST_PROXY=true` when a load balancer terminates client connections, so
  forwarded IP and protocol are consistent;
- matching `SESSION_MAX_CONCURRENT_SESSIONS` and rate-limit configuration.

The scale-test Compose file supplies all of these explicitly, which is also the
checklist to copy into a Kubernetes Deployment or ECS service definition.
