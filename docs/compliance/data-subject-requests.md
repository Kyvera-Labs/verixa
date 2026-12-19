# Data-subject requests

`ComplianceExportService` (`packages/governance/application/use-cases/export-subject-data.ts`)
answers "show/export everything about this person" (GDPR Art. 15/20) and
erasure requests (Art. 17), driven under a `data-subject-request` compliance
case.

## How it aggregates

Governance never queries another context's tables. Each context implements
the `SubjectDataSource` port (`application/ports/subject-data-source.ts`):
`collect` returns its records about the subject for the export, and the
optional `erase` hook performs that context's own deletion/anonymization.
The rejected alternative — one shared query joining internal tables — would
couple governance to every context's schema and bypass their deletion rules.

Exports are structured per context (`sections.identity`, `sections.sessions`,
…) and render to flat CSV (one row per record, union of keys) for handing to
the requester.

## Auditing and retention

Generating an export is itself recorded through `SubjectRequestAuditLog`:
who exported whose data is compliance evidence, not a side effect to hide.
Erasure outcomes are recorded the same way.

Contexts with append-only records (audit references) omit the `erase` hook
and are reported as `retained` — the export still lists their references, but
erasure never raw-deletes the audit trail. Erasure hooks must be idempotent,
since a request may be retried after a partial failure.
