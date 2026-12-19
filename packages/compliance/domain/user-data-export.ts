import { Result, ValidationError } from "@verixa/shared-kernel";

import {
  COMPLIANCE_CONTEXTS,
  type ClassificationLookup,
  type ComplianceContext,
  type FieldClassification,
} from "./data-classification.js";
import type { ExportSubjectManifest, ExportSubjectRecord } from "./export-subject.js";

/** Stable identifier for the export document shape. */
export const USER_DATA_EXPORT_SCHEMA = "verixa.user-data-export" as const;

/** Bump when the export shape changes in a way consumers must handle. */
export const USER_DATA_EXPORT_SCHEMA_VERSION = "1.0" as const;

/** A non-personal field a caller explicitly wants included in the export. */
export interface ExportFieldReference {
  readonly model: string;
  readonly field: string;
}

/** Exported records for one Prisma model. */
export interface UserDataExportModel {
  readonly model: string;
  readonly records: readonly Readonly<Record<string, unknown>>[];
}

/** Exported models belonging to one bounded context. */
export interface UserDataExportContext {
  readonly context: ComplianceContext;
  readonly models: readonly UserDataExportModel[];
}

/** Versioned, JSON-serializable document returned by the export use case. */
export interface UserDataExport {
  readonly schema: typeof USER_DATA_EXPORT_SCHEMA;
  readonly schemaVersion: typeof USER_DATA_EXPORT_SCHEMA_VERSION;
  readonly exportedAt: string;
  readonly subjectId: string;
  readonly contexts: readonly UserDataExportContext[];
}

export interface BuildUserDataExportInput {
  readonly manifest: ExportSubjectManifest;
  readonly classifications: ClassificationLookup;
  readonly exportedAt: Date;
  readonly includeNonPersonalFields?: readonly ExportFieldReference[];
}

const RECORD_SUBJECT_FIELDS: Readonly<Record<string, string>> = {
  User: "id",
  Credential: "userId",
  EmailVerificationToken: "userId",
  PasswordResetToken: "userId",
  MfaMethod: "userId",
  Session: "userId",
  OrganizationMembership: "userId",
  UserRoleAssignment: "userId",
  VerificationRequest: "subjectUserId",
};

