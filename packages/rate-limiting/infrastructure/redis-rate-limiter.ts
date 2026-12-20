import type { RateLimiter, RateLimitKey, RateLimitResult } from "@verixa/shared-kernel";
import type { Redis } from "ioredis";

import { RedisBucketStore, type RedisBucketStoreOptions } from "./redis-bucket-store.js";

export interface RateLimitActionPolicy {
  readonly limit: number;
  readonly windowMs: number;
}

export const DEFAULT_REDIS_RATE_LIMIT_POLICIES: Record<
  RateLimitKey["action"],
  RateLimitActionPolicy
> = {
  login: { limit: 100, windowMs: 60_000 },
  register: { limit: 50, windowMs: 60_000 },
  "password-reset": { limit: 50, windowMs: 60_000 },
  "email-verification": { limit: 50, windowMs: 60_000 },
  mfa: { limit: 5, windowMs: 60_000 },
  "refresh-token": { limit: 60, windowMs: 60_000 },
  "api-key": { limit: 60, windowMs: 60_000 },
};

export interface RedisRateLimiterOptions extends RedisBucketStoreOptions {
  readonly policies?: Partial<Record<RateLimitKey["action"], RateLimitActionPolicy>> | undefined;
  readonly defaultPolicy?: RateLimitActionPolicy | undefined;
  readonly clock?: (() => number) | undefined;
}

/**
 * Redis-backed RateLimiter adapter satisfying the shared-kernel `RateLimiter` port.
 * Encapsulates `ioredis` and `RedisBucketStore` completely behind the port boundary.
 */
export class RedisRateLimiter implements RateLimiter {
  private readonly store: RedisBucketStore;
  private readonly client: Redis;
  private readonly policies: Partial<Record<RateLimitKey["action"], RateLimitActionPolicy>>;
  private readonly defaultPolicy: RateLimitActionPolicy;
  private readonly clock: () => number;

  constructor(client: Redis, options: RedisRateLimiterOptions = {}) {
    this.client = client;
    this.store = new RedisBucketStore(client, options);
    this.policies = options.policies ?? {};
    this.defaultPolicy = options.defaultPolicy ?? { limit: 60, windowMs: 60_000 };
    this.clock = options.clock ?? (() => Date.now());
  }

  private resolvePolicy(action: RateLimitKey["action"]): RateLimitActionPolicy {
    return this.policies[action] ?? DEFAULT_REDIS_RATE_LIMIT_POLICIES[action] ?? this.defaultPolicy;
  }

  private scopeFor(key: RateLimitKey): string {
    return key.namespace ? `${key.namespace}:${key.action}` : key.action;
  }

  private normalizedId(key: RateLimitKey): string {
    return key.identifier.trim().toLowerCase();
  }

  async check(key: RateLimitKey): Promise<RateLimitResult> {
    const policy = this.resolvePolicy(key.action);
    const nowMs = this.clock();
    const refillRatePerSecond = policy.limit / (policy.windowMs / 1000);
    const result = await this.store.consume({
      scope: this.scopeFor(key),
      key: this.normalizedId(key),
      capacity: policy.limit,
      refillRatePerSecond,
      requested: 1,
      nowMs,
      ttlSeconds: Math.max(1, Math.ceil(policy.windowMs / 1000)),
    });

    return {
      allowed: result.allowed,
      remaining: Math.max(0, Math.floor(result.remainingTokens)),
      resetAt: nowMs + (result.allowed ? policy.windowMs : result.timeToNextTokenMs),
      limit: policy.limit,
    };
  }

  async recordFailure(key: RateLimitKey): Promise<void> {
    const policy = this.resolvePolicy(key.action);
    const nowMs = this.clock();
    const refillRatePerSecond = policy.limit / (policy.windowMs / 1000);
    await this.store.consume({
      scope: `failure:${this.scopeFor(key)}`,
      key: this.normalizedId(key),
      capacity: policy.limit,
      refillRatePerSecond,
      requested: 1,
      nowMs,
      ttlSeconds: Math.max(1, Math.ceil(policy.windowMs / 1000)),
    });
  }

  async reset(key: RateLimitKey): Promise<void> {
    const scope = this.scopeFor(key);
    const id = this.normalizedId(key);
    await this.client.del(
      this.store.buildKey(scope, id),
      this.store.buildKey(`failure:${scope}`, id),
    );
  }
}
