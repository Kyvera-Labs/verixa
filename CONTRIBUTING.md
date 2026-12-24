# Contributing to Verixa

Verixa takes contributions through GitHub issues, many of them as part of
[Drips Waves](https://www.drips.network/). This guide walks you from cloning the
repository to opening a passing pull request, explains the monorepo and bounded
context layout, and highlights the conventions every PR must satisfy.

Everyone taking part in the project follows the
[Code of Conduct](CODE_OF_CONDUCT.md). Report conduct problems as it describes,
and security vulnerabilities as described in [SECURITY.md](SECURITY.md).
How contributors become maintainers is described in
[Becoming a maintainer](docs/governance/BECOMING_A_MAINTAINER.md).

---

## 1. Monorepo Layout & Bounded-Context Shape

Verixa is a pnpm monorepo organized around Clean Architecture / Hexagonal
bounded contexts (see [`planning/ARCHITECTURE.md`](planning/ARCHITECTURE.md)
section 4):

```text
verixa/
├── apps/
│   └── api/                 # Fastify HTTP app & composition root
├── packages/
│   ├── identity/            # User & organization identity (follow this as the reference layout)
│   ├── credentials/         # Passwords, email verification, password reset
│   ├── sessions/            # Session & token issuance/revocation
│   ├── authorization/       # RBAC + ABAC policy engine
│   ├── verification/        # Identity verification workflows
│   ├── audit/               # Tamper-evident audit log
│   ├── governance/          # Compliance cases & organizational policies
│   ├── notifications/       # Transactional email/SMS/webhooks & preferences
│   ├── rate-limiting/       # Token bucket, strategies, anomaly detection
│   ├── mfa/                 # TOTP, WebAuthn, backup codes
│   ├── database/            # Prisma schema, migrations, seed, client factory
│   ├── shared-kernel/       # Cross-context primitives (Result, errors, ports)
│   └── config/              # Typed environment configuration
├── docs/                    # Architecture guides, ADRs, security docs, tutorials
├── infra/                   # Docker & CI scripts/checks
├── planning/                # System architecture, roadmap, and issue specs
└── tests/                   # Cross-package integration, CI, and e2e tests
```

Each package in `packages/*` follows the same internal layering (with
`packages/identity` as the canonical example):

```text
packages/<context>/
├── domain/           # Entities, value objects, domain services, domain events (pure TS)
├── application/      # Use cases and ports (interfaces)
├── infrastructure/   # Adapters (Prisma repositories, Redis stores, HTTP senders)
└── interface/        # Context-owned route/resolver adapters (when applicable)
```

Dependencies point **inward**: `interface → application → domain`, and
`infrastructure → application` ports. Only `apps/api/src/composition-root.ts`
imports concrete `Prisma*` or runtime adapters to wire the object graph.

---

## 2. Finding an Issue & Working on a Drips Wave Issue

Open, unassigned issues live in the repository's issue tracker and are indexed
by phase in [`planning/ROADMAP.md`](planning/ROADMAP.md). Every issue follows a
consistent template (problem statement, why it matters, acceptance criteria,
constraints, suggested files, and verification commands).

1. **Pick an issue and ask to be assigned.** Comment on the issue and wait for a
   maintainer to assign it to you before starting. Assignment prevents two
   contributors from building the same thing.
2. **Check its dependencies.** If the issue lists open dependencies, ask on the
   issue before starting.
3. **Work on a dedicated branch in your fork** (for example `feat/...` or
   `fix/issue-<N>`), keeping your diff strictly scoped to that issue's
   acceptance criteria.
4. **Open the pull request with `Closes #N`** in plain text in the description
   (no backticks around `Closes #N` so GitHub links and auto-closes the issue).
5. **Make every required check pass**, including the Malware scan and the
   **Wave issue link** check (which verifies the PR closes an open issue
   assigned to you with a complexity label).

### Complexity and points

Each issue carries a `complexity` label setting the Drips Wave points earned on
merge:

| Label                 | Points | Meaning                                                                |
| --------------------- | ------ | ---------------------------------------------------------------------- |
| `complexity: trivial` | 100    | A small, clearly bounded change with obvious acceptance criteria       |
| `complexity: medium`  | 150    | A standard feature or logic touching several parts of the codebase     |
| `complexity: high`    | 200    | Complex engineering, such as an integration or an architectural change |

If an issue's complexity label looks miscalibrated, raise it on the issue before
starting rather than after.

---

## 3. End-to-End Workflow: Clone to Opened PR

1. **Fork and clone** your fork:
   ```bash
   git clone https://github.com/<your-username>/verixa.git
   cd verixa
   git remote add upstream https://github.com/Kyvera-Labs/verixa.git
   ```
2. **Create a branch** from `upstream/main`:
   ```bash
   git fetch upstream
   git checkout -b feat/<issue>-short-description upstream/main
   ```
3. **Install and configure local services** following the
   [Local Development Environment Guide](docs/guides/local-development.md)
   (and, for the seed data, Postman collection and SDK, the
   [Developer tooling quickstart](docs/guides/developer-tooling-quickstart.md)):
   ```bash
   pnpm install
   cp .env.example .env
   docker compose up -d postgres redis
   pnpm db:wait && pnpm db:migrate
   ```
4. **Implement and test your change**, following the two mandatory PR
   conventions in section 4 below.
5. **Run all quality gates** before committing and pushing:
   ```bash
   pnpm lint && pnpm typecheck && pnpm test && pnpm format:check
   ```
6. **Commit using Conventional Commits**
   ([`docs/guides/conventional-commits.md`](docs/guides/conventional-commits.md)):
   ```bash
   git commit -m "feat(context): concise summary (closes #<N>)"
   ```
7. **Push to your fork and open the PR** against `Kyvera-Labs/verixa:main`,
   filling out [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md)
   with `Closes #<N>` and your verification output.

---

## 4. Mandatory Conventions Every PR Must Satisfy

Every pull request is checked against these foundational conventions:

1. **Ports-and-Adapters Cookbook (Issue 427):** Domain and application logic must
   never import Fastify, Prisma, Redis, or external SDKs directly. Define ports in
   `application/ports/`, implement adapters in `infrastructure/`, and wire them
   in [`apps/api/src/composition-root.ts`](apps/api/src/composition-root.ts)
   (see [`docs/guides/composition-root.md`](docs/guides/composition-root.md) and
   [`docs/guides/code-style-and-review.md`](docs/guides/code-style-and-review.md)).
2. **Coverage-Gate Convention (Issue 037):** New behavior requires tests that
   fail without the change and must meet the workspace coverage thresholds
   enforced in CI (see [`docs/guides/testing/coverage.md`](docs/guides/testing/coverage.md)
   and [`docs/guides/testing/unit-test-conventions.md`](docs/guides/testing/unit-test-conventions.md)).
3. **Privacy-by-design review:** A pull request that adds a Prisma field or model,
   introduces a new use of personal data, or sends data somewhere new must work
   through the [privacy-by-design checklist](docs/privacy/privacy-by-design-checklist.md).
   CI fails when an added Prisma field has no entry in the classification
   registry (`pnpm run check:privacy-by-design`).

### How pull requests are reviewed

A pull request is ready to merge when:

- every acceptance criterion in the issue is met;
- every required CI check passes, including lint, typecheck, tests, formatting,
  and the Malware scan;
- new behavior has tests that fail without the change;
- documentation is updated where the issue asks for it (explaining _why_, not
  only _what_);
- nothing outside the issue's scope is changed (unrelated refactors,
  reformatting untouched files, and unrelated dependency upgrades belong in
  separate PRs).

