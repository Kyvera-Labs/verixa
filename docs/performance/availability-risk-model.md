# Performance Availability Risk Model

Issue #414 (roadmap 459). Phase 15 treated deliberate attacks as a threat
model; this document treats performance failure as an availability concern in
the same spirit. A database that runs out of connections, a page that triggers
an N+1 storm, or a cache that stampedes on expiry can deny service as
effectively as an exploit, and often with less warning.

Each risk below maps either to a Phase 23 issue (roadmap 441–458) or to an
explicit accepted residual risk. "Planned" means the mitigation is owned by
that issue and is not claimed as complete here. "Implemented" means the
behaviour exists in the current tree.

## Risk register

| ID  | Risk category                                         | Failure mode and availability impact                                                                                                                                                               | Mitigating issue(s)                                                                                                          | Status                                                                                                                                                                                                                                                 |
| --- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A1  | Connection exhaustion                                 | Each API replica opens its own Postgres pool. Too large a pool, a leak, or a burst of slow queries consumes `max_connections`, causing every query on every replica to fail or queue indefinitely. | 453 (pool sizing), 454 (PgBouncer transaction mode), 441 (query audit)                                                       | Partially implemented: `DATABASE_POOL_SIZE` and bounded `DATABASE_POOL_TIMEOUT_SECONDS` exist in `@verixa/config`; empirical retuning and PgBouncer validation are planned under 453–454.                                                              |
| A2  | Slow queries                                          | Missing indexes or inefficient plans increase hold time on pool connections, turning read latency into global saturation.                                                                          | 441 (query benchmark audit), 442 (slow-query logging), 443 (identity/credentials indexes), 444 (sessions/auth/audit indexes) | Planned. Measurement and visibility must land before index tuning.                                                                                                                                                                                     |
| A3  | N+1 query explosions                                  | Listing endpoints issue one query per row, multiplying round trips and connection occupancy with result size.                                                                                      | 445 (N+1 detection/elimination), 452 (admin/governance load test)                                                            | Planned.                                                                                                                                                                                                                                               |
| A4  | Unbounded queries and result sets                     | An endpoint without a limit or with a full-table scan grows linearly with tenant data and exhausts memory, bandwidth, and pool capacity.                                                           | 441, 445, 450 (load-test harness), 458 (regression gate)                                                                     | Partially mitigated: pagination helpers exist in `apps/api`, and request body limits are bounded; a systematic audit of every list query is still owned by 441/445.                                                                                    |
| A5  | Cache stampedes                                       | When a popular cached value expires, many concurrent requests recompute it at once and hit the database together.                                                                                  | 446 (caching strategy), 448 (lookup caching), 449 (stampede protection)                                                      | No cross-request cache exists yet, so the risk is currently absent rather than solved. Any cache added under 446 must include 449's single-flight or jittered-expiry protection.                                                                       |
| A6  | Instance-local state and sticky-session inconsistency | Rate limits, lockouts, challenges, or governance writes stored per process give different answers depending on which replica receives a request. Retries or follow-up requests fail unpredictably. | 455 (stateless API verification), 457 (readiness probes)                                                                     | Implemented for the audited state: sessions/revocation, rate limits, brute-force counters, WebAuthn state, compliance cases, and MFA methods now use shared Redis or Postgres. See [`horizontal-scale-readiness.md`](./horizontal-scale-readiness.md). |
| A7  | Shared Redis dependency failure                       | Redis becoming unreachable interrupts revocation checks, rate limiting, WebAuthn ceremonies, and compliance writes.                                                                                | 446, 449, 455, 457                                                                                                           | Accepted trade-off plus mitigation: revocation fails closed, and every replica uses the same dependency so failures are visible. Readiness surfacing belongs to 457; sizing and eviction policy are deployment requirements.                           |
| A8  | Unbounded memory growth                               | Per-process maps or queues grow without a ceiling under sustained or adversarial traffic.                                                                                                          | 445 (bounded lists), 455, existing audit batching controls                                                                   | Partially implemented: `BatchedAuditWriter` has `AUDIT_MAX_QUEUE_SIZE` and refuses newest entries instead of growing. Per-process HTTP/credential limiter maps remain only in no-Redis test mode.                                                      |
| A9  | Graceful shutdown and rolling deploy drops            | A replica killed mid-request or before draining queued audit writes drops responses or loses buffered audit entries.                                                                               | 456 (graceful shutdown), 387 (shutdown already present)                                                                      | Partially implemented: `apps/api/src/shutdown.ts` drains Fastify and `buildContainer().dispose()` stops the audit writer and notification worker. End-to-end signal/deploy verification is owned by 456.                                               |
| A10 | Readiness-probe misrouting                            | An overloaded instance whose event loop is alive but whose database pool or Redis is saturated keeps receiving traffic because liveness says 200.                                                  | 457 (probe accuracy), 453                                                                                                    | Partially implemented: `/health/live` and `/health/ready` are separate, and the readiness registry checks Postgres and Redis with timeouts. Pool-headroom and drain-state gating are planned under 457.                                                |
| A11 | Auth-path saturation under spikes                     | Login, refresh, and MFA traffic combines password hashing, rate-limit checks, session writes, and audit appends; a spike can starve ordinary requests.                                             | 451 (auth load test), 453, 442, 294–296 (rate-limited auth endpoints)                                                        | Partially implemented: rate limiting and lockout counters are now shared, and bounded pool timeouts fail fast. Capacity ceiling and bottleneck data are planned under 451.                                                                             |
| A12 | Admin/governance read amplification                   | Filtered listings with per-row permission checks and case histories amplify database work beyond the visible page size.                                                                            | 447 (permission-check caching), 448 (reference lookup caching), 452 (admin/gov load test), 445                               | Planned. Compliance cases are now shared, but the read path is not cached or batched yet.                                                                                                                                                              |
| A13 | Regression creep                                      | Optimizations decay as new queries, joins, and middleware are added without measurement.                                                                                                           | 458 (CI performance regression gate), 441, 450                                                                               | Planned. The Issue 059 baseline exists; the thresholded CI gate does not yet.                                                                                                                                                                          |
| A14 | Queue and event-bus backpressure                      | An in-process event publisher or audit queue builds a backlog when downstream persistence slows.                                                                                                   | 456, 449 pattern for future buses, audit batching controls                                                                   | Accepted residual: domain event publishers are process-local, and the governance publisher currently has no cross-process subscribers. Audit writes are bounded and drain on shutdown.                                                                 |

