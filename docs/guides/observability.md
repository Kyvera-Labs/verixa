# Observability Guide

Verixa delivers operational observability across three core pillars: structured logging, Prometheus metrics, and OpenTelemetry distributed tracing. This guide documents the design rationale, contracts, and usage patterns for the metrics and tracing infrastructure introduced in Phase 18 (Issues 347, 348, 349, and 352).

---

## 1. Architecture Overview: The Observability Seam

Telemetry code (recording counters, measuring durations, setting gauge levels) lives alongside domain rules and application use cases. However, coupling domain or HTTP handlers directly to concrete monitoring vendors (such as `prom-client`, DataDog, or CloudWatch) violates hexagonal architecture and creates high vendor lock-in.

Verixa resolves this by introducing the **Metrics Port** (`MetricsRecorder`) in `@verixa/observability`. Call sites interact exclusively with this typed port. The concrete implementation—whether a zero-allocation test recorder (`NoopMetricsRecorder`) or a production Prometheus exporter (`PrometheusMetricsRecorder`)—is injected at the application boundary (`apps/api/src/server.ts`).

```
                    ┌──────────────────────────────┐
                    │      Application Layer       │
                    │   (Routes, Use Cases, Hooks) │
                    └──────────────┬───────────────┘
                                   │
                                   ▼
                    ┌──────────────────────────────┐
                    │  MetricsRecorder Port (Port) │
                    └──────┬────────────────┬──────┘
                           │                │
            ┌──────────────┴────┐      ┌────┴────────────────┐
            │                   │      │                     │
            ▼                   ▼      ▼                     ▼
┌───────────────────────┐  ┌───────────────────────┐  ┌────────────────────────┐
│  NoopMetricsRecorder  │  │ PrometheusRecorder    │  │ Future Adapters        │
│  (In-Memory Capture)  │  │ (`prom-client`)       │  │ (OTel Metrics, etc.)   │
└───────────────────────┘  └───────────────────────┘  └────────────────────────┘
```

---

## 2. Metrics Port Abstraction (`MetricsRecorder`)

Located at `packages/observability/application/ports/metrics.ts`.

### Method Contracts

- **`incrementCounter(name, value?, labels?)`**: Monotonically increasing metric representing cumulative event occurrences (e.g. `verixa_http_requests_total`, `verixa_auth_login_attempts_total`). `value` defaults to `1` when omitted and must be positive.
- **`recordHistogram(name, value, labels?)`**: Statistical distribution observation representing statistical measurements such as latency in seconds (`verixa_http_request_duration_seconds`) or payload size in bytes.
- **`setGauge(name, value, labels?)`**: Instantaneous numerical value that can go up and down over time, representing saturation or concurrency (e.g. `verixa_http_in_flight_requests`, connection pool occupancy).
- **`incrementGauge(name, value?, labels?)` & `decrementGauge(name, value?, labels?)`**: Helper operations for atomically adjusting gauges.

### Why a Port Seam Instead of Direct Library Imports?

- **Zero Test Friction**: Unit and use case tests run with `NoopMetricsRecorder`, eliminating the need to mock complex Prometheus registries or handle network sockets in test runners.
- **In-Memory Call Capture**: `NoopMetricsRecorder` captures calls in memory so assertions like `expect(recorder.getCounter('verixa_auth_logins_total')).toBe(1)` execute in microseconds.
- **Swappability**: Replacing the metrics collector from Prometheus to OpenTelemetry Metrics or AWS CloudWatch Embedded Metric Format requires changing only one file at the composition root.

> **Design Decision & Rejected Alternative:** We rejected exporting a global singleton function (e.g., `metrics.increment(...)`) directly into use cases. Global singletons hide dependencies, create state leakage between parallel test executions in Vitest, and make it impossible to run multiple instances of the API with isolated registries in the same process.

---

## 3. Prometheus Adapter (`PrometheusMetricsRecorder`)

Located at `packages/observability/infrastructure/prometheus-metrics-recorder.ts`.

Implements `MetricsRecorder` using the official `prom-client` package, registering counters, histograms, and gauges in a shared singleton registry (`getSharedRegistry()`).

