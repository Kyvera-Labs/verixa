import {
  createPostgresHealthCheck,
  createRedisHealthCheck,
  HealthCheckRegistry,
} from "@verixa/observability";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import { registerHealthRoutes } from "./health.js";

interface HealthCheckReport {
  status: string;
  timestamp: string;
  durationMs: number;
  dependencies: Record<string, { status: string; durationMs: number; error?: string }>;
}

describe("Health routes (/health/live, /health, /health/ready)", () => {
  it("GET /health/live returns 200 OK without executing dependency checks", async () => {
    const app = Fastify();
    registerHealthRoutes(app);
    await app.ready();

    const res = await app.inject({ method: "GET", url: "/health/live" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });

    await app.close();
  });

  it("GET /health returns 200 OK for backward compatibility", async () => {
    const app = Fastify();
    registerHealthRoutes(app);
    await app.ready();

    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });

    await app.close();
  });

  it("GET /health returns 503 while draining while /health/live remains 200", async () => {
    const app = Fastify();
    let draining = false;
    registerHealthRoutes(app, { isDraining: () => draining });
    await app.ready();

    draining = true;

    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(503);
    expect(health.json()).toEqual({ status: "draining" });

    const live = await app.inject({ method: "GET", url: "/health/live" });
    expect(live.statusCode).toBe(200);
    expect(live.json()).toEqual({ status: "ok" });

    await app.close();
  });

  it("GET /health/ready returns 200 OK when all dependencies are healthy", async () => {
    const app = Fastify();
    const registry = new HealthCheckRegistry();
    registry.register({
      name: "postgres",
      check: async () => {},
      required: true,
    });
    registry.register({
      name: "redis",
      check: () => Promise.resolve(),
      required: true,
    });

    registerHealthRoutes(app, { healthCheckRegistry: registry });
    await app.ready();

    const res = await app.inject({ method: "GET", url: "/health/ready" });
    expect(res.statusCode).toBe(200);
    const body = res.json<HealthCheckReport>();
    expect(body.status).toBe("healthy");
    expect(body.dependencies["postgres"]?.status).toBe("up");
    expect(body.dependencies["redis"]?.status).toBe("up");

    await app.close();
  });

  it("GET /health/ready returns 503 Service Unavailable when a required dependency fails", async () => {
    const app = Fastify();
    const registry = new HealthCheckRegistry();
    registry.register({
      name: "postgres",
      check: () => Promise.resolve(),
      required: true,
    });
    registry.register({
      name: "redis",
      check: () => Promise.reject(new Error("Redis cluster node down")),
      required: true,
    });

    registerHealthRoutes(app, { healthCheckRegistry: registry });
    await app.ready();

    const res = await app.inject({ method: "GET", url: "/health/ready" });
    expect(res.statusCode).toBe(503);
    const body = res.json<HealthCheckReport>();
    expect(body.status).toBe("unhealthy");
    expect(body.dependencies["postgres"]?.status).toBe("up");
    expect(body.dependencies["redis"]?.status).toBe("down");
    expect(body.dependencies["redis"]?.error).toContain("Redis cluster node down");

    await app.close();
  });

  it("GET /health/ready returns 503 while draining without running dependency checks", async () => {
    const app = Fastify();
    const check = vi.fn(() => Promise.resolve());
    const registry = new HealthCheckRegistry();
    registry.register({ name: "postgres", check, required: true });

    let draining = false;
    registerHealthRoutes(app, {
      healthCheckRegistry: registry,
      isDraining: () => draining,
    });
    await app.ready();

    draining = true;
    const res = await app.inject({ method: "GET", url: "/health/ready" });

    expect(res.statusCode).toBe(503);
    const body = res.json<HealthCheckReport & { status: string }>();
    expect(body.status).toBe("draining");
    expect(body.dependencies).toEqual({});
    expect(check).not.toHaveBeenCalled();

    await app.close();
  });

  it("GET /health/ready returns 503 within bounded timeout when a dependency hangs", async () => {
    const app = Fastify();
    const registry = new HealthCheckRegistry();
    registry.register({
      name: "hanging-db",
      timeoutMs: 50,
      check: async () => {
        await new Promise((r) => setTimeout(r, 5000));
      },
      required: true,
    });

    registerHealthRoutes(app, { healthCheckRegistry: registry });
    await app.ready();

    const start = performance.now();
    const res = await app.inject({ method: "GET", url: "/health/ready" });
    const duration = performance.now() - start;

    expect(duration).toBeLessThan(400); // Does not hang the probe
    expect(res.statusCode).toBe(503);
    const body = res.json<HealthCheckReport>();
    expect(body.status).toBe("unhealthy");
    expect(body.dependencies["hanging-db"]?.status).toBe("down");
    expect(body.dependencies["hanging-db"]?.error).toContain("timed out after 50ms");

    await app.close();
  });

  it("flips readiness on pool exhaustion while liveness and legacy health stay 200", async () => {
    const app = Fastify();
    const registry = new HealthCheckRegistry();
    registry.register(
      createPostgresHealthCheck(
        { $queryRaw: () => Promise.resolve() },
        {
          poolStats: () => ({ totalCount: 10, idleCount: 1, waitingCount: 2, maxCount: 10 }),
          poolUtilizationThresholdPercent: 80,
        },
      ),
    );
    registry.register(createRedisHealthCheck({ ping: () => Promise.resolve("PONG") }));

    registerHealthRoutes(app, { healthCheckRegistry: registry });
    await app.ready();

    const ready = await app.inject({ method: "GET", url: "/health/ready" });
    expect(ready.statusCode).toBe(503);
    const body = ready.json<HealthCheckReport>();
    expect(body.status).toBe("unhealthy");
    expect(body.dependencies["postgres"]?.status).toBe("down");
    expect(body.dependencies["postgres"]?.error).toContain("pool utilization 90%");

    const live = await app.inject({ method: "GET", url: "/health/live" });
    expect(live.statusCode).toBe(200);
    expect(live.json()).toEqual({ status: "ok" });

    const legacy = await app.inject({ method: "GET", url: "/health" });
    expect(legacy.statusCode).toBe(200);
    expect(legacy.json()).toEqual({ status: "ok" });

    await app.close();
  });

  it("flips readiness when Redis is unreachable without affecting liveness", async () => {
    const app = Fastify();
    const registry = new HealthCheckRegistry();
    registry.register(createPostgresHealthCheck({ $queryRaw: () => Promise.resolve() }));
    registry.register(
      createRedisHealthCheck({ ping: () => Promise.reject(new Error("ECONNREFUSED 6379")) }),
    );

    registerHealthRoutes(app, { healthCheckRegistry: registry });
    await app.ready();

    const ready = await app.inject({ method: "GET", url: "/health/ready" });
    expect(ready.statusCode).toBe(503);
    expect(ready.json<HealthCheckReport>().dependencies["redis"]?.status).toBe("down");

    const live = await app.inject({ method: "GET", url: "/health/live" });
    expect(live.statusCode).toBe(200);
    const legacy = await app.inject({ method: "GET", url: "/health" });
    expect(legacy.statusCode).toBe(200);

    await app.close();
  });

  it("returns 503 from readiness while draining but keeps liveness and legacy health at 200", async () => {
    const app = Fastify();
    const registry = new HealthCheckRegistry();
    registry.register(createPostgresHealthCheck({ $queryRaw: () => Promise.resolve() }));

    registerHealthRoutes(app, { healthCheckRegistry: registry });
    await app.ready();

    expect((await app.inject({ method: "GET", url: "/health/ready" })).statusCode).toBe(200);
    registry.beginDraining();

    const ready = await app.inject({ method: "GET", url: "/health/ready" });
    expect(ready.statusCode).toBe(503);
    expect(ready.json<HealthCheckReport>().dependencies["draining"]?.status).toBe("down");
    expect((await app.inject({ method: "GET", url: "/health/live" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);

    await app.close();
  });
});
