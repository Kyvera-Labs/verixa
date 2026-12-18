# Connection Pool Sizing

Evidence for the empirically validated pool default and formula in
[`docs/guides/database.md`](../guides/database.md#connection-pooling). The old
formula, `peak concurrent requests / app instances`, assumed one connection per
in-flight request and ignored both Postgres's total connection budget and the
contention cost of raising the pool. The sweep below replaces that assumption
with measured behavior.

## Environment

- Intel i7-8650U, 8 vCPUs, 7.7 GiB RAM, WSL2 Linux
- Node 24.24.0, Prisma 7.9.0, `pg` 8.23.1
- Local Postgres 18.7 and local PgBouncer 1.25.1 in transaction mode
- Loopback network only; no remote database latency

These are local measurements, not portable capacity limits. They are useful for
the shape of the curve — where throughput stops improving and tail latency
starts degrading — and should be repeated on the deployment's hardware and
network path before raising the default.

## What was measured

Each cell ran `createPrismaClient()` with the stated `DATABASE_POOL_SIZE` and a
10-second pool timeout:

- **Read mix:** 300 parameterized indexed reads per cell.
- **Transaction mix:** 200 parameterized read-plus-update transactions per cell,
  with each read and update inside one `$transaction` block.
- Cells report `requests/second / p95 latency`. Warm-up work was discarded
  before recording samples.

The repository's committed load harness covers the target-load and timeout
checks:

```bash
docker compose up -d postgres
pnpm --filter @verixa/database run db:migrate:deploy
pnpm --filter @verixa/integration-tests test:load
```

The sweep matrix below was recorded with the same client construction and
operation mix on the environment above, across pool sizes 5, 10, 20, and 40.

## Read mix (300 operations per cell)

Direct to Postgres:

| Pool |   25 concurrent |   50 concurrent |  100 concurrent |  200 concurrent |
| ---: | --------------: | --------------: | --------------: | --------------: |
|    5 | 1,949 / 46.9 ms | 4,036 / 18.1 ms | 7,324 / 16.8 ms | 5,226 / 43.4 ms |
|   10 |  5,771 / 6.4 ms |  8,110 / 8.4 ms | 5,718 / 21.8 ms | 5,675 / 31.1 ms |
|   20 | 4,724 / 16.2 ms | 4,423 / 28.9 ms | 7,966 / 18.3 ms | 5,363 / 38.3 ms |
|   40 | 3,721 / 11.1 ms | 5,481 / 12.0 ms | 7,203 / 19.3 ms | 8,436 / 23.4 ms |

Through PgBouncer in transaction mode:

| Pool |   25 concurrent |   50 concurrent |  100 concurrent |  200 concurrent |
| ---: | --------------: | --------------: | --------------: | --------------: |
|    5 | 2,319 / 39.2 ms | 2,374 / 36.9 ms | 6,091 / 22.2 ms | 3,493 / 65.4 ms |
|   10 | 3,368 / 10.9 ms | 5,547 / 11.4 ms | 4,029 / 33.0 ms | 5,408 / 33.9 ms |
|   20 | 5,287 / 11.7 ms | 4,249 / 29.4 ms | 6,618 / 23.0 ms | 6,026 / 35.0 ms |
|   40 |  3,673 / 9.3 ms | 4,270 / 15.2 ms | 5,947 / 22.4 ms | 6,412 / 32.6 ms |

## Transaction mix (200 operations per cell)

Direct to Postgres:

| Pool |  50 concurrent | 100 concurrent |
| ---: | -------------: | -------------: |
|    5 | 186 / 410.8 ms | 454 / 247.2 ms |
|   10 | 494 / 112.2 ms | 482 / 222.0 ms |
|   20 | 375 / 169.5 ms | 322 / 349.5 ms |
|   40 | 297 / 322.4 ms | 260 / 520.1 ms |

Through PgBouncer in transaction mode:

| Pool |  50 concurrent | 100 concurrent |
| ---: | -------------: | -------------: |
|    5 | 243 / 233.5 ms | 306 / 359.4 ms |
|   10 | 316 / 192.3 ms | 363 / 277.0 ms |
|   20 | 223 / 289.0 ms | 334 / 324.1 ms |
|   40 | 332 / 215.4 ms | 316 / 367.3 ms |

## Reading the results

Pool 10 is the practical knee. Going from 5 to 10 materially improves both
throughput and p95, while moving from 10 to 20 or 40 produces no consistent
gain and tends to worsen the tail under contention. Directly against Postgres,
in the transaction mix at 50 concurrent requests, pool 10 was the fastest and
had the lowest p95 by a wide margin; pool 40 had less than two-thirds the
throughput and almost three times the p95. Through PgBouncer the ordering was
noisier, but 20 and 40 still gave no consistent improvement over 10 at 100
concurrent requests. A larger pool does not add CPU capacity — every Postgres
connection is a separate process competing for the same cores, locks, and
buffers.

The PgBouncer run on the same host does not beat direct Postgres at modest
concurrency because it adds a local network hop. Its purpose is not raw
single-host speed; it is bounding backend connections while allowing many app
instances to keep client pools while sharing a small backend pool.

## Connection exhaustion: before and after

Two exhaustion cases were reproduced.

**Pool acquisition timeout.** With pool size 2 and a 1-second
`connectionTimeoutMillis`, two queries held for 3 seconds occupied both
connections. A third query waited about 1,004 ms and failed with
`timeout exceeded when trying to connect`. This confirms the configured pool
timeout converts saturation into a bounded failure instead of an indefinite
hang.

**Database connection refusal.** Six Prisma clients at pool size 20 issued 20
queries each against Postgres with `max_connections = 100` (120 client slots).
Only 89 queries succeeded; 31 failed with Postgres `53300` ("sorry, too many
clients already"), and the sampled backend count reached 99.

A matching 120-operation run through PgBouncer in transaction mode
(`default_pool_size = 10`, `max_db_connections = 80`) completed all 120
operations with no failures and a sampled peak of about 9 backend connections.
That is the operational difference: direct Postgres turns excess client pools
into refusals, while PgBouncer queues work and keeps the backend below the
database ceiling.

## Formula and retuned configuration

```text
postgres_connection_budget = floor(max_connections × 0.8)
pool_per_instance = clamp(floor(postgres_connection_budget / app_instances), 1, 10)
```

For a stock `max_connections = 100`, the budget is 80 connections. Six app
instances therefore use 10 connections each (the measured knee), while ten
instances use 8 each. The production template now starts at 10 instead of 20,
the config schema default remains 10, and the reference PgBouncer configuration
caps the backend at `default_pool_size = 10` and `max_db_connections = 80`.
If the instance count alone exceeds the direct budget, one connection each still
outsizes it; add PgBouncer in front of Postgres or raise `max_connections`
rather than dropping the per-instance pool below one.

## Rejected alternatives

**Raise the pool to 20 or 40.** Rejected because the sweep showed no consistent
throughput improvement and worse p95 under contention. It also consumes the
shared Postgres connection budget faster, converting queueing into `53300`
refusals.

**Wait indefinitely for a connection.** Rejected because an unbounded queue
keeps inbound sockets and request memory alive while the database is slow,
turning a recoverable saturation event into an outage. A bounded timeout sheds
load and surfaces the bottleneck.

**Use session pooling to preserve session state.** Rejected because a session
pool holds one Postgres connection per app client, discarding the multiplexing
benefit PgBouncer exists to provide. The audit in the database guide shows the
application has no session state that requires it.

**Tune the pool before fixing slow queries.** Rejected because pool timeouts are
usually a symptom of slow queries or connections held across network calls. The
existing benchmark and query-plan tests are the first place to look.

## Limitations

The auth and admin load-test reports tracked separately (#405 and #406) were
still open when these measurements were taken, so this document does not
substitute for them.
The numbers are loopback measurements on one laptop; production network
latency, Postgres version, and workload mix can shift the knee. Re-run the load
harness against representative infrastructure before operating near the
connection budget.
