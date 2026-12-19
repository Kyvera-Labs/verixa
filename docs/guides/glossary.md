# Glossary and Terminology Guide

Verixa is built as a teaching codebase as well as production infrastructure. New contributors often hit domain-driven design (DDD), Clean Architecture, or security terminology before reaching the guide that unpacks it. This glossary defines those recurring terms, explains **why** Verixa uses each concept, and links to its primary guide or Architecture Decision Record (ADR).

---

## Architecture & Domain-Driven Design

### Bounded Context

A self-contained subsystem with its own domain model, persistence schema, and ubiquitous language (for example, `identity`, `credentials`, `sessions`, `authorization`, `verification`, `audit`, `governance`, and `notifications`).

- **Why Verixa uses it:** Isolating contexts prevents a change in one area (such as session revocation) from leaking internal assumptions into another (such as identity profiles), keeping the modular monolith extractable into services later without a rewrite.
- **Substantive usage:** [System Architecture](../../planning/ARCHITECTURE.md#5-core-bounded-contexts-phase--context-map), [Domain Modeling](domain-modeling.md).

### Aggregate (and Aggregate Root)

A cluster of domain entities and value objects treated as a single consistency boundary, modified only through a designated root entity that enforces invariants.

- **Why Verixa uses it:** Enforcing invariants inside the aggregate root makes illegal state transitions impossible regardless of which use case or HTTP route invokes the operation.
- **Substantive usage:** [Domain Modeling](domain-modeling.md), [Use Cases](use-cases.md).

### Value Object

An immutable domain type defined by its attributes rather than an identity (such as an `EmailAddress` or `PolicyExpression`), validated on construction.

- **Why Verixa uses it:** Parsing and validating at the boundary turns invalid inputs into compile-time guarantees inside the domain layer, eliminating repeated defensive checks across use cases.
- **Substantive usage:** [Domain Modeling](domain-modeling.md).

### Port and Adapter (Hexagonal Architecture)

A **port** is a TypeScript interface defined in a context's `application/ports/` directory describing what the application layer needs (a repository, clock, rate limiter, or notification sender). An **adapter** is a concrete implementation in `infrastructure/` (such as a Prisma repository or Redis client).

- **Why Verixa uses it:** Keeping dependencies pointing inward lets domain and application logic run in unit tests without Postgres, Redis, or external HTTP gateways.
- **Substantive usage:** [System Architecture](../../planning/ARCHITECTURE.md#4-monorepo-layout), [Composition Root](composition-root.md).

### Composition Root

The single startup module (`apps/api/src/composition-root.ts`) where concrete infrastructure adapters are instantiated and wired into application use cases.

- **Why Verixa uses it:** Centralizing object-graph construction prevents `Prisma*` or `Redis*` imports from spreading into domain or route files and makes missing dependencies a compile-time error.
- **Substantive usage:** [Composition Root](composition-root.md).

### Shared Kernel

The minimal `@verixa/shared-kernel` package containing cross-context primitives (`Result`, `DomainError`, `RateLimiter`, clock abstractions, and domain event interfaces).

- **Why Verixa uses it:** Sharing only tiny, stable primitives avoids turning a shared package into a coupled dumping ground for context-specific models.
- **Substantive usage:** [Error Handling](error-handling.md), [Domain Events](domain-events.md).

### Result Type

A discriminated union (`Result<T, E>`) returned by domain and application operations for expected failure modes (`ValidationError`, `NotFoundError`, `ConflictError`) instead of throwing exceptions.

- **Why Verixa uses it:** Explicit return types force callers (including HTTP route handlers) to handle failure paths consciously rather than letting business errors turn into unhandled 500s.
- **Substantive usage:** [Error Handling](error-handling.md).

### Domain Event

An immutable record of something that already happened in a bounded context (for example, `UserRegistered`), published so other contexts (such as `audit` or `notifications`) can react without tight coupling.

- **Why Verixa uses it:** Decoupling side effects from the triggering transaction keeps use cases focused on one responsibility.
- **Substantive usage:** [Domain Events](domain-events.md).

### Architecture Decision Record (ADR)

A short, numbered document in `docs/adr/` capturing a significant architectural choice, the context around it, alternatives considered, and consequences accepted.

- **Why Verixa uses it:** Future contributors need to know _why_ a path was chosen before proposing a reversal.
- **Substantive usage:** [ADR Process](../adr/0000-adr-process.md), [Monorepo & Stack](../adr/0001-monorepo-and-stack.md).

---

## Security & Infrastructure

### Row-Level Security (RLS)

A PostgreSQL feature that enforces per-row access policies in the database engine itself, scoped by `organization_id` in Verixa's multi-tenant tables.

- **Why Verixa uses it:** Database-enforced tenant isolation acts as defense-in-depth if an application query accidentally omits a tenant filter.
- **Substantive usage:** [Multi-Tenancy ADR](../adr/0002-multi-tenancy-model.md), [Multi-Tenancy Security](../security/multi-tenancy.md).

### RBAC and ABAC

**Role-Based Access Control (RBAC)** grants permissions through named roles assigned to principals; **Attribute-Based Access Control (ABAC)** evaluates policies over attributes of the actor, resource, and environment.

- **Why Verixa uses it:** Combining RBAC for coarse-grained membership roles with ABAC for fine-grained organizational rules keeps common checks fast while supporting expressive governance policies.
- **Substantive usage:** [Authorization Model](../security/authorization-model.md), [RBAC Design](../security/rbac-design.md).

### Token Bucket

A rate-limiting algorithm where a bucket holds up to a fixed capacity of tokens, refills at a steady rate, and consumes one token per request (atomically evaluated via Lua in Redis).

- **Why Verixa uses it:** Unlike fixed-window counters, token buckets smooth boundary bursts while still allowing short legitimate bursts up to capacity.
- **Substantive usage:** [Rate Limiting Guide](rate-limiting.md).

### STRIDE Threat Model

A structured threat-modeling framework categorizing threats into **S**poofing, **T**ampering, **R**epudiation, **I**nformation disclosure, **D**enial of service, and **E**levation of privilege.

- **Why Verixa uses it:** Every security-sensitive context documents its threats and mitigations up front rather than bolting controls on after an incident.
- **Substantive usage:** [Threat Register](../security/threat-register.md), [Threat Model Template](../security/threat-model-template.md).

### Timing-Safe Comparison

Constant-time equality checking (`crypto.timingSafeEqual`) used when comparing secrets, API keys, or HMAC signatures so response timing does not leak prefix matches.

- **Why Verixa uses it:** Standard string comparison (`===`) short-circuits on the first mismatched byte, enabling timing side-channel attacks against secret tokens.
- **Substantive usage:** [Authentication Flows](../security/authentication-flows.md), [API Key Authentication](../security/api-key-authentication.md).

### Hash Chain / Tamper-Evident Audit Log

An append-only audit log where each entry includes a cryptographic hash of the previous entry (`prevHash`) and its own payload, optionally anchored externally on Stellar.

- **Why Verixa uses it:** Any silent deletion or retroactive edit breaks the chain, making tampering detectable.
- **Substantive usage:** [Audit Log Integrity](../security/audit-log-integrity.md), [Stellar Anchoring ADR](../adr/0003-stellar-audit-anchoring.md).

### Dead-Letter Store / Queue (DLQ)

Durable storage for notification messages that exhausted their retry budget after repeated delivery failures.

- **Why Verixa uses it:** Capturing failed deliveries preserves operational visibility and enables safe manual or automated replay without blocking the originating request.
- **Substantive usage:** [Notifications Setup](notifications-setup.md).

---

## Testing & Workflow

### Testcontainers

A library that spins up disposable PostgreSQL or Redis Docker containers for integration tests rather than mocking database behavior.

- **Why Verixa uses it:** Migrations, RLS policies, and Redis Lua scripts cannot be meaningfully verified against in-memory fakes alone.
- **Substantive usage:** [Testing Guide](testing.md), [Database Guide](database.md).

### Conventional Commits

A structured commit message specification (`feat:`, `fix:`, `docs:`, `chore:`, etc.) enforced locally and in CI.

- **Why Verixa uses it:** Machine-readable commits power automated changelog generation and semantic versioning.
- **Substantive usage:** [Conventional Commits](conventional-commits.md), [Release Process](release-process.md).
