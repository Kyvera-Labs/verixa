# Query Performance Audit (Issue 441)

Audit of repository `find` and `save` operations against the Issue 059 benchmark
methodology ([baseline.md](./baseline.md)), establishing how regressions above
`20%` are detected and which query patterns require follow-up work.

## Running the audit

```sh
docker compose up -d postgres
pnpm db:migrate:deploy
pnpm db:benchmark -- --json /tmp/bench-current.json
# Compare against a prior capture from the same hardware:
pnpm db:benchmark -- --baseline /tmp/bench-baseline.json
```

`packages/identity/scripts/benchmark-repositories.ts` executes 20 warm-up calls
followed by 200 measured iterations per operation (`BENCH_WARMUP` / `BENCH_ITERATIONS`)
and flags any operation whose `p50` or `p95` increases by more than `20%`
(`REGRESSION_THRESHOLD_PCT = 20`) as `REGRESSED (>20%)`.

## Why numeric baselines are not committed to git

As [baseline.md](./baseline.md) documents, round-trip latency for single-row
repository calls is dominated by local Postgres IPC, CPU frequency, and container
storage. Committing one developer laptop's millisecond numbers would cause every
different machine (and CI runner) to fail or ignore the threshold. The rejected
alternative was checking in fixed millisecond thresholds in `audit-441.md`;
instead, the script compares a host's current `--json` output against a
`--baseline` snapshot captured on that same host.

## Repository operations audited

| Context     | Repository                         | Operation                    | Primary predicate / access path                           | Baseline status      | Follow-up                                            |
| ----------- | ---------------------------------- | ---------------------------- | --------------------------------------------------------- | -------------------- | ---------------------------------------------------- |
| Identity    | `PrismaUserRepository`             | `save` (insert / update)     | PK `id` upsert + unique `email` (`citext`)                | `BASELINE_UNSET`     | —                                                    |
| Identity    | `PrismaUserRepository`             | `findById` / `findManyByIds` | `id` + `deleted_at IS NULL`                               | `BASELINE_UNSET`     | —                                                    |
| Identity    | `PrismaUserRepository`             | `findByEmail`                | `email` (`citext` unique) + `deleted_at IS NULL`          | `BASELINE_UNSET`     | —                                                    |
| Identity    | `PrismaUserRepository`             | `existsByEmail`              | `email` (`citext` unique)                                 | `BASELINE_UNSET`     | —                                                    |
| Identity    | `PrismaOrganizationRepository`     | `findById` / `findBySlug`    | PK `id` / unique `slug` (`citext`)                        | `BASELINE_UNSET`     | —                                                    |
| Identity    | `PrismaOrganizationRepository`     | `findAll`                    | `status <> 'deleted' ORDER BY created_at DESC`            | Flagged (structural) | [#397](../../packages/database/prisma/schema.prisma) |
| Identity    | `PrismaOrganizationMembershipRepo` | `findActiveMembership`       | `(user_id, organization_id, status = 'active')`           | `BASELINE_UNSET`     | —                                                    |
| Identity    | `PrismaInvitationRepository`       | `findPendingByOrganization`  | `(organization_id, status = 'pending', expires_at > now)` | Flagged (structural) | [#397](../../packages/database/prisma/schema.prisma) |
| Credentials | `PrismaCredentialRepository`       | `findByUserId` / `save`      | unique `user_id` / PK `id`                                | `BASELINE_UNSET`     | —                                                    |
| Credentials | `PrismaEmailVerificationTokenRepo` | `invalidateForUser`          | `(user_id, consumed_at IS NULL)`                          | Flagged (structural) | [#397](../../packages/database/prisma/schema.prisma) |
| Credentials | `PrismaPasswordResetTokenRepo`     | `invalidateForUser`          | `(user_id, consumed_at IS NULL)`                          | Flagged (structural) | [#397](../../packages/database/prisma/schema.prisma) |

> **Environment note:** This repository sandbox has no running Postgres daemon,
> so live `p50`/`p95` timings are marked `BASELINE_UNSET` rather than fabricated.
> Run `pnpm db:benchmark` against local Docker Postgres to populate host-specific
> deltas.

## Follow-up actions surfaced

1. **Runtime visibility (Issue #396 / roadmap 442):** Capture slow Prisma query
   events above a configurable threshold (`SLOW_QUERY_THRESHOLD_MS`, default
   `100` ms) with redacted parameters in non-production environments.
2. **Composite index alignment (Issue #397 / roadmap 443):** Add missing
   composite indexes for `organizations (status, created_at)`,
   `invitations (organization_id, status, expires_at)`, and
   `email_verification_tokens` / `password_reset_tokens (user_id, consumed_at)`.
