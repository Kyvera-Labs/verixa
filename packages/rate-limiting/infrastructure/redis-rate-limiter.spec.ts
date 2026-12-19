import { NoopRateLimiter, type RateLimiter, type RateLimitKey } from "@verixa/shared-kernel";
import type { Redis } from "ioredis";
import { describe, expect, it } from "vitest";

import { RedisRateLimiter } from "./redis-rate-limiter.js";
import { defineContractTests } from "./testing/contract-test.js";

/**
 * Lightweight in-memory Redis command stub implementing `eval` (token bucket)
 * and `del` so contract & adapter tests run deterministically without Docker.
 */
function createFakeRedisClient(): Redis {
  const buckets = new Map<string, { tokens: number; lastRefillMs: number }>();

  const stub = {
    eval: (
      _script: string,
      _numKeys: number,
      redisKey: string,
      capacityStr: string,
      refillStr: string,
      requestedStr: string,
      nowMsStr: string,
    ): Promise<[number, string, number]> => {
      const capacity = Number(capacityStr);
      const refillRate = Number(refillStr);
      const requested = Number(requestedStr);
      const nowMs = Number(nowMsStr);

      let entry = buckets.get(redisKey);
      let currentTokens = capacity;
      if (entry) {
        currentTokens = entry.tokens;
        if (nowMs > entry.lastRefillMs) {
          const refilled = ((nowMs - entry.lastRefillMs) / 1000) * refillRate;
          currentTokens = Math.min(capacity, currentTokens + refilled);
        }
      }

      let allowed = 0;
      let timeToNextMs = 0;
      if (currentTokens >= requested) {
        allowed = 1;
        currentTokens -= requested;
        if (currentTokens < capacity) {
          const frac = currentTokens % 1;
          const needed = 1 - frac <= 0 ? 1 : 1 - frac;
          timeToNextMs = Math.ceil((needed / refillRate) * 1000);
        }
      } else {
        const deficit = requested - currentTokens;
        timeToNextMs = Math.ceil((deficit / refillRate) * 1000);
      }

      entry = { tokens: currentTokens, lastRefillMs: nowMs };
      buckets.set(redisKey, entry);
      return Promise.resolve([allowed, String(currentTokens), timeToNextMs]);
    },
    del: (...keys: string[]): Promise<number> => {
      let deleted = 0;
      for (const k of keys) {
        if (buckets.delete(k)) deleted += 1;
      }
      return Promise.resolve(deleted);
    },
  };

  return stub as unknown as Redis;
}

defineContractTests<RateLimiter>(
  [
    { name: "NoopRateLimiter", factory: () => new NoopRateLimiter() },
    {
      name: "RedisRateLimiter",
      factory: () => new RedisRateLimiter(createFakeRedisClient()),
    },
  ],
  (getPort) => {
    it("allows requests within limit and supports recordFailure and reset", async () => {
      const limiter = getPort();
      const key: RateLimitKey = { action: "login", identifier: "alice@example.com" };
      const res = await limiter.check(key);
      expect(res.allowed).toBe(true);
      expect(res.limit).toBeGreaterThan(0);
      await limiter.recordFailure(key);
      await limiter.reset(key);
      const afterReset = await limiter.check(key);
      expect(afterReset.allowed).toBe(true);
    });
  },
);

describe("RedisRateLimiter decisions and isolation (#299)", () => {
  it("denies requests once capacity is exhausted and restores after reset", async () => {
    const limiter = new RedisRateLimiter(createFakeRedisClient(), {
      policies: { login: { limit: 2, windowMs: 60_000 } },
      clock: () => 1_000_000,
    });
    const key: RateLimitKey = { action: "login", identifier: "bob@example.com" };

    expect((await limiter.check(key)).allowed).toBe(true);
    expect((await limiter.check(key)).allowed).toBe(true);
    const denied = await limiter.check(key);
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);

    await limiter.reset(key);
    expect((await limiter.check(key)).allowed).toBe(true);
  });

  it("isolates buckets by namespace", async () => {
    const limiter = new RedisRateLimiter(createFakeRedisClient(), {
      policies: { mfa: { limit: 1, windowMs: 60_000 } },
      clock: () => 1_000_000,
    });
    expect(
      (await limiter.check({ action: "mfa", identifier: "u1", namespace: "org-a" })).allowed,
    ).toBe(true);
    expect(
      (await limiter.check({ action: "mfa", identifier: "u1", namespace: "org-a" })).allowed,
    ).toBe(false);
    expect(
      (await limiter.check({ action: "mfa", identifier: "u1", namespace: "org-b" })).allowed,
    ).toBe(true);
  });
});
