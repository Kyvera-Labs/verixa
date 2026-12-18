# Horizontal scale readiness

An autoscaler needs two different answers from an instance:

- **Is the process alive?** If not, restart the container.
- **Should this instance receive traffic?** If not, remove it from the load
  balancer without killing it.

Verixa exposes those as separate endpoints. Conflating them causes either
restart loops while dependencies are down or traffic sent to an instance whose
connection pool is already saturated.

## Probes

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

### Example responses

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

## Configuration

The readiness signals are configured by the validated application
environment (see `docs/guides/deployment.md` for the full matrix):

| Variable                               | Default                  | Meaning                                                                                         |
| -------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------- |
| `DATABASE_POOL_SIZE`                   | `10`                     | Maximum Postgres connections per instance. A `connection_limit` in `DATABASE_URL` overrides it. |
| `DATABASE_POOL_TIMEOUT_SECONDS`        | `10`                     | How long a request waits for a free Postgres connection before failing.                         |
| `HEALTH_DB_POOL_UTILIZATION_THRESHOLD` | `80`                     | Readiness fails when active connections exceed this percentage of the pool (integer `1`-`100`). |
| `REDIS_URL`                            | `redis://localhost:6379` | Redis endpoint checked by the readiness probe.                                                  |

### How pool utilization is measured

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

## Kubernetes / orchestrator configuration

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

## Load balancer configuration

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

## Judgement calls and rejected alternatives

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

## Verification

- `apps/api/src/routes/health.spec.ts` covers healthy, pool-saturated,
  Redis-unavailable, and draining readiness responses alongside liveness.
- `tests/integration/health-readiness.spec.ts` drives the real composition
  root and HTTP app through pool exhaustion, Redis loss, recovery, and drain,
  asserting readiness flips while `/health/live` and `/health` stay `200`.
- `packages/observability/application/health-check-registry.spec.ts` covers
  utilization math, threshold boundaries, the fast-fail path, and drain state.
