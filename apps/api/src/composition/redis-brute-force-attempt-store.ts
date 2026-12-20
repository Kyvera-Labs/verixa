import type { AttemptRecord, BruteForceAttemptStore } from "@verixa/shared-kernel";
import type { Redis } from "ioredis";

export interface RedisBruteForceAttemptStoreOptions {
  /** Namespace prepended to every policy key. */
  readonly keyPrefix?: string | undefined;
  /** How long a non-locked failure record is kept after its last update. */
  readonly retentionMs?: number | undefined;
}

const DEFAULT_KEY_PREFIX = "bruteforce:";
const DEFAULT_RETENTION_MS = 24 * 60 * 60 * 1000;

const RECORD_FAILURE_LUA = `
local key = KEYS[1]
local locked_until = ARGV[1]
local retention_ms = tonumber(ARGV[2])
local now_ms = tonumber(ARGV[3])
local count = redis.call("HINCRBY", key, "failedAttempts", 1)
local stored_locked_until = redis.call("HGET", key, "lockedUntil")
if locked_until ~= "" then
  local candidate = tonumber(locked_until)
  local current = stored_locked_until and tonumber(stored_locked_until) or 0
  if candidate > current then
    stored_locked_until = locked_until
    redis.call("HSET", key, "lockedUntil", locked_until)
  end
end
local ttl_ms = retention_ms
local effective_locked_until = stored_locked_until and tonumber(stored_locked_until) or 0
local lock_ttl_ms = effective_locked_until - now_ms
if lock_ttl_ms > ttl_ms then
  ttl_ms = lock_ttl_ms
end
local current_ttl_ms = redis.call("PTTL", key)
if current_ttl_ms > ttl_ms then
  ttl_ms = current_ttl_ms
end
redis.call("PEXPIRE", key, math.max(1, ttl_ms))
return {count, stored_locked_until or ""}
`;

/**
 * Redis-backed {@link BruteForceAttemptStore} for horizontally scaled workers.
 *
 * Failure counts and lockouts are stored in one hash per policy key with a TTL,
 * so every instance observes the same lockout and abandoned identifiers age out
 * without a cleanup job.
 */
export class RedisBruteForceAttemptStore implements BruteForceAttemptStore {
  private readonly keyPrefix: string;
  private readonly retentionMs: number;

  constructor(
    private readonly redis: Redis,
    options: RedisBruteForceAttemptStoreOptions = {},
  ) {
    this.keyPrefix = options.keyPrefix ?? DEFAULT_KEY_PREFIX;
    this.retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS;
  }

  async read(key: string): Promise<AttemptRecord> {
    const stored = await this.redis.hgetall(this.keyFor(key));
    const failedAttempts = Number.parseInt(stored["failedAttempts"] ?? "0", 10);
    const lockedUntilValue = stored["lockedUntil"];
    const lockedUntilMs =
      lockedUntilValue === undefined ? Number.NaN : Number.parseInt(lockedUntilValue, 10);

    return {
      failedAttempts: Number.isFinite(failedAttempts) ? failedAttempts : 0,
      lockedUntil: Number.isFinite(lockedUntilMs) ? new Date(lockedUntilMs) : null,
    };
  }

  async recordFailure(key: string, lockedUntil: Date | null): Promise<AttemptRecord> {
    const lockedUntilMs =
      lockedUntil !== null && Number.isFinite(lockedUntil.getTime())
        ? lockedUntil.getTime()
        : undefined;

    const result = (await this.redis.eval(
      RECORD_FAILURE_LUA,
      1,
      this.keyFor(key),
      lockedUntilMs === undefined ? "" : String(lockedUntilMs),
      String(Math.max(1, Math.ceil(this.retentionMs))),
      String(Date.now()),
    )) as [unknown, unknown];

    const failedAttempts = Number(result[0]);
    const returnedLockedUntil = result[1];
    const returnedLockedUntilMs =
      typeof returnedLockedUntil === "string" && returnedLockedUntil.length > 0
        ? Number.parseInt(returnedLockedUntil, 10)
        : Number.NaN;

    return {
      failedAttempts: Number.isFinite(failedAttempts) ? failedAttempts : 0,
      lockedUntil: Number.isFinite(returnedLockedUntilMs) ? new Date(returnedLockedUntilMs) : null,
    };
  }

  async clear(key: string): Promise<void> {
    await this.redis.del(this.keyFor(key));
  }

  private keyFor(key: string): string {
    return `${this.keyPrefix}${key}`;
  }
}
