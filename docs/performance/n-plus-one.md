# N+1 Query Detection and Elimination

When a list endpoint fetches `N` parent records in 1 query and then resolves a nested relation (`Organization.users`, `Organization.owner`, `User.organizations`) with 1 query per parent, total database round trips grow as `O(N + 1)` instead of `O(1)`.

---

## 1. Before / After Query-Count Comparison

Consider querying 20 organizations with their members and owners:

```graphql
query {
  organizations {
    id
    name
    owner {
      id
      displayName
    }
    users {
      id
      displayName
    }
  }
}
```

- **Before batching (`1 + 20 + 20 = 41` queries):**
  1. `listOrganizations` (1 query)
  2. `Organization.users` called 20 times (20 queries)
  3. `Organization.owner` called 20 times (20 queries)
- **After Mercurius loaders (`apps/api/src/graphql/resolvers/identity-resolvers.ts`):**
  1. `listOrganizations` (1 query)
  2. `Organization.users` batched into **1** `getUsersByOrganizationIds` call across all 20 organization IDs
  3. `Organization.owner` deduplicated by unique `ownerId` (1 call when shared, at most `unique(ownerId)` calls)

Verified in `apps/api/src/graphql/n-plus-one.spec.ts` by comparing `N = 2` vs `N = 20` and asserting constant `O(1)` calls to `getUsersByOrganizationIds`.

---

## 2. Why DataLoader / Mercurius Loaders (vs. Eager Denormalized Joins)

- **Preserves bounded-context boundaries:** GraphQL field loaders call application use cases (`getUsersByOrganizationIds`) rather than writing cross-table Prisma joins inside `apps/api`, keeping `apps/api` free of persistence logic.
- **Avoids over-fetching:** Callers that omit `users` or `owner` pay zero extra queries, whereas an eager join always loads related rows.
