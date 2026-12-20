# Retention Policies

Retention policies define how long records with a given data classification should be kept, what event marks the start of the retention countdown, and what action to take once the retention period expires.

## Why This Matters

Retention is a two-sided compliance obligation:

1. **Minimum retention**: Legal and business requirements mandate keeping data for a minimum duration. For example, financial records may need to be kept for 7 years for tax and audit purposes, or employment records for employment-law compliance.

2. **Maximum retention**: Privacy laws like GDPR and CCPA restrict how long personal data can be held. The right to erasure (GDPR Article 17) and similar provisions limit retention to what is necessary for the stated purpose — no longer.

Both bounds live in the same policy object so retention decisions are explicit, versioned, and machine-enforced rather than scattered as magic numbers in cleanup scripts or handled ad hoc by support staff.

## Domain Model

### `RetentionPolicy`

An immutable, validated retention policy for one data classification.

**Fields:**

- `classification`: The data classification this policy applies to (`public`, `internal`, `sensitive`, `restricted`).
- `periodDays`: Retention duration in days. Must be a positive integer; zero or negative retention is not meaningful in production.
- `triggerEvent`: The event marking the start of the retention countdown.
- `postExpiryAction`: The action to take once the retention period expires.
- `contextOverride` (optional): If set, this policy applies only to records in this bounded context (e.g., `audit`, `identity`). If undefined, this is a global default for the classification across all contexts.

**Trigger Events:**

- `creation`: Time since the record was created.
- `account-closure`: Record created by explicit user account deletion or organizational policy (e.g., employee leaving).
- `last-activity`: Time since the data subject last accessed/modified a resource in that context.
- `explicit-request`: Retention countdown begins when a user or admin explicitly requests it (e.g., GDPR erasure request with deferred eligibility).

**Post-Expiry Actions:**

- `anonymize`: Irreversibly strip identifying data, preserving referential rows. Useful for audit trails and order histories where the person's identity must be unrecoverable but transaction facts are kept for compliance or business reasons.
- `hard-delete`: Physically remove the record entirely. Use only for data with no referential dependencies or audit-trail requirement.
- `flag-for-review`: Mark the record for manual inspection before action. Use when retention/erasure rules conflict or business context is ambiguous, allowing a human to decide the right action.

### `RetentionPolicySet`

A complete, validated set of retention policies organized by classification, with optional context-level overrides.

**Validation:**

The policy set enforces several constraints at startup:

1. No duplicate policies (same classification + context override).
2. For every context override, a global default exists for that classification.
3. All policies respect domain model constraints (positive period, valid actions).

If validation fails, the application fails fast at startup with a clear error message naming the conflict.

**Resolution:**

Given a classification and optional context, the policy set resolves the effective policy with the following precedence:

1. Context-scoped override (e.g., `audit` context override for `sensitive` classification)
2. Global default (no context)
3. Undefined (no policy found)

This allows, for example, a global `sensitive` policy to default to 90 days (creation), while the `audit` context overrides it to 7 years (also creation), because audit logs have a regulatory retention requirement that personal-data classification alone does not impose.

## Configuration

Retention policies are typically loaded at application startup from a configuration file (JSON or YAML) validated against the Zod schema in `packages/config/schema.ts`.

**Configuration format:**

```json
[
  {
    "classification": "public",
    "periodDays": 30,
    "triggerEvent": "creation",
    "postExpiryAction": "hard-delete"
  },
  {
    "classification": "sensitive",
    "periodDays": 90,
    "triggerEvent": "creation",
    "postExpiryAction": "anonymize",
    "contextOverrides": {
      "audit": {
        "periodDays": 2555,
        "triggerEvent": "creation",
        "postExpiryAction": "hard-delete"
      }
    }
  },
  {
    "classification": "restricted",
    "periodDays": 365,
    "triggerEvent": "account-closure",
    "postExpiryAction": "flag-for-review"
  }
]
```

**Key points:**

- Each policy is an object with classification, period, trigger, and action.
- `contextOverrides` is optional and maps context names to override policies.
- Every policy is validated at startup; invalid configuration fails immediately with a descriptive error.
- Policies are versioned alongside application code, allowing retention requirements to be reviewed and updated through normal version-control workflows.

## Usage Pattern

### Resolving a Policy

```typescript
import { RetentionPolicySet } from "@verixa/compliance/domain";

// Assuming policies is a validated RetentionPolicySet
const policy = policies.resolve("sensitive", "audit");

if (policy) {
  console.log(`Keep for ${policy.periodDays} days after ${policy.triggerEvent}`);
  console.log(`Then ${policy.postExpiryAction}`);
} else {
  console.log("No retention policy defined for this classification/context");
}
```

### Creating Policies Programmatically

```typescript
import { RetentionPolicy } from "@verixa/compliance/domain";
import { Result } from "@verixa/shared-kernel";

const result = RetentionPolicy.create("sensitive", 90, "creation", "anonymize");

if (Result.isOk(result)) {
  const policy = result.value;
  // Use policy...
} else {
  console.error("Validation failed:", result.error);
}
```

