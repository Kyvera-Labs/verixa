# Testing

[Vitest](https://vitest.dev/) is the test runner for the whole monorepo.
Every package (`apps/api`, `packages/config`, `packages/shared-kernel`, and
every package added after them) has its own `vitest.config.ts`, which
`mergeConfig`s the shared base at the repo root (`vitest.config.ts`) with
that package's own `test.name` (shown in output to tell packages apart when
tests run concurrently):

```ts
// packages/<name>/vitest.config.ts
import { defineConfig, mergeConfig } from "vitest/config";
import baseConfig from "../../vitest.config.js";

export default mergeConfig(baseConfig, defineConfig({ test: { name: "@verixa/<name>" } }));
```

## Commands

```bash
pnpm test              # run every package's tests once (CI mode)
pnpm test:coverage     # same, with a coverage report per package
```

Both delegate to `pnpm -r run test[:coverage]`, so pnpm runs each package's
tests separately, in its own process, with that package's own
`node_modules` and working directory — not one giant test run across the
whole repo. This matters once packages import each other (Issue 007): a
package's tests need to resolve its dependencies exactly the way that
package would at runtime.

How long each suite may take, how CI checks it, and why the worker pool is
configured the way it is: [`testing/performance-budget.md`](./testing/performance-budget.md).

Coverage uses the `v8` provider (`@vitest/coverage-v8`) and writes `text`
(terminal), `html`, and `lcov` reports to each package's `coverage/`
directory (git-ignored, regenerated on every `test:coverage` run).

Coverage shows which lines ran, not whether a test would notice them being
wrong. For `shared-kernel` and `identity`, mutation testing checks that
(`pnpm run test:mutation` in the package):
[`testing/mutation-testing.md`](./testing/mutation-testing.md).

## Unit vs. integration vs. e2e — where each lives here

- **Unit tests** (`*.spec.ts`, colocated next to the file they test, e.g.
  `domain/result.ts` / `domain/result.spec.ts`) test one module in
  isolation — pure functions, a single class, a use case against in-memory
  fakes. These are the vast majority of tests in this repo and should run in
  milliseconds with no I/O.
- **Integration tests** (`tests/integration/`, its own workspace package —
  `@verixa/integration-tests`) exercise a real boundary — an HTTP route
  through Fastify's actual routing/serialization, or (starting Phase 03) a
  repository against a real database via Testcontainers. Slower than unit
  tests, but they catch bugs unit tests structurally can't: wrong content
  type, a validation rule that only fires at the HTTP layer, a SQL query
  that's syntactically fine but wrong.
- **Contract tests** (`apps/api/tests/contract/openapi-contract.test.ts`)
  replay representative recorded/fixture requests against OpenAPI 3.1
  schemas using tools such as `openapi-response-validator`. They enforce that
  the published contract actually matches what the API produces, preventing
  specification drift between design artifacts and runtime implementations.
- **End-to-end tests** (Phase 21) exercise a fully running system — the kind
  of test that would still catch a bug even if every individual unit and
  integration test passed, because it's the only kind that includes _every_
  layer at once (start of an HTTP request from a real client to a real
  response, no test-harness shortcuts). These are the slowest and most
  brittle, so they're reserved for critical user-facing flows, not every
  code path.

The rule of thumb for where a _new_ test belongs: test the smallest thing
that would actually catch the bug you're worried about. A validation rule
belongs in a unit test next to the validator; "does this route return the
right status code for a duplicate email" belongs in an integration test
that goes through real HTTP; "does the response structure match the OpenAPI contract"
belongs in a contract test; "can a user actually register end-to-end" is
the rare case that justifies an e2e test.

## The HTTP integration test harness

