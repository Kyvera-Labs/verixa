import type { CachePort } from "@verixa/shared-kernel";

export type CacheOperation = "get" | "set" | "invalidate";
export type CacheErrorHandler = (operation: CacheOperation, error: unknown) => void;

export type CacheLookup<T> =
  { readonly found: true; readonly value: T } | { readonly found: false };

function isCacheLookup<T>(value: unknown): value is CacheLookup<T> {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return candidate["found"] === false || (candidate["found"] === true && "value" in candidate);
}

/**
 * Cache-aside read that also remembers missing rows. A miss stored as `{ found: false }` avoids
 * repeatedly querying the database for a role or catalog entry that has not been created yet.
 */
export async function readThrough<T>(
  cache: CachePort,
  key: string,
  ttlSeconds: number,
  load: () => Promise<T | undefined>,
  onError?: CacheErrorHandler,
): Promise<T | undefined> {
  try {
    const cached = await cache.get<unknown>(key);
    if (isCacheLookup<T>(cached)) {
      return cached.found ? cached.value : undefined;
    }
  } catch (error) {
    onError?.("get", error);
  }

  const value = await load();
  try {
    const entry: CacheLookup<T> = value === undefined ? { found: false } : { found: true, value };
    await cache.set(key, entry, ttlSeconds);
  } catch (error) {
    onError?.("set", error);
  }
  return value;
}

/** Deletes exact keys synchronously; write paths propagate failure rather than leaving stale data. */
export async function deleteExactKeys(
  cache: CachePort,
  keys: readonly string[],
  onError?: CacheErrorHandler,
): Promise<void> {
  try {
    await Promise.all([...new Set(keys)].map((key) => cache.del(key)));
  } catch (error) {
    onError?.("invalidate", error);
    throw error;
  }
}
