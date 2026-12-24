# Admin Listing Load Test Results

Evidence for Issue #406. The Phase 16 admin and governance listing routes combine
pagination, filtering, and permission checks, which makes them the most database- and
authorization-intensive read paths in the system. This report compares the route work with
permission caching and batched reads enabled against the same routes with both optimizations
disabled, then documents the SLO crossing point.

## What the scenario covers

`tests/load/admin-governance-listing.load.ts` mounts the real Fastify route registrations
(`registerAdminAuthorizationRoutes` and `registerComplianceCaseRoutes`) and drives these routes:

- `GET /admin/roles`
- `GET /admin/permissions`
- `GET /admin/users/:userId/roles?organizationId=...`
- `GET /admin/organizations/:orgId/compliance-cases`

An instrumented in-memory repository records the database statements each route issues. The
feature flags are read from the environment so the same scenario can run as an A/B comparison or
isolate one optimization:

- `ADMIN_LOAD_VARIANT=compare|disabled|enabled` selects both optimizations together (the default is
  `compare`).
- `ADMIN_LOAD_PERMISSION_CACHE=1|0` toggles the permission-decision cache from Issue #401.
- `ADMIN_LOAD_BATCH_READS=1|0` toggles the batched collection reads from Issue #399.

Each route is warmed once before measurement, so the enabled variant reflects steady-state cache
hits rather than paying a first-request miss.

## What is measured and what is modelled

Issues #399, #401, and #404 are still open on `main`, so there is no merged permission cache,
batched read path, or k6 harness to measure end to end yet. A wall-clock run against current
`main` would benchmark only the disabled path and would produce hardware-specific timings that
cannot be compared across machines.

The harness therefore separates the two questions. First, it measures the route-level statement
counts under each feature setting. Second, it feeds those exact counts into a deterministic
fixed-concurrency queue model to make the latency and capacity differences comparable and
reproducible. **The statement counts are measured through the route handlers; the latencies,
capacities, and SLO crossing below are modelled, not wall-clock measurements.** The disabled
collection shape models the legacy per-row read that #399 replaces; it is not a claim that every
repository on `main` already executes that many SQL statements today.

## Fixture and model parameters

| Parameter              | Value                            |
| ---------------------- | -------------------------------- |
| Roles                  | 24                               |
| Role assignments       | 24                               |
| Permissions            | 64                               |
| Compliance cases       | 48                               |
| Concurrency            | 8 workers                        |
| Simulated requests     | 2,000                            |
| Modelled DB round trip | 2 ms per statement               |
| Base request overhead  | 5 ms                             |
| Reference load         | 100 requests/second              |
| SLO                    | p95 ≤ 250 ms and error rate ≤ 1% |

These inputs are fixed so the experiment is reproducible; they are not production traffic
assumptions. The relative change and statement counts are the portable findings. Absolute latency
and the SLO crossing move with real database round-trip time, payload size, indexing, and
hardware.

## Statement counts

With both optimizations disabled, each route pays one uncached `hasPermission` read plus a
collection read that issues one base query and one related-row query per item. With both enabled,
the repeat permission check hits the cache and each collection is served by one batched read.

| Route                                               | Disabled | Enabled | Reduction |
| --------------------------------------------------- | -------: | ------: | --------: |
| `GET /admin/roles`                                  |       26 |       1 |     96.2% |
| `GET /admin/permissions`                            |        2 |       1 |     50.0% |
| `GET /admin/users/:userId/roles?organizationId=...` |       26 |       1 |     96.2% |
| `GET /admin/organizations/:orgId/compliance-cases`  |       50 |       1 |     98.0% |
| **Average across the four routes**                  |   **26** |   **1** | **96.2%** |

The route totals are `26 = 1 permission check + (1 base + 24 roles)`, `2 = 1 + 1`,
`26 = 1 + (1 + 24 assignments)`, and `50 = 1 + (1 + 48 cases)`.