function fieldKey(model: string, field: string): string {
  return `${model}.${field}`;
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function subjectEmailsFrom(manifest: ExportSubjectManifest): ReadonlySet<string> {
  const emails = new Set<string>();

  for (const contextRecords of manifest.contexts) {
    for (const record of contextRecords.records) {
      if (record.model !== "User" || record.values["id"] !== manifest.subjectId) {
        continue;
      }
      const email = record.values["email"];
      if (typeof email === "string" && email.trim().length > 0) {
        emails.add(normalizeEmail(email));
      }
    }
  }

  return emails;
}

function validateExplicitFields(
  references: readonly ExportFieldReference[],
  classifications: ClassificationLookup,
): Result<ReadonlySet<string>, ValidationError> {
  const keys = new Set<string>();
  const errors: string[] = [];

  for (const reference of references) {
    if (classifications.get(reference.model, reference.field) === undefined) {
      errors.push(`${fieldKey(reference.model, reference.field)} is not classified`);
      continue;
    }
    keys.add(fieldKey(reference.model, reference.field));
  }

  if (errors.length > 0) {
    return Result.err(
      new ValidationError("Export scope includes unclassified fields.", {
        includeNonPersonalFields: errors,
      }),
    );
  }
  return Result.ok(keys);
}

function belongsToSubject(
  model: string,
  values: Readonly<Record<string, unknown>>,
  subjectId: string,
  subjectEmails: ReadonlySet<string>,
): boolean {
  if (model === "AuditLogEntry") {
    return values["subjectId"] === subjectId || values["actorId"] === subjectId;
  }
  if (model === "Invitation") {
    if (values["invitedByUserId"] === subjectId) {
      return true;
    }
    const email = values["email"];
    return typeof email === "string" && subjectEmails.has(normalizeEmail(email));
  }

  const ownerField = RECORD_SUBJECT_FIELDS[model];
  if (ownerField === undefined) {
    return true;
  }
  return values[ownerField] === subjectId;
}

function shouldIncludeField(
  entry: FieldClassification,
  value: unknown,
  subjectId: string,
  subjectEmails: ReadonlySet<string>,
  explicitFields: ReadonlySet<string>,
): boolean {
  if (value === undefined) {
    return false;
  }
  if (entry.personalData) {
    switch (entry.subjectScope) {
      case "self-reference":
        return value === subjectId;
      case "self-email":
        return typeof value === "string" && subjectEmails.has(normalizeEmail(value));
      case "direct":
      case undefined:
        return true;
    }
  }
  return explicitFields.has(fieldKey(entry.model, entry.field));
}

function filterRecord(
  record: ExportSubjectRecord,
  classifications: ClassificationLookup,
  subjectId: string,
  subjectEmails: ReadonlySet<string>,
  explicitFields: ReadonlySet<string>,
): Readonly<Record<string, unknown>> | undefined {
  if (!belongsToSubject(record.model, record.values, subjectId, subjectEmails)) {
    return undefined;
  }

  const filtered: Record<string, unknown> = {};
  let includedFields = 0;

  for (const entry of classifications.fieldsForModel(record.model)) {
    const value = record.values[entry.field];
    if (shouldIncludeField(entry, value, subjectId, subjectEmails, explicitFields)) {
      filtered[entry.field] = value;
      includedFields += 1;
    }
  }

  return includedFields === 0 ? undefined : filtered;
}

function groupRecords(
  manifest: ExportSubjectManifest,
  classifications: ClassificationLookup,
  explicitFields: ReadonlySet<string>,
): Map<string, Map<string, Record<string, unknown>[]>> {
  const grouped = new Map<string, Map<string, Record<string, unknown>[]>>();
  const subjectEmails = subjectEmailsFrom(manifest);

  for (const contextRecords of manifest.contexts) {
    for (const record of contextRecords.records) {
      const [firstEntry] = classifications.fieldsForModel(record.model);
      if (firstEntry === undefined) {
        continue;
      }
      const filtered = filterRecord(
        record,
        classifications,
        manifest.subjectId,
        subjectEmails,
        explicitFields,
      );
      if (filtered === undefined) {
        continue;
      }
      let byModel = grouped.get(firstEntry.context);
      if (byModel === undefined) {
        byModel = new Map<string, Record<string, unknown>[]>();
        grouped.set(firstEntry.context, byModel);
      }
      const records = byModel.get(record.model) ?? [];
      records.push({ ...filtered });
      byModel.set(record.model, records);
    }
  }

  return grouped;
}

function buildContexts(
  grouped: ReadonlyMap<string, ReadonlyMap<string, readonly Readonly<Record<string, unknown>>[]>>,
  classifications: ClassificationLookup,
): readonly UserDataExportContext[] {
  const contexts: UserDataExportContext[] = [];

  for (const context of COMPLIANCE_CONTEXTS) {
    const byModel = grouped.get(context);
    if (byModel === undefined) {
      continue;
    }
    const models: UserDataExportModel[] = [];
    for (const model of classifications.modelsInContext(context)) {
      const records = byModel.get(model);
      if (records !== undefined && records.length > 0) {
        models.push({ model, records });
      }
    }
    if (models.length > 0) {
      contexts.push({ context, models });
    }
  }

  return contexts;
}

/**
 * Turns a resolver manifest into the public export document. Only fields the
 * registry classifies as personal data are included by default; non-personal
 * fields require an explicit reference. Fields that can name another user are
 * included only when their value belongs to the subject: ids must match the
 * subject id, and shared invitation addresses must match the subject's profile
 * email.
 */
export function buildUserDataExport(
  input: BuildUserDataExportInput,
): Result<UserDataExport, ValidationError> {
  if (input.manifest.subjectId.trim().length === 0) {
    return Result.err(
      new ValidationError("A data subject id is required.", { subjectId: ["required"] }),
    );
  }
  if (Number.isNaN(input.exportedAt.getTime())) {
    return Result.err(
      new ValidationError("The export timestamp is invalid.", { exportedAt: ["invalid_date"] }),
    );
  }

  const explicitFieldsResult = validateExplicitFields(
    input.includeNonPersonalFields ?? [],
    input.classifications,
  );
  if (Result.isErr(explicitFieldsResult)) {
    return explicitFieldsResult;
  }

  const grouped = groupRecords(input.manifest, input.classifications, explicitFieldsResult.value);

  return Result.ok({
    schema: USER_DATA_EXPORT_SCHEMA,
    schemaVersion: USER_DATA_EXPORT_SCHEMA_VERSION,
    exportedAt: input.exportedAt.toISOString(),
    subjectId: input.manifest.subjectId,
    contexts: buildContexts(grouped, input.classifications),
  });
}

/** Serializes the export in the stable, human-readable JSON form used for downloads. */
export function serializeUserDataExport(exported: UserDataExport): string {
  return JSON.stringify(exported, null, 2);
}