### Building a Policy Set

```typescript
import { RetentionPolicySet, RetentionPolicy } from "@verixa/compliance/domain";
import { Result } from "@verixa/shared-kernel";

const policies = [
  RetentionPolicy.create("public", 30, "creation", "hard-delete"),
  RetentionPolicy.create("sensitive", 90, "creation", "anonymize"),
  RetentionPolicy.create("sensitive", 2555, "creation", "hard-delete", "audit"),
];

const allOk = policies.every((p) => Result.isOk(p));
if (!allOk) {
  throw new Error("One or more policies failed validation");
}

const policyValues = policies.map((p) => (Result.isOk(p) ? p.value : null));
const setResult = RetentionPolicySet.create(policyValues as RetentionPolicy[]);

if (Result.isOk(setResult)) {
  const policySet = setResult.value;
  // Use policySet...
} else {
  throw new Error("Policy set validation failed:", setResult.error);
}
```

## Related Issues

- **Issue 461**: Data classification taxonomy & field-level tagging — defines the classification registry this policy model references.
- **Issue 465**: Erasure eligibility & legal-hold checks — uses retention policies to determine whether erasure can proceed.
- **Issue 470**: Retention enforcement scheduled job — applies retention policies in a scheduled job, respecting legal holds.

## Design Rationale

### Why Brandy Types for `RetentionPeriodDays`?

The `RetentionPeriodDays` branded type (a number with a unique symbol) makes retention-period handling more explicit and catches accidental unit mismatches at the type level. For example, a function expecting milliseconds cannot accidentally receive a days value, and vice versa.

### Why Immutable Policy Objects?

Retention policies define compliance obligations and must not be mutated after validation. Immutability rules out accidental changes and makes policies safe to cache and share across threads.

### Why the Three-Tier Resolution (Global Default → Context Override → Undefined)?

Most classifications have a sensible global default, but some contexts (especially audit) have different regulatory requirements. The three-tier model keeps policies DRY — a context override need not repeat the classification/trigger/action if only the period differs — while remaining explicit enough to audit and understand.

### Why Not Automatic Expiry?

This domain model defines _what_ the policy is; enforcement is a separate concern (Issue 470). The separation keeps policy definition simple and testable, and allows enforcement to be scheduled, logged, transactional, and idempotent — all properties a background job needs.

### Why Three Post-Expiry Actions?

- **Anonymize** preserves referential data and audit history while making the person unrecoverable, crucial for financial/audit logs.
- **Hard-delete** is irreversible and appropriate for records with no dependencies or audit requirement.
- **Flag-for-review** defers the decision to a human, essential when retention and erasure rules conflict or business context is ambiguous (e.g., a data subject requests erasure before a mandatory retention period ends).

Retention policies are machine-enforced only where the rule is clear (actions 1 and 2). Edge cases (action 3) escalate to humans rather than failing silently or guessing.

## Testing Strategy

Retention policy tests cover:

1. **Validation**: Zero/negative period, empty context override, all trigger events and actions.
2. **Equality**: All property combinations that affect equality.
3. **Resolution**: Global defaults, context overrides, precedence, fallback.
4. **Conflict detection**: Duplicates, missing global defaults for context overrides.
5. **Mutation testing edges**: Policy resolution must enforce precedence; duplicate detection must catch both directions of a conflict.

Tests intentionally fail without the implementation so that every line of meaningful logic is exercised.

Retention policy enforcement is the scheduled half of Issue 469's policy model:
policies define how long a data classification may be kept and what should
happen once that period ends, and `RetentionEnforcementJob` makes those
declarations act on records. The job lives in
`packages/compliance/infrastructure/jobs/retention-enforcement-job.ts`.

## Enforcement

Each bounded context exposes its own records through a `RetentionTarget` port
(`packages/compliance/application/ports/retention-enforcement.ts`). A target
names one context, model, and data classification, reports records past a
policy's trigger plus retention period, and applies post-expiry actions only to
its own data. Compliance never reads another context's tables.

For each target, a run:

1. Resolves the effective policy for the target's classification and context
   through `RetentionPolicyCatalog.resolve`. A `RetentionPolicySet` from Issue
   469 satisfies this port structurally, including context-level overrides. A
   target with no resolved policy is left alone.
2. Refuses a policy with an invalid period, trigger, or action, or an action
   outside the target's `supportedActions`, logging a refused entry for the
   target (`recordId: "*"`) instead of touching records.
3. Computes the cutoff, `now - periodDays`, and asks the target for records
   whose policy trigger occurred at or before that cutoff. `findExpired`
   excludes records whose requested action already completed. Pages are
   ordered by `recordId` and use a record-id cursor, so a large or held backlog
   cannot starve records later in the scan.
4. Skips a record when the append-only action log already records the action
   as `applied` or `already-applied`.
5. Asks the legal-hold gate about the record before every action. A held record
   is left untouched and logged as `requeued` with its hold id and reason when
   supplied.