Maintainers' own pull requests, Dependabot updates, and pull requests a
maintainer labels `no-issue` are exempt from the issue-link rule.

---

## 5. Editor Setup, Local Hooks, and Templates

### Editor setup

Opening the repo in VS Code prompts you to install the recommended extensions in
`.vscode/extensions.json` (ESLint, Prettier, EditorConfig). `.editorconfig`
normalizes indentation and line endings (LF) across editors so diffs stay free
of whitespace churn.

### Local git hooks

`pnpm install` installs a Husky `pre-commit` hook that runs on every commit:

1. **lint-staged** runs `eslint --fix` and `prettier --write` on staged files.
2. **`pnpm typecheck`** runs across the workspace because TypeScript requires
   full-program context to catch cross-package type breaks.

**Why a local hook, not just CI?** Catching lint, formatting, and type errors
at commit time in seconds is far cheaper than discovering them minutes later in
CI. Local hooks complement CI rather than replacing it — CI remains the
unskippable gate.

### Issue and PR templates

Opening a PR pre-fills [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md),
and opening an issue offers [`.github/ISSUE_TEMPLATE/bug_report.md`](.github/ISSUE_TEMPLATE/bug_report.md).
[`.github/CODEOWNERS`](.github/CODEOWNERS) automatically requests the relevant
reviewers.

## Contributor recognition

The README contributors table names contribution types — code, documentation,
review, design, ideas, infrastructure, tests, bug reports, answering
questions, translation — because counting commits alone undervalues the
docs, triage and review work a project depends on.

How it works: when a pull request merges, a maintainer labels it
`recognition:<type>` for each kind of contribution it represents (for
example `recognition:doc` and `recognition:review`), and the
`contributors` workflow updates `.all-contributorsrc` and the README table
automatically. No action is needed from the contributor.

To request recognition for work that did not arrive as a pull request
(design, triage, community support), open an issue naming the person and
the contribution type; a maintainer adds the entry by running
`node scripts/update-contributors.mjs --login <login> --labels recognition:<type>`
or by labelling their next merged PR. Recognition is about visibility, not
ranking: entries are alphabetical and types are listed, never scored.
