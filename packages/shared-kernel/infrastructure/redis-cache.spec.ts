import { describe, expect, it } from "vitest";

import {
  DEFAULT_CACHE_TTLS_SECONDS,
  InMemoryCachePort,
  NoopCachePort,
  formatCacheKey,
  isValidCacheKey,
  type CachePort,
} from "../application/ports/cache-port.js";

import { RedisCacheAdapter, type RedisCacheClient } from "./redis-cache.js";

class FakeRedisCacheClient implements RedisCacheClient {
  private readonly entries = new Map<string, { value: string; expiresAtMs: number }>();

  constructor(private readonly now: () => number) {}

  get(key: string): Promise<string | null> {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return Promise.resolve(null);
    }
    if (this.now() >= entry.expiresAtMs) {
      this.entries.delete(key);
      return Promise.resolve(null);
    }
    return Promise.resolve(entry.value);
  }

  set(key: string, value: string, _expiryMode: "EX", time: number): Promise<string> {
    this.entries.set(key, { value, expiresAtMs: this.now() + time * 1000 });
    return Promise.resolve("OK");
  }

  del(...keys: string[]): Promise<number> {
    let count = 0;
    for (const k of keys) {
      if (this.entries.delete(k)) {
        count += 1;
      }
    }
    return Promise.resolve(count);
  }

  scan(
    cursor: string,
    _matchOption: "MATCH",
    pattern: string,
    _countOption: "COUNT",
    count: number,
  ): Promise<[string, string[]]> {
    const prefix = pattern.endsWith("*") ? pattern.slice(0, -1) : null;
    const allKeys = [...this.entries.keys()].filter((k) =>
      prefix !== null ? k.startsWith(prefix) : k === pattern,
    );
    const offset = Number(cursor);
    const slice = allKeys.slice(offset, offset + count);
    const nextCursor = offset + count >= allKeys.length ? "0" : String(offset + count);
    return Promise.resolve([nextCursor, slice]);
  }
}

describe("CachePort, RedisCacheAdapter, and InMemoryCachePort (#400)", () => {
  it("formats and validates cache:{context}:{entity}:{id} keys", () => {
    const key = formatCacheKey("identity", "user", "usr_123");
    expect(key).toBe("cache:identity:user:usr_123");
    expect(isValidCacheKey(key)).toBe(true);
    expect(isValidCacheKey("user:usr_123")).toBe(false);
    expect(DEFAULT_CACHE_TTLS_SECONDS.permissionCheck).toBe(60);
  });

  it("supports set, get, TTL expiration, del, and SCAN pattern invalidation on RedisCacheAdapter", async () => {
    let clock = 1_000_000;
    const client = new FakeRedisCacheClient(() => clock);
    const cache = new RedisCacheAdapter(client, 2);

    await cache.set("cache:identity:user:1", { name: "Alice" }, 30);
    await cache.set("cache:identity:user:2", { name: "Bob" }, 30);
    await cache.set("cache:sessions:session:s1", { active: true }, 120);

    expect(await cache.get<{ name: string }>("cache:identity:user:1")).toEqual({ name: "Alice" });

    // Advance past 30s TTL
    clock += 31_000;
    expect(await cache.get("cache:identity:user:1")).toBeNull();

    // Repopulate and invalidate by pattern
    await cache.set("cache:identity:user:3", { name: "Carol" }, 60);
    const deleted = await cache.invalidatePattern("cache:identity:user:*");
    expect(deleted).toBe(2);
    expect(await cache.get("cache:identity:user:2")).toBeNull();
    expect(await cache.get("cache:identity:user:3")).toBeNull();
    expect(await cache.get("cache:sessions:session:s1")).toEqual({ active: true });

    await cache.del("cache:sessions:session:s1");
    expect(await cache.get("cache:sessions:session:s1")).toBeNull();
  });

  it("maintains contract parity with InMemoryCachePort and NoopCachePort", async () => {
    let clock = 5_000;
    const mem = new InMemoryCachePort(() => clock);
    await mem.set("cache:authorization:perm:u1", true, 10);
    expect(await mem.get<boolean>("cache:authorization:perm:u1")).toBe(true);
    clock += 10_000;
    expect(await mem.get<boolean>("cache:authorization:perm:u1")).toBeNull();

    const noop: CachePort = new NoopCachePort();
    await noop.set("cache:authorization:perm:u1", true, 10);
    expect(await noop.get("cache:authorization:perm:u1")).toBeNull();
    expect(await noop.invalidatePattern("cache:authorization:*")).toBe(0);
  });
});
