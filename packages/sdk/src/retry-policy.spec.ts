import { describe, expect, it, vi } from "vitest";

import { RateLimitError, ServerError, ValidationError } from "./errors.js";
import { RetryPolicy, withRetry } from "./retry-policy.js";

const serverError = () => new ServerError(500, { message: "boom" });

describe("RetryPolicy", () => {
  it("never retries a bare POST, but retries one with an idempotency key", () => {
    const policy = new RetryPolicy();
    expect(policy.shouldRetry({ method: "POST", error: serverError(), attempt: 0 })).toBe(false);
    expect(
      policy.shouldRetry({
        method: "POST",
        idempotencyKey: "key-1",
        error: serverError(),
        attempt: 0,
      }),
    ).toBe(true);
    expect(policy.shouldRetry({ method: "GET", error: serverError(), attempt: 0 })).toBe(true);
  });

  it("does not retry client errors or past the attempt cap", () => {
    const policy = new RetryPolicy({ maxRetries: 2 });
    expect(
      policy.shouldRetry({ method: "GET", error: new ValidationError(400, {}), attempt: 0 }),
    ).toBe(false);
    expect(policy.shouldRetry({ method: "GET", error: serverError(), attempt: 2 })).toBe(false);
  });

  it("backs off exponentially and honors Retry-After over backoff", () => {
    const policy = new RetryPolicy({ baseDelayMs: 100, maxDelayMs: 250 });
    expect(policy.delayMs(0, serverError())).toBe(100);
    expect(policy.delayMs(1, serverError())).toBe(200);
    expect(policy.delayMs(5, serverError())).toBe(250);
    const limited = new RateLimitError(429, {}, "", 9);
    expect(policy.delayMs(0, limited)).toBe(9000);
  });

  it("withRetry waits the policy delay between attempts", async () => {
    const sleep = vi.fn(() => Promise.resolve());
    let calls = 0;
    const result = await withRetry(
      new RetryPolicy({ baseDelayMs: 100 }),
      { method: "GET" },
      () => {
        calls += 1;
        return calls < 3 ? Promise.reject(serverError()) : Promise.resolve("ok");
      },
      sleep,
    );
    expect(result).toBe("ok");
    expect(sleep.mock.calls).toEqual([[100], [200]]);
  });
});
