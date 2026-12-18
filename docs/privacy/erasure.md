# Erasure Accountability & Tombstone Records

## Why

Regulatory erasure (GDPR Article 17) creates an apparent paradox: an organization must be able to **prove that erasure happened** without retaining the personal data that was erased.

## Design

On erasure execution, `ErasureAuditEmitter` (`packages/audit/application/erasure-audit-emitter.ts`) appends an immutable `AuditEvent` (`compliance.erasure.executed`) containing only non-identifying metadata:

- `requestId`: the erasure request identifier (`resourceType: "erasure_request"`, `resourceId: requestId`)
- `timestamp`: when the erasure executed
- `eligibilityDecision`: `"eligible"`, `"ineligible"`, or `"partial"`
- `tombstoneCounts`: counts of records erased per bounded context (e.g. `{ identity: 1, credentials: 1, sessions: 3 }`)

`actorId` is omitted (`undefined`), and `complianceErasureExecutedSchema` uses `.strict()` so personal-data fields (`email`, `userId`, `displayName`, etc.) are rejected at event creation time. Because the event has no foreign key to `users`, it survives after the underlying user record is deleted and remains queryable by `requestId`.

## Alternatives Rejected

- **Storing a hashed `userId` on the tombstone:** Rejected because a deterministic hash of a known identifier remains linkable under GDPR (pseudonymous data is still personal data). Keying solely by `requestId` breaks linkability while preserving proof of execution.
- **Soft-delete flags on user rows:** Rejected because retaining the row preserves the personal data the erasure request is meant to remove.
