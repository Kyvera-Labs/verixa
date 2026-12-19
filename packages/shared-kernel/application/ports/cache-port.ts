/**
 * Canonical cache key shape: `cache:{context}:{entity}:{id}`.
 * Pattern invalidation uses `*` wildcards (e.g. `cache:authorization:permissions:*`).
 */
const CACHE_KEY_REGEX = /^cache:[a-z0-9-]+:[a-z0-9-]+:[A-Za-z0-9_.:-]+$/;

/**
 * Default TTLs (in seconds) per data category, balancing staleness tolerance
 * against database read offload.
 */
export const DEFAULT_CACHE_TTLS_SECONDS = {
  /** Slowly changing configuration or catalog data. */
  referenceData: 3600,
  /** User and organization profile projections. */
  userProfile: 300,
  /** RBAC/ABAC permission evaluation results; short TTL bounds revocation lag. */
  permissionCheck: 60,
} as const;

export function formatCacheKey(context: string, entity: string, id: string): string {
  const key = `cache:${context}:${entity}:${id}`;
  if (!isValidCacheKey(key)) {
    throw new Error(`Invalid cache key "${key}": expected cache:{context}:{entity}:{id}`);
  }
  return key;
}

export function isValidCacheKey(key: string): boolean {
  return CACHE_KEY_REGEX.test(key);
}

/**
 * Shared cache-aside port for bounded contexts.
 *
 * Implementations must guarantee:
 * - `get(key)` returns `null` on a cache miss or expired entry, never `undefined`.
 * - `set(key, value, ttlSeconds)` stores a JSON-serializable copy that expires
 *   after `ttlSeconds` seconds (`ttlSeconds` must be a positive finite number).
 * - `del(key)` removes a single key idempotently (no error if absent).
 * - `invalidatePattern(pattern)` removes all keys matching the glob-style `pattern`
 *   using non-blocking iteration (e.g. Redis `SCAN`, never `KEYS`).
 */
export interface CachePort {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
  invalidatePattern(pattern: string): Promise<number>;
}

/**
 * No-op `CachePort` for tests or deployments with caching disabled.
 * Every `get` misses (`null`), and writes/invalidations are silent no-ops.
 */
export class NoopCachePort implements CachePort {
  get<T>(): Promise<T | null> {
    return Promise.resolve(null);
  }

  set(): Promise<void> {
    return Promise.resolve();
  }

  del(): Promise<void> {
    return Promise.resolve();
  }

  invalidatePattern(): Promise<number> {
    return Promise.resolve(0);
  }
}

interface CacheEntry {
  readonly serialized: string;
  readonly expiresAtMs: number;
}

/**
 * In-memory `CachePort` with TTL expiration and glob-pattern invalidation,
 * useful for deterministic unit/contract testing without Redis.
 */
export class InMemoryCachePort implements CachePort {
  private readonly store = new Map<string, CacheEntry>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  get<T>(key: string): Promise<T | null> {
    const entry = this.store.get(key);
    if (entry === undefined) {
      return Promise.resolve(null);
    }
    if (this.now() >= entry.expiresAtMs) {
      this.store.delete(key);
      return Promise.resolve(null);
    }
    return Promise.resolve(JSON.parse(entry.serialized) as T);
  }

  set<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
      throw new RangeError(`ttlSeconds must be a positive finite number, received ${ttlSeconds}`);
    }
    this.store.set(key, {
      serialized: JSON.stringify(value),
      expiresAtMs: this.now() + ttlSeconds * 1000,
    });
    return Promise.resolve();
  }

  del(key: string): Promise<void> {
    this.store.delete(key);
    return Promise.resolve();
  }

  invalidatePattern(pattern: string): Promise<number> {
    const regex = globToRegExp(pattern);
    let removed = 0;
    for (const key of this.store.keys()) {
      if (regex.test(key)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return Promise.resolve(removed);
  }
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  // eslint-disable-next-line security/detect-non-literal-regexp
  return new RegExp(`^${escaped}$`);
}
