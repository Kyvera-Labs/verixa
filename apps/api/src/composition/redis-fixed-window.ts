import type { Redis } from "ioredis";

/**
 * Atomically increments a fixed-window counter and returns the post-increment
 * count together with the remaining TTL in milliseconds.
 *
 * The increment and the first expiry must be one Redis operation. A separate
 * `INCR` followed by `PEXPIRE` can leave a key with no expiry if the process
 * dies between the two calls, turning a one-minute window into a permanent ban.
 */
export const FIXED_WINDOW_COUNTER_LUA = `
local key = KEYS[1]
local window_ms = tonumber(ARGV[1])
local count = redis.call("INCR", key)
local pttl = redis.call("PTTL", key)
if count == 1 or pttl < 0 then
  redis.call("PEXPIRE", key, window_ms)
  pttl = window_ms
end
return {count, pttl}
`;

export interface FixedWindowConsumption {
  readonly count: number;
  readonly ttlMs: number;
}

/** Runs the fixed-window script against a shared Redis client. */
export async function consumeRedisFixedWindow(
  redis: Redis,
  key: string,
  windowMs: number,
): Promise<FixedWindowConsumption> {
  const result = (await redis.eval(
    FIXED_WINDOW_COUNTER_LUA,
    1,
    key,
    String(Math.max(1, Math.ceil(windowMs))),
  )) as [unknown, unknown];

  const count = Number(result[0]);
  const ttlMs = Number(result[1]);

  return {
    count: Number.isFinite(count) ? count : 0,
    ttlMs: Number.isFinite(ttlMs) ? Math.max(0, ttlMs) : 0,
  };
}
