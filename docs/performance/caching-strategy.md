# Caching Strategy

Verixa uses cache-aside as its default caching pattern. Application code reads the cache first and,
on a miss, loads from the source of truth and writes the result back. The cache is an optimization:
correctness still comes from the database, policy versions and explicit invalidation.

The shared cache abstraction is `CachePort` (roadmap issue 446), with an in-memory no-op for tests
and a Redis adapter for deployed processes. `SingleFlightCache` accepts that contract structurally
through its minimal `SingleFlightCacheStore` interface, so it does not need to wait for the full
port to land. Keys follow the
`cache:{context}:{entity}:{id}` convention so entries from different bounded contexts cannot
collide and an operator can inspect a namespace without guessing its owner.

## TTL and invalidation defaults

TTL is a memory bound, not a correctness guarantee. A TTL that outlives a revocation must never turn
a deny into a permit; security-sensitive entries need synchronous invalidation or a version check
in addition to expiry.

| Data category       | Example key                            | Default TTL | Invalidation                                     |
| :------------------ | :------------------------------------- | ----------: | :----------------------------------------------- |
| Reference data      | `cache:authorization:role:{id}`        |      1 hour | Synchronous on role or permission mutation       |
| User profile        | `cache:identity:user:{id}`             |   5 minutes | Explicit delete on profile update or suspension  |
| Permission checks   | `cache:authorization:decision:{tuple}` |  30 seconds | Synchronous on role, policy or membership change |
| Policy compilations | `cache:authorization:policy:{version}` |   5 minutes | Generation bump on policy publish                |

The existing policy cache already applies these rules to compiled policies and evaluation inputs; see
[Policy Cache](../security/policy-cache.md) for its generation-counter and policy-version design.

## Cache stampede and single-flight protection

A cache-aside read has a failure mode that is invisible on a quiet system: when a popular key
expires, every concurrent request sees a miss at the same time and all of them fetch from the source
of truth. The database receives N queries for one value, and the load spike arrives exactly when the
cache was supposed to protect it. Long TTLs narrow the chance, and jitter spreads expiries out, but
neither prevents a cold-start or an invalidation stampede.

`SingleFlightCache` in
[`packages/shared-kernel/infrastructure/single-flight-cache.ts`](../../packages/shared-kernel/infrastructure/single-flight-cache.ts)
wraps a cache store and coalesces concurrent `getOrLoad` calls for the same key:

```ts
import { SingleFlightCache } from "@verixa/shared-kernel";

const cache = new SingleFlightCache(cachePort);

const user = await cache.getOrLoad(
  `cache:identity:user:${userId}`,
  () => userRepository.findById(userId),
  300,
);
```

The first caller reads through the cache, loads from the repository on a miss, writes the value back,
with the supplied TTL, and resolves every waiter for that key with the same result. Only one
repository call runs, and the in-flight entry is removed in a `finally` block so a failed load
rejects the current waiters without poisoning the next attempt. Different keys remain independent;
the first caller's loader and TTL govern the coalesced request.

`SingleFlightCache` only coalesces work inside one process. A shared Redis lock would coordinate
across processes too, but it introduces lease expiry, clock skew, lock-ownership and retry failure
modes to protect a cache that is already an optimization. Per-process coalescing removes the
thundering herd at the boundary where requests actually arrive and keeps the cache adapter
replaceable; run multiple API processes for horizontal scale and accept that each process may load a
key once.

Two limits are deliberate:

- **Cache-store errors propagate.** The wrapper does not decide whether an unavailable cache should
  fail or degrade. Compose it with the cache's resilience adapter when an outage must fall back to a
  direct load, and report the degradation instead of hiding it.
- **Invalidation remains the store's responsibility.** Coalescing shares an in-progress load; it does
  not repair stale data. Entries whose invalidation must be immediate (authorization decisions and
  compiled policies) still need the version or generation checks described in the policy cache
  document.

## Rejected alternatives

- **Longer TTLs with jitter.** Jitter spreads ordinary expiries, but it does not stop cold-start
  stampedes or a burst of invalidations from aligning. It also lengthens the stale window for
  data that changes quickly.
- **A per-key mutex around the load.** Serializing every request key-by-key prevents duplicate
  concurrent loads, but later waiters must retry, acquire and release locks instead of sharing one
  promise, and a slow lock holder can block unrelated work. Promise coalescing gives every waiter
  the same result with no lock lifecycle to leak.
- **A distributed Redis lock.** Cross-process coordination is sometimes necessary, but for a
  cache-aside read it adds more failure modes than it removes. The authoritative database remains the
  final check, and per-process coalescing already addresses the request burst.

## Related documentation

- [Policy Cache](../security/policy-cache.md) — versioned policy caching and generation-based
  invalidation.
- [Load Testing Harness](load-testing.md) — exercising cache-miss and authentication paths under
  sustained concurrency.

### CachePort design

Verixa defines a shared `CachePort` contract in `@verixa/shared-kernel` (`packages/shared-kernel/application/ports/cache-port.ts`) backed by `RedisCacheAdapter` (`packages/shared-kernel/infrastructure/redis-cache.ts`) and `NoopCachePort` / `InMemoryCachePort` for tests.

---

### 1. Why Cache-Aside (vs. Write-Through / Read-Through)

For authentication, identity, and authorization data, **correctness and explicit invalidation** matter more than keeping every cache key perpetually warm:

- **Cache-aside** keeps the domain/application use case in explicit control: read from cache -> on miss, query the repository -> populate cache with a bounded TTL; on mutation, write to Postgres first and explicitly `del` / `invalidatePattern` affected keys.
- **Why write-through was rejected:** Writing to Redis inside every repository mutation couples persistence transactions to cache availability (a transient Redis blip would either fail database writes or leave stale cache entries on transaction rollback).
- **Why read-through was rejected:** Hiding database reads inside the cache adapter forces the cache layer to import repository/ORM dependencies, violating Verixa's hexagonal dependency rule.

---

### 2. Key Namespacing Convention

Every cache key uses the four-segment format:

```text
cache:{context}:{entity}:{id}
```

Examples:

- `cache:identity:user:usr_123`
- `cache:authorization:permissions:org_1:usr_123`
- `cache:governance:policy:pol_456`

`formatCacheKey(context, entity, id)` and `isValidCacheKey(key)` in `@verixa/shared-kernel` enforce this format at runtime so contexts cannot collide on unnamespaced keys, and pattern invalidation (`cache:authorization:permissions:org_1:*`) stays cleanly scoped.

---

### 3. Default TTL Table

| Category            | Constant Key      | Default TTL      | Rationale                                                                 |
| ------------------- | ----------------- | ---------------- | ------------------------------------------------------------------------- |
| Reference data      | `referenceData`   | `3600s` (1 hour) | System roles, static config, and metadata change rarely.                  |
| User / org profiles | `userProfile`     | `300s` (5 min)   | Tolerates brief staleness; explicitly invalidated on profile update.      |
| Permission checks   | `permissionCheck` | `60s` (1 min)    | Bounds authorization revocation lag while offloading hot RBAC/ABAC reads. |

---

### 4. Non-Blocking Pattern Invalidation (`SCAN` vs `KEYS`)

`RedisCacheAdapter.invalidatePattern(pattern)` iterates keys with cursor-based `SCAN <cursor> MATCH <pattern> COUNT <batch>` and deletes each batch, rather than calling `KEYS <pattern>` (which blocks Redis's single-threaded event loop across the entire keyspace).
