# Versioning and Support Policy

Verixa follows Semantic Versioning (SemVer) for all released packages in the `packages/` directory. This document defines what constitutes a breaking change per package, the support window for security patches, and the notice period for deprecations—especially important in a composable-packages model where "breaking" is ambiguous: a change breaking for one package's consumers may not break others.

> **Why this matters:** Verixa is both a platform (the full `apps/api`) and a collection of composable npm packages (each `packages/*`). Consumers downstream—whether they depend on `@verixa/credentials` standalone or on the full platform—need explicit guarantees. Without them, a consumer cannot reason about upgrade risk. This policy makes those guarantees load-bearing before v1.0, so v1.0's commitments do not break downstream work unexpectedly.

## Semantic Versioning

All released packages use Semantic Versioning 2.0.0:

- **MAJOR** version: incompatible API changes (breaking changes)
- **MINOR** version: backward-compatible feature additions
- **PATCH** version: backward-compatible bug fixes

**Before v1.0.0 (pre-release):** All packages remain at `0.x.y`. A MINOR bump (e.g., `0.1.0` → `0.2.0`) may introduce breaking changes without triggering a MAJOR bump, with a **12-week deprecation notice** (see [Deprecation Period](#deprecation-period) below). Once a package reaches v1.0.0, the full SemVer contract applies: breaking changes require a MAJOR bump immediately.

### Why pre-release versioning allows breaking changes with notice

Pre-v1.0 signifies "no stable API yet"—the platform is stabilizing, and downstream adoption is explicitly discouraged. The 12-week notice compensates by giving the rare consumer who depends on pre-v1.0 packages a runway to adapt. Post-v1.0, breaking changes are considered a contract violation and go into a new major version without deprecation grace periods.

## Per-Package Breaking Changes

A breaking change is one that requires a downstream consumer to modify their code to avoid a build error, runtime error, or behavioral change they did not explicitly opt into. Breaking-change definitions are specific to each package's public surface.

The public surface of a package is its `index.ts` export. Only symbols exported there are considered part of the versioning contract; internal modules are not bound by this policy. This applies to all packages equally—`@verixa/shared-kernel`, `@verixa/credentials`, and `@verixa/notifications` are all subject to the same rules, because they all export a contract to downstream packages or npm consumers.

### Examples of breaking changes

These require MAJOR (pre-v1.0: MINOR with notice) or MAJOR (post-v1.0: MAJOR immediately):

#### Domain & Application Layer (use cases, entities, errors, ports)

- Removing a use case class or renaming its constructor parameter
- Removing a parameter from a use case method (e.g., `AuthenticateWithPassword.execute(input)` → `AuthenticateWithPassword.execute()`)
- Changing a parameter from required to optional or vice versa without backcompat shim
- Removing or renaming a domain error (e.g., `AccountNotFoundError` → `UserNotFoundError`)
- Removing a property from a domain entity or value object (e.g., `User.email` removed)
- Changing the type of an entity property in a way that breaks deserialization (e.g., `email: string` → `email: EmailAddress`)
- Removing a port interface (e.g., `PasswordHasher`) that an application layer expects to inject
- Changing a port's method signature (e.g., `hash(password: string): Promise<string>` → `hash(password: string, cost: number): Promise<string>`)

#### Infrastructure Layer adapters

- Removing a public adapter class (e.g., `PrismaUserRepository`)
- Changing the constructor signature of an adapter, unless a backward-compatible overload is provided
- Removing a dependency export (e.g., a Prisma-based user repository is the only way to get users; removing it without an alternative is breaking)

#### Database schema (Prisma)

- Removing a table or field without a migration that handles existing data
- Renaming a table or field (a migration must handle the rename or the query layer breaks)
- Changing a field's type in a way that breaks queries or data conversion

#### Configuration

- Removing an environment variable or configuration key without a default or fallback
- Changing a configuration key's expected type or format (e.g., `PORT=3000` → `PORT="3000"` now required)
- Removing a supported configuration value (e.g., disabling a strategy that existed before)

#### Event signatures

- Removing a property from a domain event class
- Changing the type of an event property in a way that breaks existing event handlers
- Removing the event entirely

### Examples of _not_ breaking changes

These are MINOR or PATCH and do not require downstream changes:

- Adding a new use case, entity, error, or port
- Adding an optional parameter to a use case method (downstream calls without it still work)
- Adding a new property to a domain entity or value object (existing code reading that property can skip it; existing code writing it ignores the new field)
- Adding a new adapter implementation without removing the old one
- Adding a table or field to the database, with a sensible default
- Adding a new environment variable with a sensible default
- Adding a new domain event (existing event handlers do not break; new handlers can opt into it)
- Adding an overload to a method (old call sites still work)
- Fixing a bug that changes runtime behavior _only if the old behavior was not intentionally relied upon by existing code_ (judgment call; document it in the release notes to let consumers decide if they're affected)

### Cross-package dependencies

Packages within Verixa depend on each other (e.g., `@verixa/credentials` depends on `@verixa/identity`). **A breaking change in a dependency triggers a breaking change in anything that depends on it.**

Example: `@verixa/identity` removes the `User.email` property. `@verixa/credentials` reads `User.email` in `AuthenticateWithPassword`. Now `@verixa/credentials` is broken, and must release a MAJOR version (or MINOR with notice, pre-v1.0) even though it changed no code itself.

This is why the internal `@verixa/*` packages stay private and are not published to npm until after v1.0: internal breaking changes do not break "downstream" in the npm sense (because there is no downstream outside the monorepo yet). Once packages are published and v1.0 is released, maintainers must manage breaking changes across the full dependency graph.

## Deprecation Period

When a breaking change is planned, it is announced at least **12 weeks** before the change lands.

### Deprecation announcement

An issue is opened (not part of the roadmap; a separate tracking issue) at the start of the deprecation window, titled `Deprecate: <what>` or `Breaking: <what> (12-week notice)`. The issue is tagged `breaking-change` and is linked in `CHANGELOG.md` under a `## Deprecations` section. The notice includes:

1. **What is changing.** Exactly what will be removed or altered (the use case class, the error type, the config key, etc.)
2. **Why.** The reasoning: is it a design correction, a simplification, a consolidation with other work, or a move toward v1.0 stability?
3. **When.** The date (12 weeks out) when the change will land.
4. **How to migrate.** Step-by-step instructions on what downstream code must do to remain compatible.
5. **Migration path.** Often a new API that provides the replacement behavior.

### Backcompat shim during deprecation window

During the 12 weeks, the old API is left in place but marked with a `@deprecated` JSDoc comment:

```typescript
/**
 * @deprecated Use {@link newUseCase} instead. See issue #NNN for migration guide.
 * This method will be removed 2026-04-15.
 */
async execute(input: OldInput): Promise<Result<OldOutput, OldError>> {
  // ...
}
```

TypeScript and IDEs surface this warning to consumers when they use the deprecated symbol. Tests continue to pass. The old path and new path coexist, so consumers can migrate at their pace.

### Applying the policy

- **Issue #NNN** is filed 12 weeks before removal.
- **Week 0–12:** Old API works, deprecation notice visible in JSDoc and issue.
- **Week 12:** Breaking change lands in a MINOR release (pre-v1.0) or MAJOR release (v1.0+). Old API is removed.

### Exception: Security-critical breaking changes

If a breaking change addresses a **high-risk security issue** (credential leakage, authentication bypass, unauthorized access), it may be applied with less notice:

- **1-week notice** minimum: If the issue is public or widely known, consumers have 1 week to upgrade.
- **24-hour notice** (or none): If the fix requires patching an actively exploited vulnerability and disclosure has not happened yet, the fix is released immediately as a PATCH (pre-v1.0) or PATCH/MINOR/MAJOR (post-v1.0, as appropriate).

The package's security contact is notified ahead of release (see `SECURITY.md`).

## Security Patch Support

### Supported versions

- **Current release (N):** Receives bug fixes, security patches, and new features.
- **Previous release (N–1):** Receives security patches only. No new features.
- **N–2 and earlier:** End of life (EOL). No patches.

A "release" is a version bump that ships a git tag and a GitHub Release. Since Verixa is pre-v1.0 and all packages are private, the first N will be v1.0.0. Once v1.0 ships and packages are published to npm, this policy applies immediately.

### Security patch window

A security patch is released as a PATCH version (e.g., `1.0.0` → `1.0.1`, or `1.1.0` → `1.1.1`). It may also be backported to N–1 as a PATCH on that branch (e.g., `1.0.1`). No PATCH includes new features; it may incidentally fix non-security bugs if they block the security fix or are closely related, but features go in MINOR or MAJOR releases.

### CVE and CVSS scoring

If a vulnerability is assigned a CVE, the fix is prioritized by its CVSS score:

- **CVSS ≥ 9.0 (Critical):** Fixed and released immediately (1 week max).
- **CVSS 7.0–8.9 (High):** Fixed and released within 2 weeks.
- **CVSS < 7.0 (Medium/Low):** Fixed in the next planned release (no SLA).

This applies to all published packages. For pre-v1.0 (private) packages, the response time is similar but less formal; once packages are published, the SLA is enforced per the security policy in `SECURITY.md`.

## Communicating changes

### In commit messages and pull requests

Conventional Commits are used:

```
feat(credentials): add email enumeration protection

- Use constant-time response timing for failed login
- Closes #123
```

A breaking change is flagged with `BREAKING CHANGE:` in the commit message footer:

```
feat(credentials)!: remove old password reset flow

BREAKING CHANGE: ConfirmPasswordReset no longer accepts a deprecated
`resetToken` parameter. Use `token` instead.

Closes #456
```

The `!` and footer trigger semantic-release to bump MAJOR (post-v1.0) or are recorded in the changelog (pre-v1.0, with the 12-week rule applied separately).

### In release notes

GitHub Release notes (auto-generated from commits) include:

- **Features:** New APIs, capabilities, behavior changes.
- **Bug Fixes:** Patches to existing behavior.
- **Breaking Changes** (if any): Exactly what changed, why, and how to migrate. For pre-v1.0 packages, a note that the change is subject to the 12-week deprecation rule.
- **Security Fixes** (if any): CVE identifier (if assigned), CVSS score, impact, and mitigation.

Release notes link to the full issue on GitHub so consumers can ask questions.

### In `CHANGELOG.md`

Manual entries (maintained by maintainers) supplement the auto-generated release notes:

```markdown
## [1.0.0] - 2026-03-15

### Added

- Identity: Organization multi-tenancy support (issue #300)

### Changed

- Sessions: Refresh token rotation now enabled by default (issue #310)

### Deprecated

- Credentials: `confirmPasswordReset` method (deprecated 12 weeks ago). Use `ConfirmPasswordReset` use case. Closes #420.
- Authorization: `hasPermission` helper (deprecated 12 weeks ago). Use the `CheckPermission` use case. Closes #425.

### Removed

- Credentials: `confirmPasswordReset` method (deprecated in v0.9.0).
- Authorization: `hasPermission` helper (deprecated in v0.9.0).

### Security

- Audit: Fixed hash-chain verification to close replay vulnerability (CVE-2026-XXXXX, CVSS 8.1). Closes #450.
```

## v1.0 Readiness Checklist

Before v1.0.0 is released, the following must be true:

- [ ] All pre-v1.0 breakage is behind us. No pending deprecations from pre-v1.0 that are still unresolved (all 12-week windows have closed, or were waived).
- [ ] This policy is documented and communicated to contributors (you are reading it).
- [ ] Security contact is listed in `SECURITY.md` and known to the team.
- [ ] Semantic-release automation is tested and known to work (dry-run performed).
- [ ] Package boundaries are stable: each `packages/*` exports a coherent, documented public surface via `index.ts`.
- [ ] Dependency graph is known: each package's `package.json` dependencies are reviewed; circular dependencies are eliminated.
- [ ] All packages are ready for publication to npm (license, README, inline docs, examples).

## Questions and edge cases

### What if a dependency's breaking change cascades through five packages?

If `@verixa/shared-kernel` removes an error type, and five packages depend on it, all five must release a breaking change (or MINOR with notice, pre-v1.0). The maintainers must coordinate the release; often, all five ship in the same release cut, so the cascade is atomic from a consumer's perspective.

### What if we want to change behavior but keep the API stable?

That is a PATCH or MINOR, not a breaking change. The consumer's code runs without modification. If the new behavior is opt-in, ship a MINOR with a new parameter or flag. If it is automatic, document the behavior change clearly in release notes.

### What if we publish to npm before v1.0?

The policy applies in full. Any published package, regardless of version number, must follow SemVer. If a pre-v1.0 package (e.g., `0.5.0`) is published to npm, breaking changes still require 12-week notice, and the security support window applies. This is why pre-v1.0 packages remain private: avoiding the complexity of managing public pre-release SemVer commitments until the team is ready for v1.0.

### How do we handle typos or unintended breaking changes?

If a breaking change lands without notice and is determined to be a mistake (e.g., a critical property removed by accident), the fix is a PATCH on the next version:

```
fix(credentials): restore User.email property

Accidentally removed in v0.5.0. Restore it immediately.

Fixes #600
```

No new MINOR/MAJOR is needed; the removal was unintended, so the restore is a fix.

### Can a package stay pre-v1.0 forever?

No. Verixa is committed to v1.0 and beyond. A package's pre-v1.0 period is intended to be bounded—typically 1–2 years from the project's start. Post-v1.0, all packages share the full SemVer contract. The roadmap specifies the v1.0 target date.

## Related policies

- **Conventional Commits:** See `docs/guides/conventional-commits.md`.
- **Security:** See `SECURITY.md` for CVE disclosure, vulnerability reporting, and the security contact.
- **Contributing:** See `CONTRIBUTING.md` for the pull request workflow, complexity labels, and what happens when a breaking change is not properly noticed.
