import type { CachePort } from "../application/ports/cache-port.js";

/**
 * Minimal Redis client contract required by `RedisCacheAdapter`.
 * Compatible with `ioredis` without coupling `@verixa/shared-kernel` to a specific SDK.
 */
export interface RedisCacheClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, expiryMode: "EX", time: number): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  scan(
    cursor: string,
    matchOption: "MATCH",
    pattern: string,
    countOption: "COUNT",
    count: number,
  ): Promise<[string, string[]]>;
}

/**
 * Redis-backed `CachePort` adapter using JSON serialization, `EX` TTLs, and
 * cursor-based `SCAN` for non-blocking pattern invalidation.
 */
export class RedisCacheAdapter implements CachePort {
  constructor(
    private readonly client: RedisCacheClient,
    private readonly scanBatchSize = 100,
  ) {}

  async get<T>(key: string): Promise<T | null> {
    const raw = await this.client.get(key);
    if (raw === null) {
      return null;
    }
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async set<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
      throw new RangeError(`ttlSeconds must be a positive finite number, received ${ttlSeconds}`);
    }
    const serialized = JSON.stringify(value);
    await this.client.set(key, serialized, "EX", Math.ceil(ttlSeconds));
  }

  async del(key: string): Promise<void> {
    await this.client.del(key);
  }

  async invalidatePattern(pattern: string): Promise<number> {
    let cursor = "0";
    let deleted = 0;

    do {
      const [nextCursor, keys] = await this.client.scan(
        cursor,
        "MATCH",
        pattern,
        "COUNT",
        this.scanBatchSize,
      );
      cursor = nextCursor;
      if (keys.length > 0) {
        deleted += await this.client.del(...keys);
      }
    } while (cursor !== "0");

    return deleted;
  }
}
