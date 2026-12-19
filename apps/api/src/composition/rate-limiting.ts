import { CaptchaTriggerPolicy } from "@verixa/rate-limiting";
import type { RateLimitKey, RateLimiter, RateLimitResult } from "@verixa/shared-kernel";
import type { Redis } from "ioredis";

import { consumeRedisFixedWindow } from "./redis-fixed-window.js";

export interface RateLimitPolicyConfig {
  readonly limit: number;
  readonly windowMs: number;
}

export interface CredentialRateLimiterOptions {
  /** Shared Redis client. When present, counters are coordinated across instances. */
  readonly redis?: Redis | undefined;
  /** Namespace prepended to every Redis bucket key. */
  readonly keyPrefix?: string | undefined;
  readonly policies?: Partial<Record<RateLimitKey["action"], RateLimitPolicyConfig>> | undefined;
  readonly defaultPolicy?: RateLimitPolicyConfig | undefined;
  readonly captchaFailureThreshold?: number | undefined;
  readonly captchaWindowMs?: number | undefined;
}

const DEFAULT_KEY_PREFIX = "ratelimit:credentials:";

/** Default production-grade limits for credential-adjacent endpoints */
export const DEFAULT_CREDENTIAL_RATE_LIMIT_POLICIES: Record<
  RateLimitKey["action"],
  RateLimitPolicyConfig
> = {
  login: { limit: 100, windowMs: 60_000 },
  register: { limit: 50, windowMs: 60_000 },
  "password-reset": { limit: 50, windowMs: 60_000 },
  "email-verification": { limit: 50, windowMs: 60_000 },
  mfa: { limit: 5, windowMs: 60_000 },
  "refresh-token": { limit: 60, windowMs: 60_000 },
  "api-key": { limit: 60, windowMs: 60_000 },
};

/**
 * Production-grade RateLimiter implementation wiring rate-limiting policies and CAPTCHA trigger tracking.
 */
export class ProductionCredentialRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();
  private readonly keyPrefix: string;
  readonly captchaPolicy: CaptchaTriggerPolicy;

  constructor(private readonly options: CredentialRateLimiterOptions = {}) {
    this.keyPrefix = options.keyPrefix ?? DEFAULT_KEY_PREFIX;
    this.captchaPolicy = new CaptchaTriggerPolicy({
      ...(options.captchaFailureThreshold !== undefined
        ? { failureThreshold: options.captchaFailureThreshold }
        : {}),
      ...(options.captchaWindowMs !== undefined ? { windowMs: options.captchaWindowMs } : {}),
    });
  }

  async check(key: RateLimitKey): Promise<RateLimitResult> {
    const policy = this.policyFor(key);
    const bucketKey = this.bucketKey(key);
    const now = Date.now();

    if (this.options.redis !== undefined) {
      const { count, ttlMs } = await consumeRedisFixedWindow(
        this.options.redis,
        `${this.keyPrefix}${bucketKey}`,
        policy.windowMs,
      );
      return {
        allowed: count <= policy.limit,
        remaining: Math.max(0, policy.limit - count),
        resetAt: now + ttlMs,
        limit: policy.limit,
      };
    }

    await Promise.resolve();
    const entry = this.buckets.get(bucketKey);

    if (!entry || now >= entry.resetAt) {
      const resetAt = now + policy.windowMs;
      this.buckets.set(bucketKey, { count: 1, resetAt });
      return {
        allowed: 1 <= policy.limit,
        remaining: Math.max(0, policy.limit - 1),
        resetAt,
        limit: policy.limit,
      };
    }

    entry.count += 1;
    return {
      allowed: entry.count <= policy.limit,
      remaining: Math.max(0, policy.limit - entry.count),
      resetAt: entry.resetAt,
      limit: policy.limit,
    };
  }

  async recordFailure(key: RateLimitKey): Promise<void> {
    await Promise.resolve();
    this.captchaPolicy.recordFailure({
      identifier: key.identifier,
      action: key.action,
    });
  }

  async reset(key: RateLimitKey): Promise<void> {
    const bucketKey = this.bucketKey(key);
    if (this.options.redis !== undefined) {
      await this.options.redis.del(`${this.keyPrefix}${bucketKey}`);
    } else {
      await Promise.resolve();
      this.buckets.delete(bucketKey);
    }
    this.captchaPolicy.recordSuccess({
      identifier: key.identifier,
      action: key.action,
    });
  }

  private policyFor(key: RateLimitKey): RateLimitPolicyConfig {
    return (
      this.options.policies?.[key.action] ??
      DEFAULT_CREDENTIAL_RATE_LIMIT_POLICIES[key.action] ??
      this.options.defaultPolicy ?? { limit: 60, windowMs: 60_000 }
    );
  }

  private bucketKey(key: RateLimitKey): string {
    return `${key.namespace ?? "default"}:${key.action}:${key.identifier.toLowerCase()}`;
  }
}

export function createCredentialRateLimiter(
  options: CredentialRateLimiterOptions = {},
): ProductionCredentialRateLimiter {
  return new ProductionCredentialRateLimiter(options);
}
