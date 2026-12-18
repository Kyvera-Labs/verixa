# Caching Strategy

Verixa uses a cache-aside model behind a single `CachePort` contract in
`packages/shared-kernel/application/ports/cache-port.ts`. A bounded context asks the cache
first, reloads from the source of truth on a miss, and explicitly invalidates affected keys
whenever a mutation changes authority or reference data.

## Why cache-aside

- **Correctness stays in the use case.** The application controls when a value is written and
  invalidated, so security-sensitive data has an explicit revocation path rather than relying on
  a TTL.
- **Write-through was rejected.** Coupling database writes to cache availability means a Redis
  hiccup either fails durable writes or leaves stale entries when a transaction rolls back.
- **Read-through was rejected.** A read-through adapter needs repository and ORM knowledge,
  which puts persistence inside the cache implementation and breaks the hexagonal dependency
  rule.

## Key namespacing and TTLs

Keys follow `cache:{context}:{entity}:{id}` via `formatCacheKey`. The first three segments are
lowercase slug segments, and the final segment may contain colons for sub-keying, for example
`cache:authorization:permission:decision-<sha256>`.

| Category          | Constant key      | Default TTL | Rationale                                                                                     |
| ----------------- | ----------------- | ----------- | --------------------------------------------------------------------------------------------- |
| Reference data    | `referenceData`   | `3600s`     | Role definitions, permission catalogs and templates change on admin actions, not per request. |
| User profiles     | `userProfile`     | `300s`      | Tolerates brief staleness and is explicitly invalidated on profile updates.                   |
| Permission checks | `permissionCheck` | `60s`       | Offloads hot RBAC/ABAC evaluation while keeping a bounded fallback for invalidation failures. |

Pattern invalidation uses glob-style `*` wildcards and must iterate non-blockingly (`SCAN` in
Redis, never `KEYS`).

## Authorization permission-check caching

`CachedPolicyEvaluator` sits above the composed RBAC/ABAC evaluation (`AuthorizationService`)
and implements the same `AuthorizationEvaluator` port. A repeated authorization question is
answered from the cache instead of repeating both the role lookup and every applicable policy
evaluation.

### Key derivation includes the full attribute context

The cache key hashes the subject, tenant, action, resource type/id, and all four attribute bags
(`subject`, `resource`, `action`, `environment`) using canonical JSON with sorted object keys.
Hashing only the `(subject, resource, action)` identifiers was rejected: two requests that
differ only in an attribute a policy conditions on would collide into one answer, turning an
ordinary cache bug into a silent over-grant.

### Synchronous invalidation

The short TTL bounds memory and limits damage, but it is not the correctness mechanism. Role,
assignment and policy mutations call `AuthorizationDecisionCacheInvalidator.invalidatePermissionDecisions()`
after the durable write and await it before returning. The request path therefore never
observes a stale cached `PERMIT` after a revocation.

`CachedAuthorizationRepository` applies the same short TTL to the admin REST repository's
`hasPermission` checks and clears the entire permission namespace on every role, permission or
assignment write. Policy repositories accept the same invalidator so saving a new policy version
immediately drops cached decisions.

Two alternatives were rejected:

- **TTL-only expiry.** It makes the stale-allow window a property of the TTL, so a revoked grant
  can remain usable for up to a minute.
- **Fire-and-forget invalidation events.** An event handler that runs after the HTTP response
  leaves a race where a concurrent request can read the cache before invalidation lands.

Cache reads and writes degrade: a failed `get` is treated as a miss and a failed `set` is
reported through `onCacheError`, so an unavailable cache never turns into a decision. Explicit
invalidation failures propagate, because a mutation must not report success while it may have
left a stale `allow` behind. Decisions produced by a failed dependency (`source: "fail-closed"`)
are not cached, since they describe an outage rather than the policy set.

## Reference and lookup data caching

Reference data has a different volatility profile from permission decisions, so it uses the
long one-hour `referenceData` TTL and exact invalidation:

- **Role definitions:** `CachedRoleRepository` caches `findById`, `findByName` and `findAll`
  independently. `save` and `delete` read the previous role name and synchronously delete the
  affected id key, old and new name keys, and list key before returning. That keeps a rename
  from leaving the previous name resolving to a stale definition.
- **Permission catalog:** `CachedPermissionRepository` caches `findByKey` and `findAll`; `save`
  deletes the normalized key and list entries.
- **Notification templates:** `CachedNotificationTemplateRepository` wraps a
  `NotificationTemplateRepository` and caches lookups and the list. Because a JSON round trip
  loses class prototypes, it caches plain definitions and reconstructs `NotificationTemplate`
  instances through the domain factory on read. `save`, `delete`, and the explicit `invalidate`
  hook evict the exact key and list entry synchronously. The compile-time `TemplateRegistry`
  remains the source of built-in defaults; the repository seam is for deployments that manage
  templates as data.

Negative lookups (a role or template key that does not exist) are cached as an explicit
`{ found: false }` entry rather than `undefined`, because `CachePort.get` reserves `null` for a
cache miss. Without that distinction, a missing reference row would hit the database on every
read.

Flushing the whole cache on every admin write was rejected: it turns a rare role update into a
cold cache for unrelated contexts. The cached repositories instead delete the exact id, name,
and list keys they changed, and only the permission-decision namespace is cleared broadly because
any role or assignment change can affect many subjects.

## Operational notes

- Wire `onCacheError` to structured logging or metrics so cache outages are visible rather than
  silently degrading every request to the database.
- A production deployment that runs multiple API instances should pass a shared Redis-backed
  `CachePort` through `ContainerOverrides.cache`; the default in-memory adapter is process-local
  and is intended for tests and single-instance development.