## Current mitigations from this change

The horizontal scale-out work reduces availability risk directly:

- `apps/api` no longer keeps authoritative session revocation, rate-limit,
  brute-force, WebAuthn, or compliance state in process memory in production.
  Any replica can continue a flow started on another replica.
- Redis counters use atomic Lua scripts. A crash between increment and expiry
  cannot turn a fixed window into a permanent ban, and concurrent brute-force
  failures preserve the longer lockout.
- Revocation fails closed when Redis is unavailable, so a dependency outage
  cannot silently re-admit a revoked session.
- Session audit events leave the process through the structured logger instead
  of accumulating in an in-memory array.
- `SESSION_MAX_CONCURRENT_SESSIONS` is finally read by the composition root and
  enforced against shared session storage.
- The scale-test stack in `infra/docker/docker-compose.scale-test.yml` makes it
  possible to exercise two API instances behind a round-robin load balancer and
  to inspect `/version` to confirm both receive traffic.

## Accepted residual risks

These risks are known and intentionally not solved by this change:

1. **The full Phase 23 performance controls are not implemented yet.** Query
   benchmarks, slow-query logging, index reviews, N+1 removal, caching and
   stampede protection, load tests, pool retuning, and the regression gate
   remain open under their roadmap issues. This document maps them so they do
   not disappear from the risk register.
2. **Redis is a hard dependency for several auth paths.** Rate limiting,
   revocation, brute-force state, WebAuthn challenges/credentials, and
   compliance cases all require Redis in production. Failing closed is
   deliberate, but it means Redis availability is part of the API's
   availability budget and needs alerting and HA in production.
3. **In-memory adapters remain for tests and single-process development.**
   They exist behind the same ports and are selected when no shared Redis client
   is supplied. They must never be used as a runtime fallback after a Redis
   failure.
4. **Some auth state is still narrower than a full distributed design.**
   CAPTCHA trigger counters are process-local and not consulted by the HTTP
   path; MFA endpoints have not yet adopted the shared brute-force policy; and
   concurrent-session eviction is read-then-write. These are low-impact today
   and should be revisited before those features become campaign-critical.
5. **Event delivery is not a distributed bus.** Audit subscribers persist to
   shared Postgres, but the event publisher itself is in-process, and
   `AUDIT_BATCHED_WRITES=1` keeps a bounded per-process queue. A crash can lose
   the unflushed batch window; that trade-off is documented in
   [`audit-write-throughput.md`](./audit-write-throughput.md).
6. **The idempotency plugin is available but not registered.** If it is enabled
   later, it must use Redis; otherwise a retry routed to a second replica could
   re-execute a write.

## Dependency and tracking notes

Roadmap 455 (#409) depends on roadmap 283 (#299, distributed rate limiter) and
roadmap 446 (#400, caching strategy). This change implements a shared atomic
Redis fixed-window limiter for the API's existing surfaces while #299 remains
open at the package level, and deliberately adds no cache while #400 is open.

Roadmap 459 (#414) depends on roadmap 441 (#395, query benchmark audit) and
roadmap 458 (#413, performance regression gate). Both are still open, so the
risk model records them as planned mitigations rather than completed controls.
