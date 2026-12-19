# Contributing to Verixa

Verixa takes contributions through GitHub issues, many of them as part of
[Drips Waves](https://www.drips.network/). Start with
[Working on a Drips Wave issue](#working-on-a-drips-wave-issue) below; the
rest of this document covers the local developer workflow.

## Working on a Drips Wave issue

Every issue follows the same layout: a description and why it matters, its
complexity, requirements and context (acceptance criteria, constraints, files
to read first), suggested execution, the changes to implement, how to test
and commit, and the guidelines the pull request is reviewed against.

1. **Pick an issue and ask to be assigned.** Comment on the issue and wait
   for a maintainer to assign it to you before you start. Assignment stops
   two people building the same thing.
2. **Check its dependencies.** If the issue depends on work that is still
   open, ask on the issue before starting.
3. **Work on a branch in your fork**, using the branch name the issue
   suggests, and keep the change to that issue's acceptance criteria.
4. **Open the pull request with `Closes #N`** in the description, where
   `N` is the issue number. The pull request template has a place for it.
5. **Make every required check pass**, including the Malware scan. The
   **Wave issue link** check confirms that the pull request closes an open
   issue assigned to you that has a complexity label; if it fails, its
   summary says what to fix, and editing the description re-runs it.

### Complexity and points

Each issue has one `complexity` label, which sets the points earned when the
pull request that closes it is merged:

| Label                 | Points | Meaning                                                                |
| --------------------- | ------ | ---------------------------------------------------------------------- |
| `complexity: trivial` | 100    | A small, clearly bounded change with obvious acceptance criteria       |
| `complexity: medium`  | 150    | A standard feature or logic touching several parts of the codebase     |
| `complexity: high`    | 200    | Complex engineering, such as an integration or an architectural change |

If you think an issue's complexity is wrong, say so on the issue before
starting rather than after.

### How pull requests are reviewed

A pull request is merged when:

- every acceptance criterion in the issue is met;
- every required check passes, including the Malware scan;
- new behaviour has tests that fail without the change;
- documentation is updated where the issue asks for it;
- nothing outside the issue's scope is changed: unrelated refactors,
  formatting and dependency upgrades go in their own pull requests.

Maintainers' own pull requests, Dependabot updates, and pull requests a
maintainer labels `no-issue` are exempt from the issue-link rule.

## Getting started

See the [README quickstart](README.md#quickstart) for prerequisites and the
core `pnpm` commands (`build`, `typecheck`, `test`, `lint`, `format`).

## Unit tests

Follow the [unit test conventions](docs/guides/testing/unit-test-conventions.md)
for test naming, setup, fixtures, mocks, and time-dependent behavior. Consistent
tests are easier to review and make failures point to the behavior that broke,
rather than to incidental implementation details.

## Editor setup

Opening the repo in VS Code prompts you to install the recommended
extensions in `.vscode/extensions.json` (ESLint, Prettier, EditorConfig).
`.editorconfig` normalizes indentation and line endings (LF) across editors
and operating systems — without it, a contributor on an editor that defaults
to CRLF or tabs produces diffs that are noisy with whitespace churn on every
line they touch, obscuring the actual change. EditorConfig fixes this at the
source (the editor itself respects it while you type) rather than relying on
Prettier to clean it up after the fact.

## Local git hooks

Running `pnpm install` sets up a `pre-commit` hook (via
[Husky](https://typicode.github.io/husky/)) that runs automatically on every
`git commit`:

1. **[lint-staged](https://github.com/lint-staged/lint-staged)** runs ESLint
   (with `--fix`) and Prettier against only the files you staged — not the
   whole repo — auto-fixing what it can and re-staging the result. If an
   issue can't be auto-fixed (e.g. a real lint error like `no-explicit-any`),
   the commit is blocked with the error printed to your terminal.
2. **`pnpm typecheck`** then runs across the whole workspace. This one isn't
   scoped to staged files — TypeScript needs full-program context to type-check
   correctly (a change in one file can break a caller in another), so there's
   no meaningful way to "typecheck only the staged files."

If the hook blocks your commit, fix what it reports and commit again — it
doesn't skip or bypass anything you'd need to fix eventually anyway.

### Why a local hook, not just CI

This is a **shift-left** quality gate: catching a problem at the moment you
create it (locally, in seconds) is cheaper than catching it after a push (in
CI, minutes later, often after you've mentally moved on) or after a review
comment (after someone else's time is spent noticing it). The hook and CI
intentionally run the _same_ commands (`eslint`, `prettier --check`,
`tsc --noEmit`) — the hook is a fast local preview of what CI will enforce
anyway, not a separate set of rules.

### Tradeoffs

Local hooks aren't a replacement for CI — they're a convenience layered on
top of it:

- A hook can be bypassed (`git commit --no-verify`), skipped by contributors
  who never ran `pnpm install`, or simply not exist yet on a fresh clone
  before the first install finishes. CI is the actual, unskippable gate;
  Phase 19 adds a CI job that runs the same checks so nothing merges without
  them regardless of what happened locally.
- Hooks add friction to every commit, which is the point (catching issues
  early) but also a real cost — keeping the hook fast (staged-files-only
  linting, not a full test suite) matters so it doesn't get reflexively
  bypassed out of impatience.

## Commit messages

See [`docs/guides/conventional-commits.md`](docs/guides/conventional-commits.md)
— commit messages are linted locally and in CI.

## Issue and PR templates

Opening a PR pre-fills [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md)
(linked issue, description, testing notes, a pre-merge checklist); opening an
issue offers [`.github/ISSUE_TEMPLATE/bug_report.md`](.github/ISSUE_TEMPLATE/bug_report.md).
These exist to front-load the information a maintainer needs to triage or
review — without them, that information gets pulled out one comment at a
time, which costs more of a maintainer's time, in public, than asking for it
up front in a template. [`.github/CODEOWNERS`](.github/CODEOWNERS) defines
who's automatically requested for review.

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
