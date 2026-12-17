# Caching Strategy Design

Verixa defines a shared `CachePort` contract in `@verixa/shared-kernel` (`packages/shared-kernel/application/ports/cache-port.ts`) backed by `RedisCacheAdapter` (`packages/shared-kernel/infrastructure/redis-cache.ts`) and `NoopCachePort` / `InMemoryCachePort` for tests.

---

## 1. Why Cache-Aside (vs. Write-Through / Read-Through)

For authentication, identity, and authorization data, **correctness and explicit invalidation** matter more than keeping every cache key perpetually warm:

- **Cache-aside** keeps the domain/application use case in explicit control: read from cache -> on miss, query the repository -> populate cache with a bounded TTL; on mutation, write to Postgres first and explicitly `del` / `invalidatePattern` affected keys.
- **Why write-through was rejected:** Writing to Redis inside every repository mutation couples persistence transactions to cache availability (a transient Redis blip would either fail database writes or leave stale cache entries on transaction rollback).
- **Why read-through was rejected:** Hiding database reads inside the cache adapter forces the cache layer to import repository/ORM dependencies, violating Verixa's hexagonal dependency rule.

---

## 2. Key Namespacing Convention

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

## 3. Default TTL Table

| Category            | Constant Key      | Default TTL      | Rationale                                                                 |
| ------------------- | ----------------- | ---------------- | ------------------------------------------------------------------------- |
| Reference data      | `referenceData`   | `3600s` (1 hour) | System roles, static config, and metadata change rarely.                  |
| User / org profiles | `userProfile`     | `300s` (5 min)   | Tolerates brief staleness; explicitly invalidated on profile update.      |
| Permission checks   | `permissionCheck` | `60s` (1 min)    | Bounds authorization revocation lag while offloading hot RBAC/ABAC reads. |

---

## 4. Non-Blocking Pattern Invalidation (`SCAN` vs `KEYS`)

`RedisCacheAdapter.invalidatePattern(pattern)` iterates keys with cursor-based `SCAN <cursor> MATCH <pattern> COUNT <batch>` and deletes each batch, rather than calling `KEYS <pattern>` (which blocks Redis's single-threaded event loop across the entire keyspace).
