# Code Style and PR Review Guide

Verixa treats code style and PR review as shared engineering standards rather than tacit reviewer preferences. This guide explains the tooling conventions (`eslint`, `prettier`, strict TypeScript), the Clean Architecture boundary checks, the security-review bar, and the checklist every PR is reviewed against.

---

## 1. Formatting and Linting Conventions

Verixa splits formatting and correctness across two complementary tools so neither fights the other:

- **Prettier (`.prettierrc.json` / `.prettierignore`) owns formatting.** Run `pnpm format` to auto-format and `pnpm format:check` in CI. Formatting is automated so reviewers never spend time commenting on whitespace, quotes, or line wrapping.
- **ESLint (`eslint.config.mjs`) owns correctness and static security checks.** A single flat config at the repository root applies across every workspace package, combining:
  - `@eslint/js` recommended rules
  - `typescript-eslint` type-checked recommended rules (`no-floating-promises`, `no-explicit-any`, `require-await`, etc.)
  - `eslint-plugin-import-x` to enforce alphabetized, grouped imports separated by blank lines
  - `eslint-plugin-security` to flag risky Node.js patterns (`detect-object-injection`, `detect-non-literal-fs-filename`, `detect-child-process`, unsafe `RegExp`)
  - `eslint-config-prettier` last, disabling formatting rules inside ESLint so Prettier remains the single source of truth

See [Code Style](code-style.md) and [TypeScript Conventions](typescript-conventions.md) for rule-level rationale.

---

## 2. Clean Architecture Layering Rule

Every bounded context in `packages/<context>/` follows the inward dependency rule defined in [System Architecture section 4](../../planning/ARCHITECTURE.md#4-monorepo-layout):

```
interface  ──▶  application  ──▶  domain
                     ▲
                     │
               infrastructure
```

When reviewing a PR, verify that:

1. **`domain/`** has zero imports from Fastify, Prisma, Redis, `node:fs`, or other contexts' internals (only `@verixa/shared-kernel` primitives when needed).
2. **`application/`** depends only on `domain/` and defines **ports** (interfaces) for persistence, clocks, queues, or external providers — never concrete adapters.
3. **`infrastructure/`** implements application ports and isolates ORM/network/Redis details.
4. **`apps/api/src/composition-root.ts`** is the **only** file allowed to wire `Prisma*` repositories and concrete adapters into use cases. Route handlers in `apps/api/src/routes/` translate HTTP requests/responses and never instantiate adapters or contain business logic.

---

## 3. Security-Review Requirements

Per [System Architecture section 6](../../planning/ARCHITECTURE.md#6-cross-cutting-concerns), PRs touching authentication, credentials, tokens, permissions, persistence, or external inputs must satisfy these security checks:

- **Secrets never logged:** Raw passwords, verification/reset tokens, API keys, session tokens, and signing keys must never appear in `pino` logs, error messages, or audit metadata.
- **Timing-safe comparisons:** Secret/token/signature comparisons use `crypto.timingSafeEqual` (never `===` on raw secret strings).
- **Rate limiting on auth & sensitive flows:** Credential, token-refresh, and verification endpoints must route through the `RateLimiter` port.
- **Input validation at boundaries:** HTTP bodies, params, and queries are validated with strict Zod schemas (`.strict()`) registered with OpenAPI (`registerZodSchema`), and domain invariants are enforced in value objects/entities.
- **Tenant & authorization checks:** Multi-tenant queries enforce `organization_id` isolation and permission checks (`authorization.hasPermission(...)`) without leaking cross-tenant existence.
- **Threat-model alignment:** Changes introducing a new external surface or trust boundary must align with or update the context's threat model in `docs/security/`.

---

## 4. PR Review Checklist

Reviewers (and authors before requesting review) check every item below:

- [ ] **Scope & Issue Link:** PR description starts with plain-text `Closes #N` for assigned issue(s) and avoids unrelated refactors, formatting churn on untouched files, or unrequested dependency upgrades.
- [ ] **Architecture Boundaries:** No upward or cross-context imports (`domain` stays pure; `Prisma*` classes stay in `infrastructure` and `composition-root.ts`).
- [ ] **Tests That Fail Without the Change:** New behavior or bug fixes include unit/contract/integration tests proving the behavior; tests do not merely assert that a symbol exists.
- [ ] **Educational Notes on New Ports & Decisions:** New ports, non-obvious invariants, or tradeoffs include concise docstrings or guide/ADR updates explaining _why_ the seam exists and what alternatives were rejected.
- [ ] **Security Review (when applicable):** Verified against section 3 (no secret logging, timing-safe checks, Zod boundary validation, rate limiting, tenant isolation).
- [ ] **Quality Gates Green:** `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm format:check` pass cleanly.
