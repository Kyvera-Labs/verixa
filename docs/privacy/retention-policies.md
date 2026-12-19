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

This domain model defines *what* the policy is; enforcement is a separate concern (Issue 470). The separation keeps policy definition simple and testable, and allows enforcement to be scheduled, logged, transactional, and idempotent — all properties a background job needs.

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
