/**
 * Minimal cache-aside contract used by {@link SingleFlightCache}.
 *
 * This matches the shape of the shared `CachePort`: `get` misses with `null`
 * and `set` takes a TTL in seconds. Keeping the contract structural means the
 * wrapper composes with the Redis or in-memory adapter and nothing above this
 * layer can tell which store is underneath.
 */
export interface SingleFlightCacheStore {
  get<TValue>(key: string): Promise<TValue | null | undefined>;
  set<TValue>(key: string, value: TValue, ttlSeconds: number): Promise<void>;
}

const DEFAULT_TTL_SECONDS = 300;

/**
 * Request-coalescing cache-aside wrapper.
 *
 * Without this wrapper, a popular key expiring at the same moment sends every
 * concurrent caller to the database. `getOrLoad` records the in-flight request
 * per key, so the first caller reads through the cache and loads from the
 * source while later callers for that key await the same promise and receive
 * the same result.
 *
 * Only the in-flight request is shared. Completed values live in the supplied
 * store (if any), which owns TTLs, invalidation semantics and failure policy.
 * The in-flight entry is removed on both success and failure, so a failed load
 * rejects the current waiters without poisoning the next attempt.
 */
export class SingleFlightCache {
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(private readonly store?: SingleFlightCacheStore) {}

  /**
   * Returns the cached value for `key`, or loads it once and shares the result
   * with all concurrent callers for the same key.
   *
   * The first caller's loader and TTL govern the coalesced request. A cache-store
   * error propagates to waiters; wrap an unreliable store in a resilience adapter
   * if a cache outage must degrade to a direct load.
   */
  async getOrLoad<TValue>(
    key: string,
    load: () => Promise<TValue>,
    ttlSeconds: number = DEFAULT_TTL_SECONDS,
  ): Promise<TValue> {
    const pending = this.inFlight.get(key);
    if (pending !== undefined) {
      return pending as Promise<TValue>;
    }

    const request = this.readThrough(key, load, ttlSeconds);
    this.inFlight.set(key, request);
    try {
      return await request;
    } finally {
      // No later caller can replace this entry while it is pending, so this
      // always clears the request created above.
      this.inFlight.delete(key);
    }
  }

  private async readThrough<TValue>(
    key: string,
    load: () => Promise<TValue>,
    ttlSeconds: number,
  ): Promise<TValue> {
    if (this.store !== undefined) {
      const cached = await this.store.get<TValue>(key);
      if (cached !== null && cached !== undefined) {
        return cached;
      }
    }

    const value = await load();
    if (this.store !== undefined) {
      await this.store.set(key, value, ttlSeconds);
    }
    return value;
  }
}
