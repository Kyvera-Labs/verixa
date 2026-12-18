export {
  bootstrapOtel,
  ErrorAwareRatioSampler,
  NoopSpanExporter,
  OtelBootstrapError,
  OtlpSpanExporter,
  otelConfigFromAppConfig,
  validateOtelBootstrapConfig,
} from "./infrastructure/otel-bootstrap.js";
export type {
  OtelBootstrapConfig,
  OtelBootstrapHandle,
  OtelResourceAttributes,
  SamplingDecision,
  SpanExporter,
  SpanRecord,
  SpanStatusCode,
  TraceSampler,
} from "./infrastructure/otel-bootstrap.js";

export type {
  MetricLabelValue,
  MetricLabels,
  MetricsRecorder,
} from "./application/ports/metrics.js";

export {
  NoopMetricsRecorder,
  type NoopMetricsRecorderOptions,
  type RecordedMetricCall,
} from "./infrastructure/noop-metrics-recorder.js";

export {
  CardinalityGuardError,
  DEFAULT_LATENCY_BUCKETS,
  InvalidMetricNameError,
  PrometheusMetricsRecorder,
  getSharedRegistry,
  resetSharedRegistry,
  type PrometheusMetricsRecorderOptions,
} from "./infrastructure/prometheus-metrics-recorder.js";

export {
  bindRequestContext,
  clearRequestContext,
  getActiveTraceId,
  getCorrelationId,
  getRequestContext,
  getTraceId,
  requestContextStorage,
  runWithRequestContext,
  type RequestContextData,
} from "./infrastructure/request-context.js";
export {
  DEFAULT_REDACT_PATHS,
  createContextualLogger,
  type ContextualLoggerOptions,
  type Logger,
} from "./infrastructure/logger.js";
export {
  HealthCheckRegistry,
  createPostgresHealthCheck,
  createRedisHealthCheck,
  poolUtilizationPercent,
  type DatabasePoolStats,
  type DependencyCheckFn,
  type DependencyCheckRegistration,
  type DependencyCheckResult,
  type DependencyStatus,
  type HealthCheckRegistryOptions,
  type HealthCheckResult,
} from "./application/health-check-registry.js";
