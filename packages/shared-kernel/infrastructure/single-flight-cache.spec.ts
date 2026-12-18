import { describe, expect, it, vi } from "vitest";

import { SingleFlightCache, type SingleFlightCacheStore } from "./single-flight-cache.js";

const KEY = "cache:identity:user:00000000-0000-4000-8000-000000000001";

interface Deferred<TValue> {
  readonly promise: Promise<TValue>;
  readonly resolve: (value: TValue) => void;
  readonly reject: (reason: unknown) => void;
}

function deferred<TValue>(): Deferred<TValue> {
  let resolve: (value: TValue) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<TValue>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

class MemoryStore implements SingleFlightCacheStore {
  readonly values = new Map<string, unknown>();
  readonly getCalls: string[] = [];
  readonly setCalls: Array<{
    key: string;
    value: unknown;
    ttlSeconds: number;
  }> = [];

  get<TValue>(key: string): Promise<TValue | null | undefined> {
    this.getCalls.push(key);
    return Promise.resolve(this.values.get(key) as TValue | null | undefined);
  }

  set<TValue>(key: string, value: TValue, ttlSeconds: number): Promise<void> {
    this.setCalls.push({ key, value, ttlSeconds });
    this.values.set(key, value);
    return Promise.resolve();
  }
}

describe("SingleFlightCache", () => {
  it("coalesces concurrent cache misses into one loader call and shares its result", async () => {
    const store = new MemoryStore();
    const cache = new SingleFlightCache(store);
    const started = deferred<void>();
    const result = deferred<string>();
    const load = vi.fn(() => {
      started.resolve(undefined);
      return result.promise;
    });

    const waiters = Array.from({ length: 12 }, () => cache.getOrLoad(KEY, load, 30));
    await started.promise;

    expect(load).toHaveBeenCalledTimes(1);
    expect(store.getCalls).toEqual([KEY]);

    result.resolve("loaded-value");
    await expect(Promise.all(waiters)).resolves.toEqual(Array(12).fill("loaded-value"));

    expect(store.setCalls).toEqual([{ key: KEY, value: "loaded-value", ttlSeconds: 30 }]);
  });

  it("returns a cached value without invoking the loader, including falsy values", async () => {
    const store = new MemoryStore();
    await store.set(KEY, "cached-value", 300);
    await store.set("cache:count:zero", 0, 300);
    const cache = new SingleFlightCache(store);
    const load = vi.fn(() => Promise.resolve("unexpected"));

    await expect(cache.getOrLoad(KEY, load)).resolves.toBe("cached-value");
    await expect(cache.getOrLoad("cache:count:zero", load)).resolves.toBe(0);
    expect(load).not.toHaveBeenCalled();
  });

  it("coalesces only within one key, so different keys load independently", async () => {
    const cache = new SingleFlightCache();
    const first = deferred<string>();
    const second = deferred<string>();
    const firstLoad = vi.fn(() => first.promise);
    const secondLoad = vi.fn(() => second.promise);

    const firstRequest = cache.getOrLoad("cache:identity:user:1", firstLoad);
    const secondRequest = cache.getOrLoad("cache:identity:user:2", secondLoad);

    expect(firstLoad).toHaveBeenCalledTimes(1);
    expect(secondLoad).toHaveBeenCalledTimes(1);

    first.resolve("first");
    second.resolve("second");
    await expect(Promise.all([firstRequest, secondRequest])).resolves.toEqual(["first", "second"]);
  });

  it("shares a load failure, clears the in-flight entry, and retries on the next request", async () => {
    const store = new MemoryStore();
    const cache = new SingleFlightCache(store);
    const failed = deferred<string>();
    const failingLoad = vi.fn(() => failed.promise);

    const firstWaiter = cache.getOrLoad(KEY, failingLoad);
    const secondWaiter = cache.getOrLoad(KEY, failingLoad);
    failed.reject(new Error("database unavailable"));

    await expect(firstWaiter).rejects.toThrow("database unavailable");
    await expect(secondWaiter).rejects.toThrow("database unavailable");
    expect(failingLoad).toHaveBeenCalledTimes(1);

    const recoveredLoad = vi.fn(() => Promise.resolve("recovered"));
    await expect(cache.getOrLoad(KEY, recoveredLoad)).resolves.toBe("recovered");

    expect(recoveredLoad).toHaveBeenCalledTimes(1);
    expect(store.setCalls).toEqual([{ key: KEY, value: "recovered", ttlSeconds: 300 }]);
  });

  it("turns a synchronous loader throw into a rejected request and allows a retry", async () => {
    const cache = new SingleFlightCache();
    const failingLoad = vi.fn((): Promise<string> => {
      throw new Error("synchronous failure");
    });

    await expect(cache.getOrLoad(KEY, failingLoad)).rejects.toThrow("synchronous failure");
    await expect(cache.getOrLoad(KEY, () => Promise.resolve("next"))).resolves.toBe("next");
  });
});
