# Index Review: Sessions, Authorization, and Audit

This review audits B-tree indexes across the high-read and high-write contexts in `packages/database/prisma/schema.prisma` (`sessions`, `authorization`, and `audit`).

---

## 1. Sessions (`sessions`, `refresh_tokens`)

- **`sessions`:** Replaced the single-column `@@index([userId])` with the composite `@@index([userId, revokedAt])` (migration `20261217010000_index_review_sessions_authz_audit`).
  - **Why:** Active-session queries (`WHERE user_id = $1 AND revoked_at IS NULL`) can satisfy both predicates directly in the index without scanning historical revoked rows, while `LogoutEverywhere` (`WHERE user_id = $1`) still uses the leading `user_id` column via prefix scan. Keeping both `(user_id)` and `(user_id, revoked_at)` would be redundant write amplification.
  - `@@index([expiresAt])` remains for expired-session cleanup sweeps.
- **`refresh_tokens`:** `token_hash` has a `@unique` B-tree index (`refresh_tokens_token_hash_key`), giving `O(log N)` index lookups on token rotation, plus `@@index([sessionId])` and `@@index([expiresAt])`.

---

## 2. Authorization (`roles`, `permissions`, `role_permissions`, `user_role_assignments`)

- **`user_role_assignments`:** Hot-path permission checks filter on `(user_id, organization_id)`, already covered by `@@index([userId, organizationId])` and `@@unique([userId, organizationId, roleId])`.
- **`role_permissions`:** Composite primary key `@@id([roleId, permissionId])` covers role-to-permission expansion; `@@index([permissionId])` covers reverse lookups.
- **`roles` / `permissions`:** Unique indexes on `roles(name)` and `permissions(key)` support point lookups.

---

## 3. Audit (`audit_log_entries`) — Write-Amplification Tradeoff

`audit_log_entries` is append-heavy and never updated. Every extra B-tree index forces PostgreSQL to update another index page on every `INSERT`, directly reducing audit-append throughput.

- **Retained:** `@unique` on `sequence` and `hash` (required for chain integrity) and the 4 composite keyset-pagination indexes `(actor_id, sequence)`, `(subject_id, sequence)`, `(action, sequence)`, and `(occurred_at, sequence)`.
- **Avoided:** Redundant single-column indexes on `actor_id`, `subject_id`, `action`, or `occurred_at`. Each composite `(col, sequence)` index already serves prefix equality filters while avoiding duplicate index maintenance on append.
