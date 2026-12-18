import type { HealthCheckRegistry } from "@verixa/observability";
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyTypeProvider,
  FastifyTypeProviderDefault,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerBase,
  RawServerDefault,
} from "fastify";

export interface HealthRouteOptions {
  readonly healthCheckRegistry?: HealthCheckRegistry | undefined;
  /**
   * Returns true once SIGTERM/SIGINT has started the shutdown drain window.
   * Readiness probes must fail during this window so load balancers stop routing
   * new traffic while in-flight requests finish. Liveness remains independent.
   */
  readonly isDraining?: (() => boolean) | undefined;
}

/**
 * Registers liveness (`/health/live`), the compatibility health check (`/health`), and
 * readiness (`/health/ready`).
 *
 * Liveness only checks that the event loop responds and never touches dependencies, so a transient
 * database blip does not restart every container. Readiness fails with 503 while the process is
 * draining, and otherwise pings the required dependencies (Postgres, Redis) with bounded timeouts
 * and returns 503 with per-dependency status unless all are up. `/health` mirrors readiness during
 * a drain so existing load-balancer checks stop sending traffic, while `/health/live` stays 200.
 */
export function registerHealthRoutes<
  Server extends RawServerBase = RawServerDefault,
  Request extends RawRequestDefaultExpression<Server> = RawRequestDefaultExpression<Server>,
  Reply extends RawReplyDefaultExpression<Server> = RawReplyDefaultExpression<Server>,
  Logger extends FastifyBaseLogger = FastifyBaseLogger,
  TypeProvider extends FastifyTypeProvider = FastifyTypeProviderDefault,
>(
  app: FastifyInstance<Server, Request, Reply, Logger, TypeProvider>,
  options: HealthRouteOptions = {},
): void {
  // Liveness endpoints (Kubernetes liveness probe)
  app.get("/health/live", (_request, reply) => {
    return reply.status(200).send({ status: "ok" });
  });

  // Backward-compatible alias for existing health probes
  app.get("/health", (_request, reply) => {
    if (options.isDraining?.() === true) {
      return reply.status(503).send({ status: "draining" });
    }
    return reply.status(200).send({ status: "ok" });
  });

  // Readiness endpoint (Kubernetes readiness probe)
  app.get("/health/ready", async (_request, reply) => {
    if (options.isDraining?.() === true) {
      // Do not run dependency checks while shutting down: their pools may already be closing,
      // and the load balancer only needs to know this instance should receive no new traffic.
      return reply.status(503).send({
        status: "draining",
        timestamp: new Date().toISOString(),
        durationMs: 0,
        dependencies: {},
      });
    }

    if (!options.healthCheckRegistry) {
      // If no registry is configured (e.g. lightweight test app), return ok
      return reply.status(200).send({
        status: "healthy",
        timestamp: new Date().toISOString(),
        durationMs: 0,
        dependencies: {},
      });
    }

    const result = await options.healthCheckRegistry.check();
    const statusCode = result.status === "healthy" ? 200 : 503;
    return reply.status(statusCode).send(result);
  });
}
