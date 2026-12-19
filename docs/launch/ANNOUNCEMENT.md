# Announcing Verixa

> Draft for the v1.0 launch. Every capability claim below is checked against
> the repository as it stands; anything not yet shipped is named as roadmap,
> not described as included. Update the status paragraph at publish time —
> an announcement that overclaims costs more trust than a late one.

Every team rebuilds the same identity plumbing. Registration, password
hashing, login lockout, roles and permissions, policy decisions, an audit
trail — and usually under deadline pressure, where the security details are
the first thing cut and the reasoning is never written down. Verixa is our
answer: open-source infrastructure for **authentication, authorization,
identity, verification, audit logging, security, and governance**, built
once, in the open, in TypeScript, with the decisions documented next to the
code.

## Why it exists

Two beliefs shaped the project. First, identity infrastructure should be
usable on its own — each subsystem as a library, or the whole platform as a
service — because forcing an all-or-nothing adoption is how good components
die inside frameworks nobody can leave. Second, a codebase like this should
teach: every subsystem is separately tested, design decisions are recorded
as architecture decision records with the alternatives that were rejected,
and the security design starts from a threat register rather than a feature
list. If you want to know how an identity platform is built properly, you
should be able to read one end to end.

## What is included

- **Identity and credentials:** registration and login against Postgres,
  password hashing, account lockout, and role-based authorization, behind a
  Fastify HTTP API with an OpenAPI contract served at `/docs/openapi.json`.
- **A verifiable audit log:** entries are hash-chained, and the chain's head
  hash can be anchored to a Stellar transaction, so anyone can check the log
  against a public ledger the operator does not control. Only the hash
  leaves the database, never audit content. Anchoring runs on testnet today.
- **Bounded contexts, enforced:** identity, credentials, MFA, sessions,
  authorization, audit, verification, notifications and rate limiting live
  in separate packages with Clean Architecture layering that lint rules
  check on every build — the architecture is a verified property, not a
  convention.
- **A TypeScript SDK** with pagination, filtering, and request/response
  types generated from the OpenAPI contract, with CI failing when the
  generated types drift from the API.
- **Documentation as a deliverable:** a docs site with guides, tutorials
  that build each context step by step, ADRs, and security design docs.

## What is not included yet

Honesty is part of the launch: login does not issue a session token yet (the
sessions package exists but is not wired into the API), Stellar anchoring is
testnet-only, and this is not yet a drop-in, production-hardened identity
provider. If you need one today, use an established provider. The roadmap
tracks the path from here, and it is public.

## Getting involved

Clone it, run the five-minute quickstart (the same commands CI runs from a
fresh checkout), and read the code. Contributions go through GitHub issues,
each scoped with acceptance criteria; recognition names documentation,
review, design and triage alongside code, because that work keeps a project
alive and is otherwise invisible. Start with the quickstart, then the
testing guide, then pick an issue that interests you.

Verixa is MIT-licensed. Build on it, learn from it, disagree with its ADRs in
public — that is what they are for.
