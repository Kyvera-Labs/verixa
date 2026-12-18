import { createPrismaClient } from "@verixa/database";
import { describe, expect, it } from "vitest";

import { databaseAvailability, testDatabaseUrl } from "../integration/helpers/database.js";

/**
 * Reproducible connection-pool checks for Issue 407. Excluded from CI because timing numbers are
 * machine-specific (see docs/performance/baseline.md); run with:
 *
 *   pnpm --filter @verixa/integration-tests test:load
 *
 * The first suite proves the retuned default pool completes the target load without exhaustion.
 * The second holds every connection and proves the configured pool timeout fails fast instead of
 * hanging indefinitely.
 */

const TARGET_OPERATIONS = 300;
const TARGET_CONCURRENCY = 50;
const TARGET_POOL_SIZE = 10;
const TARGET_POOL_TIMEOUT_SECONDS = 10;

interface LoadResult {
  readonly latenciesMs: readonly number[];
  readonly errors: readonly string[];
}

function percentile(sorted: readonly number[], value: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((value / 100) * sorted.length);
  const index = Math.min(Math.max(rank - 1, 0), sorted.length - 1);
  return sorted.at(index) ?? 0;
}

async function runLoad(
  operations: number,
  concurrency: number,
  operation: () => Promise<unknown>,
): Promise<LoadResult> {
  const latenciesMs: number[] = [];
  const errors: string[] = [];
  let next = 0;

  const worker = async (): Promise<void> => {
    while (next < operations) {
      next += 1;
      const started = performance.now();
      try {
        await operation();
        latenciesMs.push(performance.now() - started);
      } catch (error: unknown) {
        latenciesMs.push(performance.now() - started);
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { latenciesMs, errors };
}

const databaseAvailable = await databaseAvailability();

describe.skipIf(!databaseAvailable)("connection pool sizing (Issue 407)", () => {
  it("completes the concurrent target load without pool-exhaustion errors", async () => {
    const prisma = createPrismaClient(testDatabaseUrl(), {
      poolSize: TARGET_POOL_SIZE,
      poolTimeoutSeconds: TARGET_POOL_TIMEOUT_SECONDS,
    });

    try {
      await prisma.$connect();

      // Warm the pool and cache before collecting the samples, matching the benchmark convention.
      await Promise.all(
        Array.from({ length: TARGET_POOL_SIZE }, () =>
          prisma.user.findFirst({ select: { id: true } }),
        ),
      );

      const started = performance.now();
      const result = await runLoad(TARGET_OPERATIONS, TARGET_CONCURRENCY, () =>
        prisma.user.findFirst({ select: { id: true } }),
      );
      const elapsedMs = performance.now() - started;
      const sorted = [...result.latenciesMs].sort((a, b) => a - b);
      const rps = TARGET_OPERATIONS / (elapsedMs / 1000);

      process.stdout.write(
        `pool=${String(TARGET_POOL_SIZE)} concurrency=${String(TARGET_CONCURRENCY)} ` +
          `operations=${String(TARGET_OPERATIONS)} rps=${rps.toFixed(0)} ` +
          `p50=${percentile(sorted, 50).toFixed(2)}ms ` +
          `p95=${percentile(sorted, 95).toFixed(2)}ms ` +
          `p99=${percentile(sorted, 99).toFixed(2)}ms ` +
          `errors=${String(result.errors.length)}\n`,
      );

      expect(result.errors).toEqual([]);
      expect(result.latenciesMs).toHaveLength(TARGET_OPERATIONS);
    } finally {
      await prisma.$disconnect();
    }
  }, 180_000);

  it("fails fast with a pool timeout when every connection is occupied", async () => {
    const prisma = createPrismaClient(testDatabaseUrl(), {
      poolSize: 2,
      poolTimeoutSeconds: 1,
    });

    try {
      await prisma.$connect();

      let acquired = 0;
      let notifyBothAcquired = (): void => undefined;
      const bothAcquired = new Promise<void>((resolve) => {
        notifyBothAcquired = resolve;
      });
      let release = (): void => undefined;
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });

      const occupyConnection = (): Promise<unknown> =>
        prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT 1`;
          acquired += 1;
          if (acquired === 2) notifyBothAcquired();
          await hold;
        });

      const blockers = [occupyConnection(), occupyConnection()];
      await bothAcquired;

      try {
        await expect(prisma.$queryRaw`SELECT 1`).rejects.toThrow(
          /timeout exceeded when trying to connect/i,
        );
      } finally {
        release();
        await Promise.allSettled(blockers);
      }
    } finally {
      await prisma.$disconnect();
    }
  }, 30_000);
});