### Prometheus Naming Conventions

Metric names follow the OpenMetrics and Prometheus specifications:

- Name format: `^[a-zA-Z_:][a-zA-Z0-9_:]*$`
- Cumulative counters end with `_total` (e.g., `verixa_http_requests_total`).
- Timing durations specify their unit in seconds (e.g., `verixa_http_request_duration_seconds`).
- Latency buckets adhere to Google SRE recommendations for HTTP endpoints: `[0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]`.

### Label Cardinality Guards: Protecting Time-Series Databases

In time-series databases like Prometheus or VictoriaMetrics, every unique permutation of metric name and label values creates a distinct time-series stream in memory and on disk. Introducing unbounded labels (such as user IDs, email addresses, session tokens, or transaction hashes) results in a **cardinality explosion**: Prometheus memory usage spikes exponentially until the process crashes (OOM) or scraping grinds to a halt.

`PrometheusMetricsRecorder` enforces runtime cardinality guards that throw `CardinalityGuardError`:

1. **Forbidden Label Keys**: Rejects label keys known to contain unbounded identifiers (e.g., `userId`, `user_id`, `sub`, `email`, `token`, `sessionId`, `ip`, `trace_id`).
2. **Unbounded Value Detection**: Rejects values that match UUID formats (`/^[0-9a-f]{8}-.../`), valid email addresses (`user@domain.com`), JWT tokens, or strings longer than 120 characters.
3. **Metric Stream Ceiling**: Caps the maximum number of distinct label permutations allowed per metric (default: 1000) to protect against accidental cardinality leakage under heavy production load.

```typescript
import { PrometheusMetricsRecorder } from "@verixa/observability";

const recorder = new PrometheusMetricsRecorder();

// OK: Low-cardinality discrete dimensions
recorder.incrementCounter("verixa_http_requests_total", {
  method: "GET",
  route: "/users/:id",
  status_class: "2xx",
});

// THROW CardinalityGuardError: Unbounded label key
recorder.incrementCounter("verixa_http_requests_total", {
  userId: "12345",
});

// THROW CardinalityGuardError: UUID in label value
recorder.incrementCounter("verixa_events_total", {
  entity_id: "a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d",
});
```

---

## 4. HTTP Request Metrics Middleware

Located at `apps/api/src/plugins/http-metrics.ts` and re-exported at `apps/api/plugins/http-metrics.ts`.

Fastify request lifecycle hooks automatically instrument every HTTP endpoint without requiring per-route boilerplate.

### The Four Golden Signals

As outlined in the Google SRE handbook, the four golden signals of monitoring are latency, traffic, errors, and saturation. Verixa's HTTP middleware captures all four:

| Signal         | Metric Name                                      | Type      | Description                                               |
| -------------- | ------------------------------------------------ | --------- | --------------------------------------------------------- |
| **Traffic**    | `verixa_http_requests_total`                     | Counter   | Total count of handled requests                           |
| **Latency**    | `verixa_http_request_duration_seconds`           | Histogram | Execution duration from request arrival to response flush |
| **Errors**     | `verixa_http_requests_total{status_class="5xx"}` | Counter   | Measured via the `status_class` label (`4xx`, `5xx`)      |
| **Saturation** | `verixa_http_in_flight_requests`                 | Gauge     | Currently executing in-flight HTTP requests               |

### Fastify Route Template vs. Raw Path

A common error in HTTP metrics middleware is labeling requests with the raw URL path (e.g., `req.url` -> `/users/12345`). Since user IDs and UUIDs vary with every customer, this causes immediate metric cardinality degradation.

Verixa extracts `request.routeOptions.url`, which contains Fastify's route schema pattern:

- A request to `/users/98765` is recorded with `route="/users/:id"`.
- A request to `/organizations/org_1/members/usr_2` is recorded with `route="/organizations/:orgId/members/:memberId"`.
- Requests to unregistered endpoints (404s) are recorded with `route=":unmatched"`, preventing attackers from generating infinite metrics by hitting random URLs.