Running the flags independently shows which optimization removes which cost:

| Permission cache | Batched reads | Statement counts by route | Average |
| ---------------- | ------------- | ------------------------- | ------: |
| off              | off           | 26, 2, 26, 50             |      26 |
| on               | off           | 25, 1, 25, 49             |      25 |
| off              | on            | 2, 2, 2, 2                |       2 |
| on               | on            | 1, 1, 1, 1                |       1 |

The permission cache removes one repeated authorization read per route. Batching removes the
per-row growth, which is why it accounts for almost all of the reduction as collection size rises.

## Modelled latency and capacity

Service time is `5 ms + statements × 2 ms`. Capacity is throughput at eight workers when
utilization reaches 100%.

| Setting         | Average service latency |   Capacity | p50 at 100 rps | p95 at 100 rps | p99 at 100 rps | Error rate |
| --------------- | ----------------------: | ---------: | -------------: | -------------: | -------------: | ---------: |
| Disabled        |                   57 ms |  140.4 rps |          57 ms |         105 ms |         105 ms |         0% |
| Enabled         |                    7 ms | 1142.9 rps |           7 ms |           7 ms |           7 ms |         0% |
| **Improvement** |               **87.7%** |   **8.1×** |      **87.7%** |      **93.3%** |      **93.3%** |  unchanged |

The disabled p95 is dominated by the compliance listing, which is the largest collection at 48
cases and therefore the longest route at 105 ms in this model. The enabled path is flat across
all four routes because every route converges on one batched read plus a cache hit.

The queue model rejects no requests, so the modelled error rate is 0% in both settings. The SLO
crossing is therefore driven by the p95 latency threshold. Real 5xx responses and timeouts need
the k6 harness in Issue #404 and a local stack.

## SLO crossing point

The crossing point is the highest request rate at which the 2,000-request run stays at or below
250 ms p95 with eight workers, found by binary search over the same deterministic queue model.

| Setting  | SLO crossing | Headroom above 100 rps | Relative to disabled |
| -------- | -----------: | ---------------------: | -------------------: |
| Disabled |    142.2 rps |                  1.42× |             baseline |
| Enabled  |   1339.0 rps |                 13.39× |                 9.4× |

The crossing sits slightly above the 100% utilization capacity because a small queue is still
within the 250 ms p95 budget. Below the crossing, latency stays flat; above it, the queue grows
over the run and p95 passes the SLO. The disabled path has less than 1.5× headroom over the
reference load, while the enabled path moves the crossing into the 1,000+ rps range.

## Running the scenario

```bash
ADMIN_LOAD_VARIANT=compare pnpm --filter @verixa/integration-tests exec vitest run \
  --config vitest.load.config.ts load/admin-governance-listing.load.ts

ADMIN_LOAD_VARIANT=disabled pnpm --filter @verixa/integration-tests exec vitest run \
  --config vitest.load.config.ts load/admin-governance-listing.load.ts

ADMIN_LOAD_VARIANT=enabled pnpm --filter @verixa/integration-tests exec vitest run \
  --config vitest.load.config.ts load/admin-governance-listing.load.ts
```

To isolate one optimization, set `ADMIN_LOAD_PERMISSION_CACHE` or `ADMIN_LOAD_BATCH_READS` to `0`
or `1` instead of `ADMIN_LOAD_VARIANT`. The scenario prints each route's statement count,
modelled service latency, capacity, p50/p95/p99 at 100 rps, and SLO crossing point.

When #399, #401, and #404 land, rerun the same route list against a local docker-compose stack and
replace the modelled table with recorded wall-clock measurements. Until then, this report gives
the reproducible route-level comparison and SLO boundary that the optimization must clear.

## Related

- [`docs/performance/baseline.md`](./baseline.md)
- [`docs/performance/audit-write-throughput.md`](./audit-write-throughput.md)
- [`tests/load/admin-governance-listing.load.ts`](../../tests/load/admin-governance-listing.load.ts)
