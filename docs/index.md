# Verixa documentation

Verixa is open-source infrastructure for **authentication, authorization,
identity, verification, audit logging, security, and governance**, written in
TypeScript. It exists because every team rebuilds the same identity plumbing —
registration, login lockout, roles, policy decisions, an audit trail someone
can actually verify — and usually rebuilds it under deadline pressure, where
the security details are the first thing cut. Verixa builds that plumbing
once, in the open, with the reasoning written down next to the code.

It is built to be read as well as run: every subsystem is a separately tested
package, design decisions are recorded as
[architecture decision records](./adr/0000-adr-process.md), and the security
design starts from a [threat register](./security/threat-register.md) rather
than from a feature list.

> **Status: early, and honest about it.** The HTTP API registers users and
> logs them in against Postgres, with password hashing, account lockout,
> role-based authorization and a hash-chained audit log that can be anchored
> to the Stellar testnet. Login does not issue a session token yet. If you
> need a drop-in, production-hardened identity provider today, use an
> established one; if you want to learn how one is built properly, or build
> on a codebase you can read end to end, start here.

## Quickstart

Five minutes from clone to a real register/login flow — the same commands
CI runs from a fresh checkout on every pull request:

```bash
git clone https://github.com/Kyvera-Labs/verixa.git
cd verixa
pnpm install
docker compose up -d postgres
pnpm db:wait
pnpm db:migrate:deploy
pnpm dev
```

Two environment variables are exported along the way (`DATABASE_URL` for the
Prisma CLI and a `SESSION_ACCESS_TOKEN_SECRET` of at least 32 characters,
which has no default on purpose). The full walkthrough, including the
register and login requests and what each response means, is in the
[quickstart guide](./guides/quickstart.md). The OpenAPI document is served
at `http://localhost:3000/docs/openapi.json` once the API is up.

## Architecture in one paragraph

Verixa is a pnpm-workspaces monorepo following Clean Architecture and
Domain-Driven Design. `apps/api` is the only deployable — a Fastify app and
the composition root that wires concrete adapters into use cases.
`packages/*` hold one bounded context each (identity, credentials, MFA,
sessions, authorization, audit, verification, notifications, rate limiting);
inside each, the domain has no framework or database imports, the
application layer defines use cases and ports, and infrastructure implements
them. Lint rules enforce the layering, so the architecture is a checked
property of the build, not a convention that decays. The long version, with
the alternatives that were rejected, is in
[domain modeling](./guides/domain-modeling.md) and the ADRs.

One piece worth singling out: audit entries are hash-chained, and the chain's
head hash can be committed to a Stellar transaction, so anyone can check the
log against a public ledger the operator does not control. Only the hash
leaves the database, never audit content. See the
[stellar anchoring guide](./guides/stellar-anchoring.md).

## Where to start

- **Run it:** the [quickstart guide](./guides/quickstart.md), then the
  [SDK quickstart](./guides/sdk-quickstart.md) for the TypeScript client.
- **Contributing code:** [testing the platform](./guides/tutorials/testing-the-platform.md)
  walks through every kind of test the repository uses, and the tutorials
  build each bounded context step by step, starting with the
  [identity context](./guides/tutorials/build-the-identity-context.md).
- **Why it is built this way:** the [architecture decision records](./adr/0000-adr-process.md)
  and [domain modeling](./guides/domain-modeling.md).
- **Security design:** [authentication flows](./security/authentication-flows.md)
  and the [threat register](./security/threat-register.md).
- **Project direction:** the
  [roadmap](https://github.com/Kyvera-Labs/verixa/blob/main/planning/ROADMAP.md)
  and [governance guide](./guides/governance.md).
- **Writing docs:** [how to add a page to this site](./guides/writing-docs.md).

## Contributing and governance

Contributions go through GitHub issues; the workflow, commit conventions and
recognition process are in
[CONTRIBUTING.md](https://github.com/Kyvera-Labs/verixa/blob/main/CONTRIBUTING.md).
Recognition names documentation, review, design and triage alongside code —
see the contributors table in the README. To report a vulnerability, see
[SECURITY.md](https://github.com/Kyvera-Labs/verixa/blob/main/SECURITY.md);
please do not open a public issue for one.