`tests/integration/helpers/http-client.ts` boots a real `apps/api` Fastify
instance in-process and hands back a [Supertest](https://github.com/ladjs/supertest)
agent bound to it:

```ts
import { createHttpTestClient, type HttpTestClient } from "./helpers/http-client.js";

describe("GET /health", () => {
  let client: HttpTestClient | undefined;

  afterEach(async () => {
    await client?.close(); // always close, even on failure
    client = undefined;
  });

  it("responds with 200 over real HTTP", async () => {
    client = await createHttpTestClient();
    const response = await client.request.get("/health");
    expect(response.status).toBe(200);
  });
});
```

It imports `@verixa/api/app` — a dedicated `exports` subpath
(`apps/api/package.json`) that resolves to just `buildApp()` — rather than
`@verixa/api` itself, which is `server.ts`: that module calls `loadConfig()`
and `app.listen()` as side effects of being imported, which is exactly what
a test harness must not trigger (it wants a fresh, unstarted app instance
per test, not the one real server instance racing to bind a port).

### Why go through real HTTP instead of calling the route handler directly

It would be faster to import `buildApp`'s route handler function and call it
like a plain function. That's tempting, and wrong for integration tests:
calling the handler directly skips everything Fastify does _around_ it —
request parsing, schema validation, serialization of the response back to
JSON, content-type headers, error-handler middleware. A bug in any of those
(a route that returns the right object but forgets to `JSON.stringify`-compatible
types, so serialization silently drops a field) is invisible to a test that
calls the handler function directly, because that layer never ran. Routing
the test through `supertest(app.server)` — real HTTP, over a local socket —
exercises the exact same code path a real client hits.

### Clean teardown

`client.close()` calls Fastify's `app.close()`, which shuts down the
underlying HTTP server and closes it cleanly — the `afterEach` hook always
calls it, including when the test itself fails (`afterEach` still runs), so
a failing assertion never leaks an open server handle into the next test.

### Snapshotting response shapes

Stable response shapes (the error envelope, pagination wrappers) can be
snapshotted through this harness to catch accidental shape drift. When to
do that, when not to, and how to review a snapshot diff:
[`testing/snapshot-testing.md`](./testing/snapshot-testing.md).

## Contract testing: one suite, multiple implementations

`packages/identity/infrastructure/testing/` (Issue 031) holds two things
that work together:

- **In-memory fakes** (`InMemoryUserRepository`,
  `InMemoryOrganizationRepository`,
  `InMemoryOrganizationMembershipRepository`, `InMemoryInvitationRepository`)
  — real implementations of the application-layer repository ports, backed
  by a plain `Map` instead of a database. Every use case's tests construct
  one of these and pass it to the use case under test, so testing
  `RegisterUser` or `CreateOrganization` never needs a running database.
- **Contract test suites** (`infrastructure/testing/contracts/*.contract.ts`)
  — a reusable function per port (e.g. `userRepositoryContract`) that takes
  a factory (`() => UserRepository`) and runs a fixed set of behavioral
  assertions against whatever it returns: does `findById` return `undefined`
  for a never-saved id, does `save` behave as an idempotent upsert, does
  `existsByEmail` actually reflect what's been saved.

`repository-contract.spec.ts` runs each contract against its in-memory
implementation today. The reason the contract lives in its own
non-`.spec.ts` file, exported as a plain function, is Phase 03: when the
Prisma-backed adapters are built, their test file imports the _same_
`userRepositoryContract` function and calls it with a factory that returns
a real, database-backed repository instead. Both implementations are
proven to satisfy the exact same behavioral contract — not just "compiles
against the same TypeScript interface," which says nothing about whether
`findByEmail` on the Prisma adapter actually does the same case-insensitive
match the in-memory one does by construction (`Email.equals`).

This only works because the contract asserts on _observable behavior_
(what `find`/`save`/`exists` return), never on implementation details like
"is backed by a `Map`" — a contract that leaked implementation details
couldn't run unmodified against a second implementation, which defeats the
point.

## Coverage as a floor, not a target

`packages/identity/vitest.config.ts` (Issue 037) sets coverage thresholds —
90% statements/lines, 85% functions/branches — enforced by a dedicated
"Identity coverage gate" CI step (`pnpm --filter @verixa/identity run
test:coverage`), separate from the plain `pnpm test` step so coverage
collection (slower than a plain test run) doesn't run for every package on
every push, only for the context that's declared its floor.

**A coverage number is a floor, not a target.** 90% line coverage means "at
most 10% of lines have never executed during a test run" — it says nothing
about whether the assertions on the lines that _did_ run actually check the
right thing. A test that calls a function and asserts nothing meaningful
inflates coverage without proving anything; a coverage gate can't tell that
test apart from a real one. What it _does_ reliably catch: an entire branch,
function, or file that no test touches at all — dead-in-practice code, or a
new code path someone forgot to test entirely. Treat a coverage drop as
"something plausibly untested landed," worth investigating, not as "the
suite is now worse" — and don't chase 100%, which mostly rewards testing
trivial getters and defensive branches that can't actually happen, at the
cost of time better spent on tests that assert real behavior.

The interface-only files under `application/ports/` are excluded from the
denominator entirely (`coverage.exclude` in `vitest.config.ts`), not just
left uncovered — a TypeScript `interface` compiles to nothing at all, so
there is no statement there for a test to ever execute; including it would
either always show 0% for a file with zero total statements, or silently
inflate the ratio depending on how the reporter handles an empty
denominator. Excluding it is the accurate statement of intent: "this file
has no runtime behavior to measure," not "this file is untested."

This package's setup (thresholds + CI gate + a documented exclusion
policy for genuinely uncoverable files) is the template every future
bounded-context package should copy once it's similarly complete.

## Sample tests as a template, not a target

Every package that exists purely as foundational tooling right now (there
isn't one at the moment — `packages/config` and `packages/shared-kernel`
both already have real tests) would get one trivial passing test just to
prove the runner and config work, to be replaced by real tests as soon as
real code lands. Don't leave a placeholder test behind once a package has
actual coverage — a `expect(true).toBe(true)` test sitting next to real
tests adds noise, not signal.

## Fixture builders

Shared entity builders live in `packages/dev-tooling/fixtures/` (`buildUser`,
`buildOrganization`, `buildRole`, `buildVerificationRequest`). Each builder
constructs its entity through the bounded context's own public value-object
and aggregate factories (`Email.create`, `User.register`, `Organization.create`,
`Role.create`, `VerificationRequest.request`) rather than calling `reconstitute`
or constructing raw object literals.

**Alternative rejected:** Hand-written object literals or `reconstitute(...)`
helpers in individual test files.

**Reason rejected:** Raw literals silently drift out of sync with domain
invariants when a required field or validation rule changes, whereas routing
through the domain factories guarantees every default fixture is valid and
fails fast if an override violates an invariant.

