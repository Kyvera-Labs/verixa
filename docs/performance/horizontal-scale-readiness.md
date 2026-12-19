# Horizontal Scale Readiness

This document covers what running more than one API instance needs: separate liveness and readiness probes, and graceful shutdown during rolling deploys.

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
