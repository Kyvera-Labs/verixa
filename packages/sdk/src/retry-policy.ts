import { RateLimitError, ServerError, VerixaApiError } from "./errors.js";

export interface RetryPolicyOptions {
  /** Retries after the first attempt. Default 3. */
  readonly maxRetries?: number;
  /** First backoff delay. Default 250ms, doubling per attempt. */
  readonly baseDelayMs?: number;
  /** Backoff ceiling (Retry-After may exceed it — the server asked). Default 10s. */
  readonly maxDelayMs?: number;
}

const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "PUT", "DELETE", "OPTIONS"]);

/**
 * Method-aware retry policy: only idempotent requests (safe methods, or any
 * method carrying an idempotency key) are retried, and only on rate-limit or
 * server errors. Blind retries of a bare POST can duplicate side effects.
 */
export class RetryPolicy {
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;

  constructor(options: RetryPolicyOptions = {}) {
    this.maxRetries = options.maxRetries ?? 3;
    this.baseDelayMs = options.baseDelayMs ?? 250;
    this.maxDelayMs = options.maxDelayMs ?? 10_000;
  }

  isIdempotent(method: string, idempotencyKey?: string): boolean {
    return IDEMPOTENT_METHODS.has(method.toUpperCase()) || idempotencyKey !== undefined;
  }

  shouldRetry(params: {
    method: string;
    idempotencyKey?: string;
    error: unknown;
    attempt: number;
  }): boolean {
    if (params.attempt >= this.maxRetries) return false;
    if (!this.isIdempotent(params.method, params.idempotencyKey)) return false;
    return params.error instanceof RateLimitError || params.error instanceof ServerError;
  }

  /** Delay before retry `attempt` (0-based). Retry-After wins over backoff. */
  delayMs(attempt: number, error: unknown): number {
    if (error instanceof RateLimitError && error.retryAfterSeconds !== undefined) {
      return error.retryAfterSeconds * 1000;
    }
    return Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** attempt);
  }
}

export async function withRetry<T>(
  policy: RetryPolicy,
  params: { method: string; idempotencyKey?: string },
  operation: () => Promise<T>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await operation();
    } catch (error) {
      if (
        !(error instanceof VerixaApiError) ||
        !policy.shouldRetry({ ...params, error, attempt })
      ) {
        throw error;
      }
      await sleep(policy.delayMs(attempt, error));
      attempt += 1;
    }
  }
}
