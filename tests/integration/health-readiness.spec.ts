import { buildApp } from "@verixa/api/app";
import { buildContainer } from "@verixa/api/composition-root";
import type { PrismaClient } from "@verixa/database";
import supertest from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

interface HealthCheckReport {
  status: string;
  dependencies: Record<string, { status: string; error?: string }>;
}

/**
 * Exercises the readiness probe over HTTP with the real composition root and
 * health registry, changing only the dependency signals. This is the contract
 * an autoscaler or load balancer sees: readiness flips on pool saturation,
 * Redis loss, or drain, while liveness never does.
 */
describe("readiness signals independent of liveness", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("tracks pool exhaustion and recovery while liveness stays 200", async () => {
    let poolStats = { totalCount: 10, idleCount: 8, activeCount: 2, waitingCount: 0, maxCount: 10 };
    const fakePrisma = {
      auditLogEntry: {},
      anchorRecord: {},
      $queryRaw: vi.fn().mockResolvedValue([{ "?column?": 1 }]),
      $disconnect: vi.fn().mockResolvedValue(undefined),
    } as unknown as PrismaClient;
    const container = buildContainer(fakePrisma, {
      redis: { ping: () => Promise.resolve("PONG") },
      poolStats: () => poolStats,
    });
    const app = buildApp({ container });
    await app.ready();
    cleanups.push(async () => {
      await app.close();
      await container.dispose();
    });
    const request = supertest(app.server);

    expect((await request.get("/health/ready")).status).toBe(200);

    poolStats = { totalCount: 10, idleCount: 0, activeCount: 10, waitingCount: 4, maxCount: 10 };
    const exhausted = await request.get("/health/ready");
    expect(exhausted.status).toBe(503);
    expect(exhausted.body as HealthCheckReport).toMatchObject({ status: "unhealthy" });
    expect((exhausted.body as HealthCheckReport).dependencies.postgres?.error).toContain(
      "pool utilization 100%",
    );
    expect((await request.get("/health/live")).status).toBe(200);
    expect((await request.get("/health")).status).toBe(200);

    poolStats = { totalCount: 10, idleCount: 9, activeCount: 1, waitingCount: 0, maxCount: 10 };
    expect((await request.get("/health/ready")).status).toBe(200);
  });

  it("tracks Redis unavailability without affecting liveness", async () => {
    let redisUp = true;
    const fakePrisma = {
      auditLogEntry: {},
      anchorRecord: {},
      $queryRaw: vi.fn().mockResolvedValue([{ "?column?": 1 }]),
      $disconnect: vi.fn().mockResolvedValue(undefined),
    } as unknown as PrismaClient;
    const container = buildContainer(fakePrisma, {
      redis: {
        ping: () =>
          redisUp ? Promise.resolve("PONG") : Promise.reject(new Error("ECONNREFUSED 6379")),
      },
      poolStats: () => ({
        totalCount: 10,
        idleCount: 9,
        activeCount: 1,
        waitingCount: 0,
        maxCount: 10,
      }),
    });
    const app = buildApp({ container });
    await app.ready();
    cleanups.push(async () => {
      await app.close();
      await container.dispose();
    });
    const request = supertest(app.server);

    expect((await request.get("/health/ready")).status).toBe(200);

    redisUp = false;
    const unavailable = await request.get("/health/ready");
    expect(unavailable.status).toBe(503);
    expect((unavailable.body as HealthCheckReport).dependencies.redis?.status).toBe("down");
    expect((await request.get("/health/live")).status).toBe(200);
    expect((await request.get("/health")).status).toBe(200);

    redisUp = true;
    expect((await request.get("/health/ready")).status).toBe(200);
  });

  it("fails readiness during drain while liveness remains healthy", async () => {
    const fakePrisma = {
      auditLogEntry: {},
      anchorRecord: {},
      $queryRaw: vi.fn().mockResolvedValue([{ "?column?": 1 }]),
      $disconnect: vi.fn().mockResolvedValue(undefined),
    } as unknown as PrismaClient;
    const container = buildContainer(fakePrisma, {
      redis: { ping: () => Promise.resolve("PONG") },
      poolStats: () => ({
        totalCount: 10,
        idleCount: 9,
        activeCount: 1,
        waitingCount: 0,
        maxCount: 10,
      }),
    });
    const app = buildApp({ container });
    await app.ready();
    cleanups.push(async () => {
      await app.close();
      await container.dispose();
    });
    const request = supertest(app.server);

    container.observability?.healthCheckRegistry.beginDraining();

    const draining = await request.get("/health/ready");
    expect(draining.status).toBe(503);
    expect((draining.body as HealthCheckReport).dependencies.draining?.status).toBe("down");
    expect((await request.get("/health/live")).status).toBe(200);
    expect((await request.get("/health")).status).toBe(200);
  });
});
