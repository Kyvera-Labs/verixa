/**
 * Sensitivity labels for stored data.
 *
 * Classification answers "how widely may this value be disclosed?". It is
 * deliberately separate from whether a value is personal data: a password
 * hash or an internal policy ruleset is restricted without being information
 * about a data subject, and a subject-access export must exclude those unless
 * a caller explicitly opts them in.
 *
 * The field-by-field taxonomy for each Prisma model is owned by the
 * classification registry; this package consumes the tag shape rather than
 * re-declaring the schema.
 */
export const DATA_CLASSIFICATIONS = ["public", "internal", "sensitive", "restricted"] as const;

export type DataClassification = (typeof DATA_CLASSIFICATIONS)[number];

/** One classified field exposed by a context-owned model. */
export interface ClassifiedField {
  readonly name: string;
  readonly classification: DataClassification;
}

/** Runtime guard used when adapters register models at startup. */
export function isDataClassification(value: unknown): value is DataClassification {
  return DATA_CLASSIFICATIONS.some((classification) => classification === value);
}

/**
 * Contexts whose persisted records are covered by the classification registry.
 * The four contexts named by the taxonomy issue (identity, credentials,
 * verification, governance) are joined by the adjacent contexts that later
 * compliance workflows traverse, so there is one complete registry rather than
 * one table per workflow.
 */
export const COMPLIANCE_CONTEXTS = [
  "identity",
  "credentials",
  "mfa",
  "sessions",
  "verification",
  "authorization",
  "governance",
  "audit",
] as const;
export type ComplianceContext = (typeof COMPLIANCE_CONTEXTS)[number];

/**
 * How a personal field relates to the data subject during an export.
 *
 * `direct` fields describe the subject whenever the record has already been
 * matched to them.
 * `self-reference` fields hold a user id that belongs to the subject only when
 * it equals the subject id. A shared organization's `ownerId`, for example,
 * names the owner rather than every member; including it when the owner is
 * someone else would leak another user's data.
 * `self-email` fields hold an email address that belongs to the subject only
 * when it matches the subject's profile email. An invitation is shared between
 * the inviter and the invitee, so the invitee's address must not leak into the
 * inviter's export.
 */
export const SUBJECT_SCOPES = ["direct", "self-reference", "self-email"] as const;
export type SubjectScope = (typeof SUBJECT_SCOPES)[number];

/** One classified Prisma scalar field. */
export interface FieldClassification {
  readonly model: string;
  readonly field: string;
  readonly context: ComplianceContext;
  readonly classification: DataClassification;
  readonly personalData: boolean;
  readonly subjectScope?: SubjectScope;
}

/** The read-only registry surface consumed by compliance use cases. */
export interface ClassificationLookup {
  get(model: string, field: string): FieldClassification | undefined;
  fieldsForModel(model: string): readonly FieldClassification[];
  models(): readonly string[];
  modelsInContext(context: ComplianceContext): readonly string[];
}
