# Horizontal Scale Readiness

This document explains how `apps/api` leaves a load-balancer rotation during a rolling
deploy or autoscaling event without dropping requests. The implementation lives in
`apps/api/src/shutdown.ts`, `apps/api/src/server.ts`, and `apps/api/src/routes/health.ts`.

## Why naive shutdown drops requests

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

## Shutdown sequence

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

## Deploy configuration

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

## Why these choices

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

## Verification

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