### Hook Lifecycle

```
Client Request
      │
      ▼
onRequest Hook:
  ├─ Capture start time: process.hrtime.bigint()
  └─ inFlightRequests++ -> setGauge("verixa_http_in_flight_requests", count)
      │
      ▼
Route Execution & Response
      │
      ▼
onResponse Hook:
  ├─ inFlightRequests-- -> setGauge("verixa_http_in_flight_requests", count)
  ├─ duration = (now - start) / 1e9
  ├─ recordHistogram("verixa_http_request_duration_seconds", duration, { method, route, status_class })
  └─ incrementCounter("verixa_http_requests_total", 1, { method, route, status_class })
```

---

## 5. OpenTelemetry Bootstrap

Tracing setup lives in `packages/observability/infrastructure/otel-bootstrap.ts` (from #592): `bootstrapOtel()` with `otelConfigFromAppConfig()` derives exporter, sampling and resource attributes from the validated app config (`OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_SERVICE_NAME`, `OTEL_TRACES_SAMPLER_RATE`, ...), and `validateOtelBootstrapConfig()` rejects a bad combination at start-up.

The API does not start tracing yet. When it does, the bootstrap has to run before any instrumented module (`node:http`, Fastify, Prisma) is imported, because auto-instrumentation patches those modules as they load; an `--import` entry point is the usual way to guarantee that order.

## Dashboards-as-Code

Grafana dashboards in Verixa are authored as version-controlled JSON files under `infra/observability/dashboards/` and provisioned automatically into Grafana via `infra/observability/grafana-provisioning/`.

### Why Dashboards-as-Code?

Manually clicked-together Grafana dashboards drift silently, cannot be code-reviewed, and vanish during disaster recovery. Storing dashboard definitions alongside application code gives observability the same guarantees as infrastructure-as-code:

- **Reproducibility**: `docker compose` boots a fresh Grafana instance with datasources and dashboards already wired and populated from live Prometheus metrics.
- **Reviewability**: every PromQL query, threshold, and panel layout change goes through the same pull request review as application code.
- **Disaster recovery**: losing a Grafana volume loses zero dashboard definitions because `editable: false` and `allowUiUpdates: false` keep git as the single source of truth.

### Included Dashboards

| File                                                      | Coverage                                                                                                                                                       |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `infra/observability/dashboards/http-golden-signals.json` | HTTP golden signals (Latency p50/p95/p99, Traffic req/s, 4xx/5xx Errors, Event Loop & Heap Saturation) and `/health` service `up` status                       |
| `infra/observability/dashboards/business-metrics.json`    | Identity registrations, auth login outcomes, active sessions & token revocations, verification attempts, audit log throughput, and readiness dependency health |

### Running Locally

Start Prometheus and Grafana alongside the base development stack:

```bash
docker compose -f docker-compose.yml -f infra/docker/docker-compose.observability.yml up
```

Or start the observability stack standalone to verify provisioning:

```bash
docker compose -f infra/docker/docker-compose.observability.yml up
```

- **Grafana**: `http://localhost:3001` (default credentials `admin` / `admin`, override via `GRAFANA_ADMIN_USER` and `GRAFANA_ADMIN_PASSWORD`)
- **Prometheus**: `http://localhost:9090`

### Rejected Alternatives

- **Manual Grafana UI state with periodic JSON exports**: rejected because ad-hoc edits in the UI diverge from git and break reproducibility.
- **Jsonnet / Grafonnet**: rejected for now to avoid introducing a separate compiler toolchain (`jsonnet`, `jb`) for contributors; plain Grafana JSON is directly diffable, validated in CI by `tests/ci/observability-dashboards.spec.ts`, and requires zero extra local dependencies.

## 6. Pillars Cross-Linking: Correlation ID & Trace ID Linkage

Located at `packages/observability/infrastructure/request-context.ts` and `apps/api/src/plugins/request-context.ts`.

### The Three Pillars Disconnection Problem

Historically, logging, metrics, and tracing operate as isolated silos:

1. Logs show what happened locally in human-readable messages.
2. Metrics show high-level aggregates (e.g. 5xx rate spiked to 12%).
3. Distributed traces show cross-network timings between microservices.

Without an unambiguous linkage identifier, triaging an incident is painfully slow: an operator sees a 500 error in Prometheus, finds a user's `X-Request-Id` in customer support, but cannot find the matching distributed trace in Jaeger/Tempo or the matching database log line.

### Unified Linkage Architecture

Verixa solves this by binding the OpenTelemetry `traceId` and the HTTP correlation `requestId` together in an asynchronous context (`AsyncLocalStorage`):

```
HTTP Request (Inbound headers: X-Request-Id, traceparent, X-Trace-Id)
                       │
                       ▼
             [request-context plugin]
  ┌──────────────────────────────────────────────────┐
  │ 1. Validate/generate correlation ID (UUID)       │
  │ 2. Extract/inherit W3C traceparent or OTel span  │
  │ 3. Store in AsyncLocalStorage RequestContext     │
  └────────────────────┬─────────────────────────────┘
                       │
        ┌──────────────┴──────────────┐
        ▼                             ▼
┌────────────────┐            ┌────────────────┐
│ Structured Log │            │ Error Response │
│ Mixin Injection│            │ & Headers Echo │
└───────┬────────┘            └───────┬────────┘
        │                             │
        ▼                             ▼
  {"level": 50,                 HTTP 500 Internal Error
   "msg": "DB fail",            Headers:
   "req": {"id": "corr-1"},       X-Request-Id: corr-1
   "trace": {"id": "trace-1"}}    X-Trace-Id: trace-1
                                Body:
                                {"error": {
                                   "requestId": "corr-1",
                                   "traceId": "trace-1"
                                }}
```

### Correlation ID (`X-Request-Id`)

Every response carries an `X-Request-Id`, including ones no route produced: 404s, undecodable URLs, malformed bodies, refused origins, CORS preflights and rate-limited requests. `registerRequestContext` is therefore the first hook `buildApp` registers, since CORS and rate limiting can both answer a request themselves. The exceptions are responses sent without a request to identify: bytes Node's HTTP parser rejects, and the 503 Fastify writes directly once the server has begun closing.

| Inbound `X-Request-Id`           | What happens                                     |
| -------------------------------- | ------------------------------------------------ |
| A UUID, any version              | Reused, so a caller can follow its own ID        |
| Missing                          | A UUID v4 is generated                           |
| Anything else, or a repeated one | Ignored, and a UUID v4 is generated in its place |

The header comes from whoever sent the request, and its value is copied into log lines, error bodies and requests to other services. Trusted verbatim, it would let a caller write forged fields into logs, send values of any size to downstream systems, or give unrelated requests one shared label.

> **Rejected alternatives:** _escaping or truncating_ a malformed ID leaves an identifier that matches neither what the caller sent nor anything searchable. _Answering 400_ would fail a login over a tracing header. Generating a new ID and returning it in the response costs the caller nothing.

### Context Propagation via `AsyncLocalStorage`

Rather than threading `requestId` and `traceId` through every use case, entity, and domain service signature, `runWithRequestContext` stores request metadata in Node's native `AsyncLocalStorage`.

```typescript
import { runWithRequestContext, getCorrelationId, getActiveTraceId } from "@verixa/observability";

await runWithRequestContext(
  { correlationId: "req-123", traceId: "4bf92f3577b34da6a3ce929d0e0e4736" },
  async () => {
    // Accessible anywhere in the call stack across async boundaries:
    const corrId = getCorrelationId(); // "req-123"
    const traceId = getActiveTraceId(); // "4bf92f3577b34da6a3ce929d0e0e4736"
  },
);
```

The context has four well-known fields, declared in `packages/observability/domain/request-context.ts`: `correlationId` and `route`, set when the request arrives; `traceId`, when one is known; and `actorId`, added with `bindRequestContext` once the caller is authenticated.

Three rules keep it safe to use anywhere:

- **Outside a request, every getter returns `undefined` and `bindRequestContext` does nothing.** Startup code, scripts and tests share code with request handlers, and a logger that threw because there was no request would be worse than one that logged without an ID.
- **`runWithRequestContext` copies the object it is given.** Requests are interleaved on one thread, so two of them started from the same object would otherwise overwrite each other's `actorId`, and one user's actions would be logged under another's name.
- **The `AsyncLocalStorage` instance is private to `request-context.ts`.** Code that could reach it could also call `disable()` or `enterWith()` on it, and nothing outside the file should need to change if the mechanism does.

> **Rejected alternative:** a module-level "current request" variable. It works until the first `await`, when another request replaces it. The interleaving test in `request-context.spec.ts` makes 200 requests write before any of them reads, which is exactly the case such a variable gets wrong.

### Propagation to Outbound Calls and Background Jobs

`AsyncLocalStorage` follows a request through this process and no further. At each point where work leaves it, the ID has to be written into whatever crosses the boundary:

| Boundary                | Mechanism                                                                                    | Carried in                        |
| ----------------------- | -------------------------------------------------------------------------------------------- | --------------------------------- |
| Outbound HTTP           | `createCorrelatedFetch` (`packages/observability/infrastructure/http-client-correlation.ts`) | `X-Request-Id` header             |
| Enqueueing notification | `CorrelatedDeliveryQueue` (`packages/notifications/infrastructure/job-correlation.ts`)       | `correlationId` in the payload    |
| Worker picking it up    | `runCorrelatedJob` (same file)                                                               | Request context, from the payload |

`HttpNotificationSender`, `HttpCaptchaVerifier` and `HttpGeoIpResolver` wrap whatever `fetch` they are given, so no call site has to remember the header. A new HTTP adapter should do the same in its constructor.

```typescript
const queue = new CorrelatedDeliveryQueue(brokerQueue);
await queue.enqueue(message); // payload now has the current request's correlationId

// In the worker, possibly another process, after the request has finished:
await runCorrelatedJob(job, () => sender.send(job)); // logs and headers carry the same ID
```

- **Work that no request started gets a new ID**, so a scheduled job's log lines can still be grouped. It is never `undefined`.
- **An ID already in a payload is kept.** Replaying a dead letter leads back to the request that first sent it, not to the operator who replayed it.
- **The OpenTelemetry exporter is not wrapped.** It sends batches of spans from many requests, so no single ID would be true of them.

> **Rejected alternatives:** _patching the global `fetch`_ would also add the header to calls made by third-party libraries, where nobody would think to look for it. _Relying on `AsyncLocalStorage` for jobs_ works with an in-memory queue in a test and silently stops working with a real broker, because the context is not part of what gets serialized.

### Automatic Pino Mixin Injection

`createContextualLogger` configures Pino with a dynamic `mixin` function. Whenever any subsystem calls `logger.info("message")`, the logger inspects `getRequestContext()` and injects:

- `req.id`: Correlation ID (`requestId`).
- `trace.id`: OpenTelemetry trace identifier (`traceId`).
- `actor.id`: Authenticated principal ID if authenticated.
- `route`: Route pattern being served.

Fastify writes its "incoming request" line before any hook runs, so `RequestContextLogController` supplies the context for that one.

> **Design Decision & Rejected Alternative:** We rejected explicitly passing the logger as a parameter into every domain function or attaching IDs manually at every `logger.info` invocation. Manual attachment is error-prone, violates domain cleanliness, and invariably leads to unlinked log lines during unexpected exceptions.

### Structured Logging Field Reference

`createContextualLogger` adds these to every record written while a request is being served, whichever module writes it. The code that logs passes none of them:

| Field      | Meaning                                                       | Also emitted as |
| ---------- | ------------------------------------------------------------- | --------------- |
| `req.id`   | Correlation ID of the request.                                | `correlationId` |
| `trace.id` | OpenTelemetry trace ID.                                       | `traceId`       |
| `actor.id` | Authenticated user or API key.                                | `actorId`       |
| `route`    | Route pattern, such as `/users/:id`; never the requested URL. | —               |

`actor.id` appears once the caller is authenticated, and `trace.id` when a trace is active. `route` is the pattern, not the URL, so one query finds every call to `/users/:id` and nothing from a query string reaches it; a request that matched no route is logged as `:unmatched`. The older spellings are still emitted so that existing queries keep working, but new code and new queries should use the first column.

Everything else a log call passes has to be one of these:

| Field          | Meaning                                                                         |
| -------------- | ------------------------------------------------------------------------------- |
| `event.name`   | What happened, as a stable machine-readable name.                               |
| `err`          | The error, serialized by pino.                                                  |
| `metadata`     | String details that belong to one event.                                        |
| `auth.status`  | Outcome of an authentication attempt.                                           |
| `bypassEvent`  | Why a request was exempt from rate limiting.                                    |
| `cspReport`    | Summary of a browser's CSP violation report.                                    |
| `plugin`       | Name of the plugin concerned.                                                   |
| `hook`         | Plugin hook that was running.                                                   |
| `signal`       | Process signal received.                                                        |
| `timeoutMs`    | Time limit that applied, in milliseconds.                                       |
| `drainDelayMs` | Wait between failing readiness and closing, in milliseconds.                    |
| `durationMs`   | How long the operation took, in milliseconds.                                   |
| `sql`          | SQL text of a slow query, with placeholders.                                    |
| `params`       | Parameters of a slow query, with secrets redacted.                              |
| `target`       | Database component that reported a slow query.                                  |
| `type`         | Name of an audit export or anchor funding alert. Other events use `event.name`. |
| `format`       | File format of an audit export.                                                 |
| `recordCount`  | Number of entries in an audit export.                                           |
| `truncated`    | Whether an audit export stopped at its size limit.                              |
| `context`      | Caller's details about an audit export, as escaped JSON.                        |
| `kind`         | Reason for an anchor funding alert.                                             |
| `network`      | Stellar network.                                                                |
| `publicKey`    | Stellar account.                                                                |
| `availableXlm` | Spendable balance, in XLM.                                                      |
| `thresholdXlm` | Balance below which an alert is raised, in XLM.                                 |
| `message`      | Description of an anchor funding alert.                                         |
| `observedAt`   | When the balance was read.                                                      |

The names are declared in `packages/observability/domain/log-fields.ts`, and `tests/ci/log-field-taxonomy.spec.ts` reads every log call in `apps/` and `packages/` and fails on any other name. It also fails on fields it cannot read, such as a spread or a variable, because those are how an unlisted name gets in unnoticed:

```typescript
logger.info({ userId }, "session revoked"); // fails: "userId" is not in the log field taxonomy
logger.info({ ...details }, "session revoked"); // fails: field name is hidden by a spread
logger.info({ "event.name": "session.revoked", "actor.id": userId }, "session revoked"); // passes
```

To log something new, reuse a name if one fits. Otherwise add it, with its meaning, to `log-fields.ts` and to the table above.

One JSON object per line is only half of what makes logs searchable. If the same person is `userId` in one record, `user_id` in another and `actor` in a third, finding what they did takes three queries, and nobody knows there is a fourth.

> **Rejected alternatives:** _dropping unknown fields at runtime_ loses the detail someone was trying to record, and only shows up during an incident. _Restricting the logger's TypeScript type_ does not reach `request.log`, whose type belongs to Fastify, and would not stop a spread.

---

## 7. Health Check System & Dependency Probes

Located at `packages/observability/application/health-check-registry.ts` and `apps/api/src/routes/health.ts`.

### Liveness vs. Readiness Probes

Container orchestrators (Kubernetes, AWS ECS, Nomad) require distinct signals to manage pod lifecycles:

| Probe         | Endpoint            | Behaviour                                                                                | Orchestrator Action on Failure                                      |
| :------------ | :------------------ | :--------------------------------------------------------------------------------------- | :------------------------------------------------------------------ |
| **Liveness**  | `GET /health/live`  | Process is up, event loop responsive, no deadlocks. Does NOT ping external dependencies. | Kill container and restart it.                                      |
| **Readiness** | `GET /health/ready` | Verifies critical dependencies (PostgreSQL via `SELECT 1`, Redis via `PING`).            | Remove pod from service load balancer traffic pool; do NOT restart. |

> **Critical Operational Warning:** Never check external databases or caches inside the **liveness** endpoint (`/health/live`). If a database experiences a transient outage or restart, checking it in liveness causes every single API pod to restart simultaneously, triggering a catastrophic crash loop and preventing graceful recovery.

### Health Check Registry & Timeouts

The `HealthCheckRegistry` manages registered dependency checks with strict per-check timeout bounding:

```typescript
import {
  HealthCheckRegistry,
  createPostgresHealthCheck,
  createRedisHealthCheck,
} from "@verixa/observability";

const registry = new HealthCheckRegistry({ defaultTimeoutMs: 3000 });

registry.register("postgres", createPostgresHealthCheck(prismaClient));
registry.register("redis", createRedisHealthCheck(redisClient));

const report = await registry.check();
// report.status === "healthy" | "degraded"
```

- When all dependencies succeed: HTTP 200 OK.
- When any dependency fails or exceeds the timeout (e.g. 3000ms): HTTP 503 Service Unavailable with details specifying the degraded service and error message.

---

## 8. Composition Root Wiring & Environment Tiers

Located at `apps/api/src/composition/observability.ts` and `apps/api/src/composition-root.ts`.

Cross-cutting infrastructure must be instantiated once at the composition root and injected into application services.

### Environment Matrix

| Component         | Production / Staging                           | Test (`NODE_ENV === 'test'`)              |
| :---------------- | :--------------------------------------------- | :---------------------------------------- |
| **Logger**        | Pino structured JSON output with context mixin | Pino silent or minimal logger             |
| **Metrics**       | `PrometheusMetricsRecorder`                    | `NoopMetricsRecorder` (in-memory capture) |
| **Tracing**       | Not started yet (see section 5)                | Not started                               |
| **Health Checks** | Live Prisma (`SELECT 1`) & Redis (`PING`)      | Memory stub health checks                 |
| **`/metrics`**    | Served only when `METRICS_ENABLED=true`        | Not served                                |

For a step-by-step tutorial on adding observability to a new service following Verixa conventions, see [Tutorial: Adding Observability to a Service](./tutorials/adding-observability-to-a-service.md).

---

## 9. Log Level Operations

`LogLevelPolicy` (`packages/observability/application/log-level-policy.ts`) decides the API logger's level.

| `NODE_ENV`    | Level when `LOG_LEVEL` is unset |
| :------------ | :------------------------------ |
| `development` | `debug`                         |
| `production`  | `info`                          |

An explicit `LOG_LEVEL` always wins. Under `NODE_ENV=test` the API logger is `silent`.

### Raising verbosity during an incident

Set `LOG_LEVEL_OPERATOR_ORGANIZATION_ID`, then give the on-call role in that organization the `observability:log-level` permission. Callers authenticate with an access token.

```bash
curl -X PUT http://localhost:3000/admin/log-level \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"level":"debug","durationSeconds":600}'
```

```json
{
  "baseLevel": "info",
  "effectiveLevel": "debug",
  "override": { "actorId": "usr_123", "expiresAt": "2026-01-01T12:10:00.000Z" }
}
```

`GET /admin/log-level` shows the current state and `DELETE /admin/log-level` reverts early. The default duration is 15 minutes and the maximum is one hour. Setting an override, clearing it and letting it expire are each written to the audit log.

### Why it is temporary and restricted

Debug logging costs storage and widens what can be disclosed through logs, so leaving it on permanently was rejected. An override always expires, and it can only add detail: an endpoint that could silence logs would be a way to hide activity. The level applies to the whole process, so tenant administrators are not allowed to change it. Trusting the `x-user-id` and `x-organization-id` headers was rejected for the same reason.

### Limits

- The override lives in one process. With several replicas, a request changes only the replica that serves it, and a restart drops it. A shared store was rejected for now because it adds a Redis dependency to logging.
- Loggers that are already bound to an in-flight request, and the separate database logger, keep their level.
