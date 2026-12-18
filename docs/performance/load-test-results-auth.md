# Authentication Load Test Results

This report covers the authentication flows most exposed to traffic spikes: registration,
login, token refresh, and TOTP MFA verification. It identifies where each flow crosses the
latency and error-rate objectives below, and why the first bottleneck appears where it does.

The measurements are a single-process diagnostic baseline. They deliberately separate the
authentication code path from Postgres and Redis so the CPU cost of the flows is visible, but
that also means the throughput numbers are **not** a production capacity claim. The last
section explains how to repeat the ladder against a staging-like stack before sizing
deployments from it.

## Defined SLOs

For this report, an authentication flow meets its objective when both conditions hold over the
measurement window:

| Objective          |        Target |
| ------------------ | ------------: |
| Request latency    | p95 <= 100 ms |
| Request error rate |          < 1% |

Every response other than the scenario's expected status counts as an error. A request dropped
by the test client when its in-flight cap is reached also counts as an error, because the
caller did not receive an answer. The p95 objective is intentionally strict: it is the tail a
user notices during a login burst, not an average that hides queueing behind fast requests.

## Environment and method

- **Runtime:** Node v24.24.0, `UV_THREADPOOL_SIZE` at its default of 4.
- **Machine:** Intel Core i7-8650U, 8 logical CPUs, 7.7 GiB RAM.
- **Application:** the built `apps/api` Fastify app bound to `127.0.0.1`, with in-memory
  repositories and adapters from the built packages. No database or Redis connection is in the
  measured path.
- **Rate limits:** disabled for the run so the load generator measures the flow itself rather
  than the limiter rejecting traffic at a fixed rate. Production rate limits reduce the number
  of expensive requests that reach Argon2 and should be measured separately.
- **Traffic:** register and login ran in 2 second tiers; refresh and MFA ran in 1.5 second and
  1 second tiers. Register and login escalated from 10 to 150 target requests per second (RPS).
  Refresh escalated from 1600 to 2800 target RPS. MFA verification ran directly against the
  `VerifyTotpChallenge` use case from 100 to 4000 offered operations per second.
- **Load generator:** an in-process loopback HTTP client. The generator, server, and event-loop
  monitor shared one process, so the generator's own CPU and event-loop work competes with the
  server. That makes these figures conservative compared with a separately hosted generator,
  while still leaving the production database and Redis cost unmeasured.

Why run in memory instead of waiting for docker compose? The Docker daemon is unavailable in
this environment. Fabricating a staging-capacity number from a different machine or hiding the
in-memory adapter would be worse than publishing a smaller, honestly scoped result. The
authentication use cases are the same code that runs against Prisma adapters; only the
persistence boundary and the load generator placement differ.

The temporary benchmark scripts were kept out of the repository on purpose. Issue #404 owns
the committed k6 harness, and adding a second ad hoc harness here would duplicate that work and
create two load-test entry points to keep in sync.

## Results

### Registration

| Target RPS | Achieved RPS |  p95 latency | Result                                            |
| ---------: | -----------: | -----------: | ------------------------------------------------- |
|         10 |          9.9 |      75.9 ms | Meets both objectives                             |
|         25 |         24.6 |     119.8 ms | p95 objective crossed                             |
|         50 |         43.7 |     316.1 ms | p99 363.6 ms                                      |
|         75 |         40.9 |    1616.6 ms | Throughput falls behind target; peak in-flight 73 |
| 100 to 150 |     37 to 42 | 3.2 to 4.8 s | Saturated plateau                                 |

**SLO crossing:** between 10 and 25 target RPS. At 25 target RPS, achieved throughput is still
close to the offered rate but p95 is already 19.8 ms over the objective. The hard capacity
inflection is between 50 and 75 target RPS, after which adding offered load only increases
latency.

### Login

| Target RPS | Achieved RPS |  p95 latency | Result                                      |
| ---------: | -----------: | -----------: | ------------------------------------------- |
|         10 |          9.9 |     158.6 ms | p95 objective already crossed               |
|         25 |         25.0 |     281.1 ms | Over objective while keeping up with target |
|         50 |         48.2 |     151.7 ms | Short-window noise; still over objective    |
|         75 |         36.6 |    2037.2 ms | Throughput collapses                        |
| 100 to 150 |     36 to 45 | 3.3 to 4.6 s | Saturated plateau                           |

**SLO crossing:** the first tested tier, 10 target RPS, already misses p95. The hard capacity
inflection is between 50 and 75 target RPS. The non-monotonic p95 at 25 and 50 target RPS is
short-window variance on a machine whose load generator shares the same CPU; the consistent
signal is that every tier is over the latency objective and throughput stops scaling around 36
to 45 RPS.

### Token refresh

| Target RPS | Achieved RPS | p95 latency | Result                                                            |
| ---------: | -----------: | ----------: | ----------------------------------------------------------------- |
|       1600 |       1598.4 |     19.6 ms | Meets both objectives                                             |
|       2000 |       1998.1 |     36.1 ms | Meets both objectives                                             |
|       2400 |       1572.8 |    645.2 ms | p95 crossed; p99 1216.3 ms; event-loop p95 88.7 ms                |
|       2800 |        841.6 |   2308.4 ms | 25.19% error rate; 938 requests dropped at the 1200 in-flight cap |

**SLO crossing:** between 2000 and 2400 target RPS. The error-rate inflection is at 2800 target
RPS, where the server falls far behind the offered rate and the client cap starts dropping
requests. In this in-memory setup the practical ceiling is roughly 1.5 to 2 thousand achieved
RPS per process.

### MFA verification

