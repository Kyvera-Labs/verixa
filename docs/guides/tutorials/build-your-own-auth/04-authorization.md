# Module 4: Authorization — RBAC and ABAC from Scratch

Authentication proves _who_ is calling. Authorization decides _what they are allowed to do_. In Verixa, those two questions are kept strictly separate: credentials and sessions establish an `Actor`, and `packages/authorization` evaluates whether that actor may perform an action on a resource.

This module contrasts **Role-Based Access Control (RBAC)** (Phase 07) and **Attribute-Based Access Control (ABAC)** (Phase 08), and explains why Verixa layers both rather than forcing every rule into one model.

## Why not choose just one?

If you only use RBAC, every contextual rule turns into a new role. "Can edit documents" becomes `editor_own_department`, `editor_during_business_hours`, `editor_non_archived` — a combinatorial **role explosion** that is impossible to audit.

If you only use ABAC, simple capability checks ("only `admin`s can create roles") become verbose policy expressions scattered across every endpoint, making it hard to answer the most common compliance question: _"Who has admin access?"_

Verixa's judgement call is to **layer them**:

1. **RBAC** answers coarse-grained capability questions: _"Does this user hold a role that grants `policy:simulate` or `audit:read`?"_
2. **ABAC** answers contextual, resource-aware questions: _"Given this user, this specific resource, and the current request context, is this action allowed?"_

We rejected pure RBAC because ownership and time-window rules cannot be expressed cleanly as static role memberships, and rejected pure ABAC because static role-to-permission matrices are faster to reason about, cache, and audit.

## Scenario 1: Where RBAC handles it cleanly (Phase 07)

Suppose your API exposes administrative endpoints to create roles (`POST /admin/roles`) or read compliance audit logs (`GET /audit/events`).

Here, the decision depends only on **who the caller is** and **what capability they hold**:

- No resource ownership check is needed — an auditor can read the audit stream regardless of which user generated an event.
- No time-of-day or IP-range condition is required for the base capability.

In Phase 07, Verixa models this with three primitives:

- **Roles**: [`packages/authorization/domain/entities/role.ts`](../../../../packages/authorization/domain/entities/role.ts)
- **Role assignments**: [`packages/authorization/domain/entities/user-role-assignment.ts`](../../../../packages/authorization/domain/entities/user-role-assignment.ts)
- **Permission checker & RBAC use cases**: [`packages/authorization/application/services/permission-checker.ts`](../../../../packages/authorization/application/services/permission-checker.ts) and [`packages/authorization/application/use-cases/authorize-action.ts`](../../../../packages/authorization/application/use-cases/authorize-action.ts)

When `AuthorizeAction` runs, it checks whether the actor's assigned roles grant the requested permission (`resource:action`). The check is deterministic, easy to inspect in [`packages/authorization/application/use-cases/authorize-action.spec.ts`](../../../../packages/authorization/application/use-cases/authorize-action.spec.ts), and maps directly to an organization's org chart.

## Scenario 2: Where RBAC breaks down and ABAC is required (Phase 08)

Now consider two real requirements that RBAC cannot express without role explosion:

1. **Ownership ("own resource")**: _"A user may update or revoke a session only if `resource.ownerId === subject.id`."_
   You cannot create a `session_owner_user_123` role for every user in the system.
2. **Contextual / time-of-day policies**: _"Operators may export sensitive records only during business hours (`environment.hour >= 9 && environment.hour < 17`) and from a verified corporate network."_
   Role membership does not change at 17:00, so static RBAC cannot enforce this.

In Phase 08, Verixa solves this with an **ABAC Policy Engine** that evaluates structured rules against an [`AttributeContext`](../../../../packages/authorization/domain/attribute-context.ts) containing `subject`, `resource`, `action`, and `environment` attributes:

- **Policy entity & rule model**: [`packages/authorization/domain/entities/policy.ts`](../../../../packages/authorization/domain/entities/policy.ts) ([`policy.spec.ts`](../../../../packages/authorization/domain/entities/policy.spec.ts)) and [`packages/authorization/domain/entities/rule.ts`](../../../../packages/authorization/domain/entities/rule.ts)
- **DSL operators** (`eq`, `neq`, `in`, `gt`, `lt`, `matches`, etc.): [`packages/authorization/domain/dsl/operators.ts`](../../../../packages/authorization/domain/dsl/operators.ts) ([`operators.spec.ts`](../../../../packages/authorization/domain/dsl/operators.spec.ts))
- **Attribute resolution pipeline**: [`packages/authorization/application/services/attribute-resolution-pipeline.ts`](../../../../packages/authorization/application/services/attribute-resolution-pipeline.ts) ([`attribute-resolution-pipeline.spec.ts`](../../../../packages/authorization/application/services/attribute-resolution-pipeline.spec.ts))
- **Policy evaluation bridge & authorization service**: [`packages/authorization/application/services/policy-evaluation-bridge.ts`](../../../../packages/authorization/application/services/policy-evaluation-bridge.ts) ([`policy-evaluation-bridge.spec.ts`](../../../../packages/authorization/application/services/policy-evaluation-bridge.spec.ts)) and [`packages/authorization/application/services/authorization-service.ts`](../../../../packages/authorization/application/services/authorization-service.ts) ([`authorization-service.spec.ts`](../../../../packages/authorization/application/services/authorization-service.spec.ts))
- **Policy simulation & linting** (testing policies before enforcement): [`packages/authorization/application/use-cases/simulate-policy.ts`](../../../../packages/authorization/application/use-cases/simulate-policy.ts) ([`simulate-policy.spec.ts`](../../../../packages/authorization/application/use-cases/simulate-policy.spec.ts)) and [`packages/authorization/application/services/policy-linter.ts`](../../../../packages/authorization/application/services/policy-linter.ts) ([`policy-linter.spec.ts`](../../../../packages/authorization/application/services/policy-linter.spec.ts))

## How the two layers compose

In Verixa's [`AuthorizationService`](../../../../packages/authorization/application/services/authorization-service.ts):

1. **Deny-overrides / explicit policy rules**: If an ABAC policy explicitly denies the action (for example, outside allowed hours or on a locked resource), access is denied even if the user's role would otherwise permit it.
2. **RBAC baseline + ABAC conditions**: A role grants the baseline capability, while ABAC policies narrow _which_ resources and _under what conditions_ that capability applies.
3. **Fail closed**: If attribute resolution fails or no rule allows the request, [`AuthorizationDecision`](../../../../packages/authorization/domain/authorization-decision.ts) returns `deny` rather than accidentally permitting access.

## Next

With authentication (Modules 1–3) and authorization (Module 4) in place, every endpoint still needs protection against automated abuse. Continue to [Module 5: Rate Limiting from Scratch](./05-rate-limiting.md).