6. Applies the policy's action through the target and logs the outcome.

The three actions carry different obligations:

- `anonymize` irreversibly removes identifying data while keeping the
  referential row. This is the right action when order history or an audit
  relationship must survive after the person is no longer identifiable.
- `hard-delete` removes the record entirely and is only safe where no
  referential or audit obligation requires a tombstone.
- `flag-for-review` marks the record for a human. It intentionally does not
  destroy data when retention and erasure rules conflict or the business
  context is ambiguous.

### Legal holds re-queue instead of mutating

The job consults `RetentionLegalHoldGate` and never calls `apply` for a held
record. The `requeued` log entry records why enforcement was suspended, while
leaving the action uncompleted; the unchanged record is still offered by the
target on later runs. Once the hold is released, the next run applies the
policy action and marks it complete.

If the gate throws, the job records a failure and leaves the record pending.
That is a deliberate fail-closed rule: an unavailable hold store must never be
mistaken for "no hold" on a destructive action. The next run retries it.

### Idempotency

Running the job twice, or rerunning it after a crash, must not double-apply an
action. There are three layers:

- A target's `findExpired` contract omits records whose requested action has
  already completed. A record anonymized just before a crash that lost the log
  entry is therefore no longer offered.
- A target's `apply` is idempotent. If a non-conforming or racing target does
  offer a completed record again, `apply` returns `already-applied` and changes
  nothing.
- The action log skips records already recorded as `applied` or
  `already-applied` without consulting the hold gate or target. Entries with
  outcomes `requeued`, `refused`, or `failed` do not count as completed, so that
  work is retried on the next run.

### Scheduling: the cron entry point

There is no job-scheduling service in Phase 18, so the job holds no timer of
its own. `RetentionEnforcementJob.run(now)` is the cron entry point. Wire the
job once in the application's composition root with the configured policies,
context targets, legal-hold gate, and action-log adapter, then have cron invoke
the command that calls `run()`:

```ts
const job = new RetentionEnforcementJob(policySet, retentionTargets, legalHoldGate, actionLog);

// Called by the cron runner. A rejected promise exits non-zero so cron
// surfaces failures instead of silently skipping a run.
const summary = await job.run(new Date());
```

```cron
*/15 * * * * cd /srv/verixa && ./ops/run-retention-enforcement.sh
```

The exact command is deployment-specific; the invariant is that a process
calls `run(now)` and exits non-zero when it rejects. `batchSize` (default 100)
and `maxBatchesPerTarget` (default 100) bound the work of one invocation, and
the next cron tick continues from the updated state. A single run does not need
to finish a backlog.

### Rejected alternatives

- **An in-process `setInterval` or a cron library inside this package.** It
  would duplicate timers per API replica, keep the process alive, and require a
  distributed lock to avoid duplicate scans. Keeping the job timer-free and
  invoking it from one external cron entry point adds no dependency and makes
  each invocation independently recoverable. If the project introduces shared
  scheduler infrastructure later, it only needs to call `run()`.
- **Compliance reading context repositories directly.** That is simpler for
  the job, but it breaks the bounded-context boundary already enforced for
  data-subject resolution. Context-owned targets keep schema changes inside the
  context that owns the data.
- **Implementing the policy model and legal-hold rules here.** Issue 469 owns
  policy validation and Issue 465 owns erasure eligibility/legal-hold checks.
  The job depends on narrow ports: a `RetentionPolicySet` structurally matches
  `RetentionPolicyCatalog`, and the legal-hold implementation supplies
  `RetentionLegalHoldGate`. Rechecking basic policy sanity and action support
  in the job is defense in depth, not a second policy model.
- **Failing open when the legal-hold gate is unavailable.** Applying the
  retention action on a gate error would make an outage look like permission to
  delete held data. Failing closed leaves the record pending and visible as a
  failure.
- **A separate retry queue for held records.** A queue would duplicate pending
  state alongside the target and could drift when a hold is released. Leaving
  the record uncompleted means the target remains the source of truth, while
  the `requeued` log entry and cursor pagination keep held records observable
  without letting them starve the scan.
- **Treating `flag-for-review` as a no-op after logging.** Marking the record
  through the target is what prevents the next run from flagging it again and
  what makes the review queue reflect reality.

## Verification

Unit tests in
[`packages/compliance/infrastructure/jobs/retention-enforcement-job.spec.ts`](../../packages/compliance/infrastructure/jobs/retention-enforcement-job.spec.ts)
cover policy resolution, all three actions, refusal paths, cursor pagination,
held-record requeue and release, legal-hold failure, apply failures, and
idempotent reruns. The multi-context integration test in
[`tests/integration/retention-enforcement-job.spec.ts`](../../tests/integration/retention-enforcement-job.spec.ts)
runs the job end to end against in-memory context targets and hold gate,
including each post-expiry action, legal-hold skip/re-queue/release, and a
repeat run with no repeated side effects.
