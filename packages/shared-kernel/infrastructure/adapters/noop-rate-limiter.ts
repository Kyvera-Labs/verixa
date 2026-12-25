import type {
  RateLimiter,
  RateLimitKey,
  RateLimitResult,
} from "../../application/ports/rate-limiter.js";

/**
 * No-op RateLimiter adapter — always allows requests.
 * Used in tests and where no real limiter is configured.
 * Wired as default adapter so use cases work before real limiter exists.
 */
export class NoopRateLimiter implements RateLimiter {
  // eslint-disable-next-line @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- no-op implementation of the port; the key is intentionally ignored
  async check(key: RateLimitKey): Promise<RateLimitResult> {
    return {
      allowed: true,
      remaining: 999,
      resetAt: Date.now() + 60_000,
      limit: 1000,
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- no-op implementation of the port; the key is intentionally ignored
  async recordFailure(key: RateLimitKey): Promise<void> {
    // no-op
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- no-op implementation of the port; the key is intentionally ignored
  async reset(key: RateLimitKey): Promise<void> {
    // no-op
  }
}
