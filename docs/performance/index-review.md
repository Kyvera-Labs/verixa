# Index Review: Identity & Credentials (Issue 443)

Review of every Prisma index in `packages/identity` and `packages/credentials`
against actual repository query predicates in `packages/database/prisma/schema.prisma`.

## Query-to-index mapping

### Identity context

| Table                      | Repository query pattern                                                                                           | Index before                                      | Index after                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `users`                    | `findById` (`id`), `findByEmail` (`email` citext), `deletedAt` retention sweep                                     | PK `id`, unique `email`, `(deleted_at)`           | Unchanged                                                                                                               |
| `organizations`            | `findById` (`id`), `findBySlug` (`slug` citext)                                                                    | PK `id`, unique `slug`                            | Unchanged                                                                                                               |
| `organizations`            | `findAll` (`status <> 'deleted' ORDER BY created_at DESC`)                                                         | None                                              | `organizations_status_created_at_idx (status, created_at DESC)`                                                         |
| `organization_memberships` | `findActiveMembership` (`user_id`, `organization_id`, `status = 'active'`), `findByOrganizationId`, `findByUserId` | `(organization_id)`, `(user_id, organization_id)` | Unchanged (prefix covers `user_id`)                                                                                     |
| `invitations`              | `findById`, `findByTokenHash`, expiry sweep                                                                        | PK `id`, unique `token_hash`, `(expires_at)`      | Unchanged                                                                                                               |
| `invitations`              | `findPendingByOrganization` (`organization_id`, `status = 'pending'`, `expires_at > now`)                          | `(organization_id, status)`                       | `invitations_organization_id_status_expires_at_idx (organization_id, status, expires_at)` (drops narrower prefix index) |

### Credentials context

| Table                       | Repository query pattern                               | Index before                        | Index after                                                                                             |
| --------------------------- | ------------------------------------------------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `credentials`               | `findByUserId` (`user_id`), `save` (`id`)              | PK `id`, unique `user_id`           | Unchanged                                                                                               |
| `email_verification_tokens` | `findByTokenHash`, expiry sweep                        | unique `token_hash`, `(expires_at)` | Unchanged                                                                                               |
| `email_verification_tokens` | `invalidateForUser` (`user_id`, `consumed_at IS NULL`) | `(user_id)`                         | `email_verification_tokens_user_id_consumed_at_idx (user_id, consumed_at)` (drops narrower `(user_id)`) |
| `password_reset_tokens`     | `findByTokenHash`, expiry sweep                        | unique `token_hash`, `(expires_at)` | Unchanged                                                                                               |
| `password_reset_tokens`     | `invalidateForUser` (`user_id`, `consumed_at IS NULL`) | `(user_id)`                         | `password_reset_tokens_user_id_consumed_at_idx (user_id, consumed_at)` (drops narrower `(user_id)`)     |

## Why composite indexes replace narrower prefix indexes

In PostgreSQL B-tree indexes, a leading-column index `(a)` is redundant once
`(a, b)` exists for equality lookups on `a` (likewise `(organization_id, status)`
is redundant once `(organization_id, status, expires_at)` exists). Keeping both
doubles write amplification on every `INSERT` and `UPDATE` for zero read
benefit.

The rejected alternative was creating Postgres partial indexes (for example
`WHERE consumed_at IS NULL`) via raw SQL only. Standard composite B-tree
indexes keep `schema.prisma` as the single source of truth, remain visible to
`prisma migrate diff`, and still support both `user_id`-only and
`(user_id, consumed_at IS NULL)` predicates.

## Verification

- Migration safety: `pnpm check:migration-safety` validates
  `packages/database/prisma/migrations/20261005000000_index_review_identity_credentials/migration.sql`.
- `EXPLAIN` assertions: `tests/integration/index-usage.spec.ts` asserts index
  access (`Index Scan` / `Index Only Scan` / `Bitmap Index Scan`) on seeded
  tables (`>1000` rows) when run against Postgres (`docker compose up -d postgres`).
- Note: Postgres is not running in this local sandbox, so live `EXPLAIN ANALYZE`
  plans are verified in CI's Postgres service job rather than locally.