There is no HTTP endpoint for MFA verification in `apps/api` yet. `/auth/login` logs an error and
returns `501 NOT_IMPLEMENTED` when the authentication use case returns an MFA challenge, and
the API has no separate MFA verify route. Measuring an HTTP path would therefore have measured
the not-implemented response, not TOTP verification. Instead, this run invoked
`VerifyTotpChallenge` directly with an in-memory MFA repository and a real RFC 6238 TOTP code.

| Offered ops/s | p95 latency | Result                                        |
| ------------: | ----------: | --------------------------------------------- |
|           100 |     0.60 ms | Meets both objectives                         |
|           500 |     0.37 ms | Meets both objectives                         |
|          1000 |     0.30 ms | Meets both objectives                         |
|          2000 |     0.39 ms | Meets both objectives                         |
|          4000 |     0.74 ms | Meets both objectives; p99 4.90 ms; no errors |

No SLO crossing appears up to 4000 operations per second. This result shows that TOTP HMAC
verification and the in-memory method lookup are cheap. It does not predict HTTP capacity,
because request parsing, JSON schema validation, the Prisma repository lookup, the Redis-backed
rate limiter, and session issuance are all outside this direct measurement.

## Bottleneck analysis

### Registration and login are CPU-bound on Argon2id

Both flows perform one Argon2id operation per request. Login does not skip hashing when the
account is unknown: Verixa verifies the submitted password against a cached decoy hash so that a
missing account and a wrong password take comparable time. That is deliberate anti-enumeration
behaviour documented in `docs/security/authentication-flows.md`, and it means every login
attempt pays the same password-hashing cost as a successful one.

`Argon2PasswordHasher` uses the OWASP minimum parameters of 19,456 KiB memory, time cost 2,
and parallelism 1. Measuring the hasher alone on the same machine produced:

| Argon2id operation    |     p50 |     p95 |
| --------------------- | ------: | ------: |
| `hash` (sequential)   | 21.8 ms | 24.0 ms |
| `verify` (sequential) | 21.9 ms | 24.9 ms |

Running hashes concurrently raised total throughput to only 31 to 51 operations per second,
peaking at about 51 operations per second at concurrency 4. That is the same order of magnitude
as the measured register and login plateaus. The bottleneck is not Fastify routing, JSON
parsing, or Prisma: it is CPU time spent in Argon2id, with queueing on the libuv thread pool
turning added concurrency into latency rather than throughput.

This also explains why the single-process SLO ceiling is so much lower than the refresh
ceiling. A 100 ms p95 budget cannot support much more than a couple of concurrent Argon2
operations per core once request overhead is included. At around 40 to 50 hashes per second on
this CPU, a process serving a burst has to queue work; once the queue forms, each additional
request waits behind multiple 22 ms hashes.

### Refresh saturates the Node process before Argon2 becomes relevant

Refresh performs no password hashing. The run still peaked between 1.5 and 2 thousand achieved
RPS while event-loop p95 reached 88.7 ms at the 2400 target tier. The bottleneck there is the
single Node event loop serialising request handling, JWT signing and verification, in-memory
session and revocation updates, and the load generator's own response handling. The 1200
in-flight cap and 938 dropped requests at 2800 target RPS show a hard saturation boundary, not
a gradual slowdown.

With real adapters, Postgres and Redis round trips will consume part of this budget and may
move the ceiling down. They are not measured here, so the 1.5 to 2 thousand RPS figure should
be treated as an upper bound for the in-memory server and not as the capacity of a production
replica.

### MFA is inexpensive until persistence is added

Direct TOTP verification stayed below 1 ms p95 through 4000 operations per second, with no
errors. The cryptographic work is a short HMAC and the lookup is an in-memory map. Any
production ceiling will be determined by the database lookup, rate limiter, and HTTP stack,
none of which this direct run exercised.

## What we deliberately did not change

**Lowering Argon2 cost.** Reducing the memory or iteration parameters would raise the measured
RPS, but it would also weaken offline password-cracking resistance for every new credential.
Password hashing is supposed to be expensive; the correct response is to budget CPU capacity
and apply rate limiting, not to trade security for a latency target. Parameters also stay above
the OWASP minimum so existing hashes are never mass-downgraded; `needsRehash` only upgrades
weaker stored hashes.

**Treating these numbers as a staging capacity guarantee.** Removing Postgres and Redis and
co-locating the load generator with the server changes both sides of the measurement. The
result is useful for identifying the CPU ceiling of the authentication logic and for choosing
what to instrument next, not for predicting production throughput.

## Capacity guidance and next measurement

For the current single-process topology and these hardware assumptions:

- Register and login should be planned around CPU cores, not request concurrency. On this
  machine, register stayed under the 100 ms p95 objective at 10 target RPS, while login was
  already over it. Treat roughly 10 RPS per process as an upper-bound planning starting point
  for password endpoints until production hardware is measured, and scale horizontally for
  bursts rather than increasing in-flight concurrency.
- Refresh can absorb substantially more traffic per process, but its production ceiling must
  be measured with real Postgres and Redis. The in-memory ceiling here is roughly 1.5 to 2
  thousand achieved RPS.
- Do not quote an HTTP capacity for MFA until an endpoint exists. Measure the full route after
  wiring it, including the repository and rate limiter.

To turn this baseline into a deployment number, repeat the same escalating RPS ladder through
the Issue #404 k6 harness against a staging-like deployment with Postgres, Redis, TLS, and a
load generator on a separate host. Record server CPU, event-loop delay, Postgres connection
pool saturation, and Redis latency alongside client p95 and error rate. The breaking point is
the first tier where either the p95 or error-rate SLO is crossed; the bottleneck is the
resource that saturates at that tier, not whichever resource has the highest utilization after
the system has already collapsed.
