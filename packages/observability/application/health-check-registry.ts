export type DependencyStatus = "up" | "down";

export interface DependencyCheckResult {
  readonly status: DependencyStatus;
  readonly latencyMs: number;
  readonly message?: string;
  readonly error?: string;
}

export interface HealthCheckResult {
  readonly status: "healthy" | "unhealthy";
  readonly timestamp: string;
  readonly durationMs: number;
  readonly dependencies: Readonly<Record<string, DependencyCheckResult>>;
}

export type DependencyCheckFn = (signal?: AbortSignal) => Promise<void>;

export interface DependencyCheckRegistration {
  readonly name: string;
  readonly check: DependencyCheckFn;
  readonly timeoutMs?: number;
  readonly required?: boolean;
}

export interface HealthCheckRegistryOptions {
  readonly defaultTimeoutMs?: number;
}

/** Snapshot of the Postgres pool used to decide whether readiness still has headroom. */
export interface DatabasePoolStats {
  readonly totalCount: number;
  readonly idleCount: number;
  readonly waitingCount: number;
  readonly maxCount: number;
}

/** Active connections as a percentage of the configured pool maximum. */
export function poolUtilizationPercent(stats: DatabasePoolStats): number {
  if (!Number.isFinite(stats.maxCount) || stats.maxCount <= 0) {
    return 0;
  }
  const idleCount = Math.max(0, stats.idleCount);
  const activeCount = Math.max(0, stats.totalCount - idleCount);
  return (activeCount / stats.maxCount) * 100;
}

/**
 * Registry orchestrating liveness/readiness dependency health probes with bounded timeouts.
 *
 * Designed to prevent "probe failure storms": if a dependency hangs, the probe will terminate
 * deterministically within its configured bounded timeout rather than exhausting container
 * probe budgets or blocking orchestrator checks.
 */
export class HealthCheckRegistry {
  private readonly checks = new Map<string, DependencyCheckRegistration>();
  private readonly defaultTimeoutMs: number;
  private draining = false;

  constructor(options: HealthCheckRegistryOptions = {}) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 2000;
  }

  /**
   * Registers a named dependency health check probe.
   */
  register(registration: DependencyCheckRegistration): void {
    this.checks.set(registration.name, registration);
  }

  /**
   * Unregisters a dependency health check by name.
   */
  unregister(name: string): boolean {
    return this.checks.delete(name);
  }

  /**
   * Returns all currently registered dependency names.
   */
  getRegisteredNames(): string[] {
    return Array.from(this.checks.keys());
  }

  /**
   * Marks this instance as draining so readiness fails before the HTTP server
   * stops accepting connections. Liveness deliberately ignores this flag: the
   * process is still alive and finishing in-flight work.
   */
  beginDraining(): void {
    this.draining = true;
  }

  isDraining(): boolean {
    return this.draining;
  }

  /**
   * Executes all registered dependency checks in parallel with bounded timeouts.
   * Returns a HealthCheckResult containing per-dependency latencies and status.
   */
  async check(timeoutMsOverride?: number): Promise<HealthCheckResult> {
    const overallStart = performance.now();
    const timestamp = new Date().toISOString();

    if (this.draining) {
      return {
        status: "unhealthy",
        timestamp,
        durationMs: 0,
        dependencies: {
          draining: {
            status: "down",
            latencyMs: 0,
            error: "Instance is draining and no longer accepting new traffic",
          },
        },
      };
    }

    const registrations = Array.from(this.checks.values());
    const dependencyResults: Record<string, DependencyCheckResult> = {};

    let hasUnhealthyRequiredDependency = false;

    await Promise.all(
      registrations.map(async (reg) => {
        const timeoutMs = reg.timeoutMs ?? timeoutMsOverride ?? this.defaultTimeoutMs;
        const required = reg.required !== false;

        const checkStart = performance.now();
        const controller = new AbortController();

        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            controller.abort();
            reject(
              new Error(`Dependency health check for '${reg.name}' timed out after ${timeoutMs}ms`),
            );
          }, timeoutMs);
        });

        try {
          await Promise.race([reg.check(controller.signal), timeoutPromise]);
          const latencyMs = Math.round(performance.now() - checkStart);
          dependencyResults[reg.name] = {
            status: "up",
            latencyMs,
          };
        } catch (err: unknown) {
          const latencyMs = Math.round(performance.now() - checkStart);
          const errorMessage = err instanceof Error ? err.message : String(err);

          dependencyResults[reg.name] = {
            status: "down",
            latencyMs,
            error: errorMessage,
          };

          if (required) {
            hasUnhealthyRequiredDependency = true;
          }
        } finally {
          if (timeoutHandle !== undefined) {
            clearTimeout(timeoutHandle);
          }
        }
      }),
    );

    const overallDuration = Math.round(performance.now() - overallStart);

    return {
      status: hasUnhealthyRequiredDependency ? "unhealthy" : "healthy",
      timestamp,
      durationMs: overallDuration,
      dependencies: dependencyResults,
    };
  }
}

/**
 * Creates a standard health check registration for a Prisma / PostgreSQL database connection.
 *
 * When `poolStats` is supplied, the check fails before issuing a query if
 * active connections exceed the configured utilization threshold. Failing
 * before the query matters under saturation: `SELECT 1` would otherwise queue
 * behind the exhausted pool and delay the readiness response.
 */
export function createPostgresHealthCheck(
  prisma: { $queryRaw: (template: TemplateStringsArray) => Promise<unknown> },
  options: {
    timeoutMs?: number;
    required?: boolean;
    poolStats?: (() => DatabasePoolStats | undefined) | undefined;
    poolUtilizationThresholdPercent?: number | undefined;
  } = {},
): DependencyCheckRegistration {
  return {
    name: "postgres",
    timeoutMs: options.timeoutMs ?? 2000,
    required: options.required ?? true,
    check: async () => {
      const stats = options.poolStats?.();
      if (stats !== undefined) {
        const utilization = poolUtilizationPercent(stats);
        const threshold = options.poolUtilizationThresholdPercent ?? 80;
        if (utilization > threshold) {
          const activeCount = Math.max(0, stats.totalCount - Math.max(0, stats.idleCount));
          throw new Error(
            `Postgres pool utilization ${utilization.toFixed(0)}% ` +
              `(${String(activeCount)}/${String(stats.maxCount)} active, ` +
              `${String(stats.waitingCount)} waiting) exceeds the ${String(threshold)}% readiness threshold`,
          );
        }
      }

      // Tagged template safe query
      await prisma.$queryRaw`SELECT 1`;
    },
  };
}

/**
 * Creates a standard health check registration for a Redis instance.
 */
export function createRedisHealthCheck(
  redis: { ping: () => Promise<string> },
  options: { timeoutMs?: number; required?: boolean } = {},
): DependencyCheckRegistration {
  return {
    name: "redis",
    timeoutMs: options.timeoutMs ?? 2000,
    required: options.required ?? true,
    check: async () => {
      const response = await redis.ping();
      if (response !== "PONG") {
        throw new Error(`Unexpected Redis ping response: ${response}`);
      }
    },
  };
}
