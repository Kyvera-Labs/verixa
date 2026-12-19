# User data export

`ExportUserData` is the single use case for GDPR Article 15 (right of access)
and Article 20 (data portability) exports. It returns a versioned,
JSON-serializable document containing the subject's personal data, filtered by
the [classification registry](./data-classification.md).

The orchestration lives in
[`export-user-data.ts`](../../packages/compliance/application/use-cases/export-user-data.ts).
The field-selection rules live in the domain at
[`user-data-export.ts`](../../packages/compliance/domain/user-data-export.ts).
Keeping the rules in the domain means the use case only validates input,
resolves the subject, and delegates the export decision.

## Flow

`ExportUserData.execute` performs these steps:

1. Rejects an empty subject id before doing any lookup.
2. Calls the injected `ExportSubjectSource` port and propagates a
   `DataSubjectNotFoundError` as a `Result` error.
3. Verifies that the resolver returned a manifest for the requested subject.
4. Passes the manifest, classification lookup, and export timestamp to the
   domain builder.
5. Returns the export document or a `ValidationError`, never an exception for
   an expected request failure.

The concrete cross-context resolver is tracked in the separate
data-subject-resolution issue. The use case depends only on the read-only port,
so it can be tested with a fake resolver and can be wired to the real resolver
without changing its business rules.

## Document shape

Every export is stamped with both a stable schema identifier and a version:

```json
{
  "schema": "verixa.user-data-export",
  "schemaVersion": "1.0",
  "exportedAt": "2026-12-18T12:00:00.000Z",
  "subjectId": "user-1",
  "contexts": [
    {
      "context": "identity",
      "models": [
        {
          "model": "User",
          "records": [
            {
              "id": "user-1",
              "email": "ada@example.com",
              "status": "active"
            }
          ]
        }
      ]
    }
  ]
}
```

`serializeUserDataExport` produces the pretty-printed JSON form used for a
download. The in-memory document has the same shape before serialization.

The schema string lets a consumer recognize a Verixa export without depending
on a file extension, and `schemaVersion` lets future changes keep old exports
interpretable. Consumers should reject a schema version they do not understand
rather than guessing at missing or changed fields.

**Rejected alternative:** an unversioned object or CSV. An object has no way to
signal a breaking shape change, and CSV loses nesting, nullability, and type
information that Article 20 portability needs. NDJSON streaming is appropriate
for a large asynchronous job, but this use case returns one bounded document;
the asynchronous delivery issue can wrap or stream this versioned shape without
changing the domain contract.

## Inclusion and exclusion rules

By default, an export contains every field the registry marks `personalData`
and nothing else. That includes direct identifiers, profile fields, account
status, membership data, session metadata, verification decisions, and owned
audit activity. It excludes restricted system values such as password hashes,
token hashes, MFA secrets, password history, and audit metadata.

A caller can opt a non-personal field into a specific export through
`includeNonPersonalFields`, naming the exact model and field. For example, a
future internal risk score or a legally justified restricted value can be
included without changing the default for every subject. The use case rejects
an unclassified field reference instead of silently exporting it.

**Rejected alternative:** placing a hard-coded allowlist or denylist in the
export use case. That would drift from the classification registry and require
every later compliance workflow to duplicate the same exceptions. An explicit
per-call scope keeps the default conservative while leaving the policy decision
visible to the caller and its authorization layer.

### Shared records

A resolver manifest can contain rows that also belong to other users. The
export never copies those rows wholesale. Field ownership is applied before
records are grouped:

- A model with a subject foreign key is included only when that key matches
  the requested subject.
- A `self-reference` field is included only when its value equals the subject
  id. This prevents an organization's `ownerId`, a reviewer id, or a role
  assignment's `assignedBy` from exposing another user.
- An invitation is matched by inviter id or by the invitee's email. Its `email`
  field is included only when it matches the subject's own profile email, so
  the inviter cannot read the invitee's address from their export.
- An audit entry is matched when either `actorId` or `subjectId` is the
  subject. Each id is then filtered independently: an event the subject
  performed on another record includes `actorId` but not the other user's
  `subjectId`.
- Records with no exportable values after filtering are omitted, so an empty
  context does not appear in the document.

This is defense in depth around the resolver's read-only manifest. A resolver
bug cannot turn a shared organization, membership, invitation, or audit row
into another user's data.

## Errors and determinism

Expected failures use `Result`:

- An empty subject id returns `ValidationError`.
- A resolver not-found result is returned unchanged.
- A manifest stamped for a different subject returns `ValidationError`.
- An unclassified explicit field reference returns `ValidationError`.

An incomplete classification registry is a deployment configuration error, not
a request error. It throws `ClassificationRegistryError` when the package loads
at startup, as described in [data classification](./data-classification.md).

The export timestamp is supplied through `ExportUserDataCommand.now` for
deterministic callers and tests. When omitted in production, the use case uses
the current time once and writes it to the document; no field-level code reads
the clock independently.
