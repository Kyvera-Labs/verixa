import type { ComplianceContext } from "./data-classification.js";

/**
 * One stored row returned by an `ExportSubjectSource`. `values` uses the Prisma
 * field names so the classification registry can decide which fields are
 * personal data and which must stay out of an export.
 */
export interface ExportSubjectRecord {
  readonly model: string;
  readonly values: Readonly<Record<string, unknown>>;
}

/** Records resolved for one subject within a single bounded context. */
export interface ExportSubjectContextRecords {
  readonly context: ComplianceContext;
  readonly records: readonly ExportSubjectRecord[];
}

/**
 * Read-only snapshot of everything a resolver found for one data subject.
 * Building a manifest must never mutate the source records.
 */
export interface ExportSubjectManifest {
  readonly subjectId: string;
  readonly contexts: readonly ExportSubjectContextRecords[];
}
