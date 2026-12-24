import {
  createContextualLogger,
  createPostgresHealthCheck,
  createRedisHealthCheck,
  HealthCheckRegistry,
  NoopMetricsRecorder,
  PrometheusMetricsRecorder,
  type DatabasePoolStats,
  type Logger,
  type MetricsRecorder,
} from "@verixa/observability";

export interface ObservabilityContainer {
  readonly logger: Logger;
  readonly metricsRecorder: MetricsRecorder;
  readonly healthCheckRegistry: HealthCheckRegistry;
  readonly shutdown: () => Promise<void>;
}

export interface ObservabilityOptions {
  readonly serviceName?: string | undefined;
  readonly environment?: string | undefined;
  readonly logLevel?: string | undefined;
  readonly prisma?: { $queryRaw: (template: TemplateStringsArray) => Promise<unknown> } | undefined;
  readonly redis?: { ping: () => Promise<string> } | undefined;
  readonly poolStats?: (() => DatabasePoolStats | undefined) | undefined;
  readonly poolUtilizationThresholdPercent?: number | undefined;
  readonly metricsRecorder?: MetricsRecorder | undefined;
  readonly healthCheckTimeoutMs?: number | undefined;
}

/**
 * Composition root wiring for cross-cutting observability concerns.
 *
 * Coordinates:
 * 1. OpenTelemetry SDK initialization (with clean test no-op).
 * 2. Metrics recorder port adapter (Prometheus in production/development, Noop in tests).
 * 3. Contextual structured logger with correlation IDs and trace ID linkage.
 * 4. Health-check registry with bounded timeouts for PostgreSQL and Redis dependencies.
 */
export function createObservabilityComponents(
  options: ObservabilityOptions = {},
): ObservabilityContainer {
  const env = options.environment ?? process.env["NODE_ENV"] ?? "development";
  const isTest = env === "test";

  // Tracing is not started here yet: the OpenTelemetry bootstrap on main
  // (bootstrapOtel, #592) must run before instrumented modules load, which a
  // composition-time call cannot guarantee. See docs/guides/observability.md.

  // An injected recorder wins; otherwise Prometheus, or a no-op recorder under test.
  const metricsRecorder =
    options.metricsRecorder ??
    (isTest ? new NoopMetricsRecorder() : new PrometheusMetricsRecorder());

  const logger = createContextualLogger({
    name: options.serviceName ?? "verixa-api",
    level: options.logLevel ?? (isTest ? "silent" : "info"),
  });

  const healthCheckRegistry = new HealthCheckRegistry({
    defaultTimeoutMs: options.healthCheckTimeoutMs ?? 2000,
  });

  if (options.prisma) {
    healthCheckRegistry.register(
      createPostgresHealthCheck(options.prisma, {
        timeoutMs: options.healthCheckTimeoutMs ?? 2000,
        required: true,
        poolStats: options.poolStats,
        poolUtilizationThresholdPercent: options.poolUtilizationThresholdPercent,
      }),
    );
  }

  if (options.redis) {
    healthCheckRegistry.register(
      createRedisHealthCheck(options.redis, {
        timeoutMs: options.healthCheckTimeoutMs ?? 2000,
        required: true,
      }),
    );
  }

  return {
    logger,
    metricsRecorder,
    healthCheckRegistry,
    shutdown: () => Promise.resolve(),
  };
}
