import { Prisma } from "@verixa/database";

import {
  isDataClassification,
  type ClassificationLookup,
  type ComplianceContext,
  type DataClassification,
  type FieldClassification,
  type SubjectScope,
} from "../domain/data-classification.js";

/** The registry cannot be loaded because Prisma and the table disagree. */
export class ClassificationRegistryError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(
      `Data classification registry is incomplete:\n${problems.map((p) => `  - ${p}`).join("\n")}`,
    );
    this.name = "ClassificationRegistryError";
    this.problems = Object.freeze([...problems]);
  }
}

interface FieldSpec {
  readonly classification: DataClassification;
  readonly personalData: boolean;
  readonly subjectScope?: SubjectScope;
}

interface ModelDefinitionRecord {
  readonly model: string;
  readonly context: ComplianceContext;
  readonly fields: Readonly<Record<string, FieldSpec>>;
}

type PrismaModelFieldMap = {
  User: (typeof Prisma.UserScalarFieldEnum)[keyof typeof Prisma.UserScalarFieldEnum];
  Policy: (typeof Prisma.PolicyScalarFieldEnum)[keyof typeof Prisma.PolicyScalarFieldEnum];
  Organization: (typeof Prisma.OrganizationScalarFieldEnum)[keyof typeof Prisma.OrganizationScalarFieldEnum];
  OrganizationMembership: (typeof Prisma.OrganizationMembershipScalarFieldEnum)[keyof typeof Prisma.OrganizationMembershipScalarFieldEnum];
  Invitation: (typeof Prisma.InvitationScalarFieldEnum)[keyof typeof Prisma.InvitationScalarFieldEnum];
  Credential: (typeof Prisma.CredentialScalarFieldEnum)[keyof typeof Prisma.CredentialScalarFieldEnum];
  EmailVerificationToken: (typeof Prisma.EmailVerificationTokenScalarFieldEnum)[keyof typeof Prisma.EmailVerificationTokenScalarFieldEnum];
  PasswordResetToken: (typeof Prisma.PasswordResetTokenScalarFieldEnum)[keyof typeof Prisma.PasswordResetTokenScalarFieldEnum];
  AuditLogEntry: (typeof Prisma.AuditLogEntryScalarFieldEnum)[keyof typeof Prisma.AuditLogEntryScalarFieldEnum];
  AnchorRecord: (typeof Prisma.AnchorRecordScalarFieldEnum)[keyof typeof Prisma.AnchorRecordScalarFieldEnum];
  Role: (typeof Prisma.RoleScalarFieldEnum)[keyof typeof Prisma.RoleScalarFieldEnum];
  Permission: (typeof Prisma.PermissionScalarFieldEnum)[keyof typeof Prisma.PermissionScalarFieldEnum];
  RolePermission: (typeof Prisma.RolePermissionScalarFieldEnum)[keyof typeof Prisma.RolePermissionScalarFieldEnum];
  UserRoleAssignment: (typeof Prisma.UserRoleAssignmentScalarFieldEnum)[keyof typeof Prisma.UserRoleAssignmentScalarFieldEnum];
  MfaMethod: (typeof Prisma.MfaMethodScalarFieldEnum)[keyof typeof Prisma.MfaMethodScalarFieldEnum];
  Session: (typeof Prisma.SessionScalarFieldEnum)[keyof typeof Prisma.SessionScalarFieldEnum];
  RefreshToken: (typeof Prisma.RefreshTokenScalarFieldEnum)[keyof typeof Prisma.RefreshTokenScalarFieldEnum];
  VerificationRequest: (typeof Prisma.VerificationRequestScalarFieldEnum)[keyof typeof Prisma.VerificationRequestScalarFieldEnum];
};

function direct(classification: DataClassification): FieldSpec {
  return { classification, personalData: true, subjectScope: "direct" };
}

function selfReference(classification: DataClassification): FieldSpec {
  return { classification, personalData: true, subjectScope: "self-reference" };
}

function selfEmail(classification: DataClassification): FieldSpec {
  return { classification, personalData: true, subjectScope: "self-email" };
}

function internal(): FieldSpec {
  return { classification: "internal", personalData: false };
}

function publicData(): FieldSpec {
  return { classification: "public", personalData: false };
}

function restrictedSystem(): FieldSpec {
  return { classification: "restricted", personalData: false };
}

function defineModel<M extends keyof PrismaModelFieldMap>(
  model: M,
  context: ComplianceContext,
  fields: Readonly<Record<PrismaModelFieldMap[M], FieldSpec>>,
): ModelDefinitionRecord {
  return { model, context, fields };
}

const MODEL_DEFINITIONS: readonly ModelDefinitionRecord[] = [
  defineModel("User", "identity", {
    id: selfReference("restricted"),
    email: direct("restricted"),
    displayName: direct("restricted"),
    givenName: direct("restricted"),
    familyName: direct("restricted"),
    status: direct("sensitive"),
    createdAt: direct("sensitive"),
    updatedAt: direct("sensitive"),
    deletedAt: direct("sensitive"),
  }),
  defineModel("Policy", "governance", {
    id: internal(),
    version: internal(),
    name: internal(),
    resourceType: internal(),
    actions: internal(),
    rules: restrictedSystem(),
    dslSource: restrictedSystem(),
    status: internal(),
    createdAt: internal(),
  }),
  defineModel("Organization", "identity", {
    id: internal(),
    name: internal(),
    slug: publicData(),
    ownerId: selfReference("restricted"),
    status: internal(),
    createdAt: internal(),
    updatedAt: internal(),
  }),
  defineModel("OrganizationMembership", "identity", {
    id: direct("sensitive"),
    userId: selfReference("restricted"),
    organizationId: direct("sensitive"),
    status: direct("sensitive"),
    joinedAt: direct("sensitive"),
  }),
  defineModel("Invitation", "identity", {
    id: direct("sensitive"),
    organizationId: direct("sensitive"),
    invitedByUserId: selfReference("restricted"),
    email: selfEmail("restricted"),
    tokenHash: restrictedSystem(),
    status: direct("sensitive"),
    createdAt: direct("sensitive"),
    expiresAt: direct("sensitive"),
    acceptedAt: direct("sensitive"),
  }),
  defineModel("Credential", "credentials", {
    id: direct("sensitive"),
    userId: selfReference("restricted"),
    passwordHash: restrictedSystem(),
    failedAttempts: direct("sensitive"),
    lockedUntil: direct("sensitive"),
    passwordHistory: restrictedSystem(),
    createdAt: direct("sensitive"),
    updatedAt: direct("sensitive"),
  }),
  defineModel("EmailVerificationToken", "credentials", {
    id: direct("sensitive"),
    userId: selfReference("restricted"),
    tokenHash: restrictedSystem(),
    expiresAt: direct("sensitive"),
    consumedAt: direct("sensitive"),
    createdAt: direct("sensitive"),
  }),
  defineModel("PasswordResetToken", "credentials", {
    id: direct("sensitive"),
    userId: selfReference("restricted"),
    tokenHash: restrictedSystem(),
    expiresAt: direct("sensitive"),
    consumedAt: direct("sensitive"),
    createdAt: direct("sensitive"),
  }),
  defineModel("AuditLogEntry", "audit", {
    id: internal(),
    sequence: internal(),
    action: direct("sensitive"),
    actorId: selfReference("restricted"),
    subjectId: selfReference("restricted"),
    metadata: restrictedSystem(),
    occurredAt: direct("sensitive"),
    previousHash: restrictedSystem(),
    hash: restrictedSystem(),
  }),
  defineModel("AnchorRecord", "audit", {
    id: internal(),
    sequence: internal(),
    chainHash: restrictedSystem(),
    anchorRef: internal(),
    network: internal(),
    anchoredAt: internal(),
  }),
  defineModel("Role", "authorization", {
    id: internal(),
    name: publicData(),
    isSystemRole: internal(),
    description: internal(),
    createdAt: internal(),
    updatedAt: internal(),
  }),
  defineModel("Permission", "authorization", {
    id: internal(),
    key: publicData(),
    description: internal(),
    createdAt: internal(),
  }),
  defineModel("RolePermission", "authorization", {
    roleId: internal(),
    permissionId: internal(),
  }),
  defineModel("UserRoleAssignment", "authorization", {
    id: direct("sensitive"),
    userId: selfReference("restricted"),
    roleId: direct("sensitive"),
    organizationId: direct("sensitive"),
    assignedAt: direct("sensitive"),
    assignedBy: selfReference("restricted"),
    expiresAt: direct("sensitive"),
  }),
  defineModel("MfaMethod", "mfa", {
    id: direct("sensitive"),
    userId: selfReference("restricted"),
    type: direct("sensitive"),
    status: direct("sensitive"),
    secret: restrictedSystem(),
    lastUsedAt: direct("sensitive"),
    createdAt: direct("sensitive"),
    updatedAt: direct("sensitive"),
  }),
  defineModel("Session", "sessions", {
    id: direct("sensitive"),
    userId: selfReference("restricted"),
    createdAt: direct("sensitive"),
    lastSeenAt: direct("sensitive"),
    expiresAt: direct("sensitive"),
    ipAddress: direct("restricted"),
    userAgent: direct("restricted"),
    revokedAt: direct("sensitive"),
  }),
  defineModel("RefreshToken", "sessions", {
    id: direct("sensitive"),
    sessionId: direct("sensitive"),
    tokenHash: restrictedSystem(),
    createdAt: direct("sensitive"),
    expiresAt: direct("sensitive"),
    usedAt: direct("sensitive"),
    revokedAt: direct("sensitive"),
  }),
  defineModel("VerificationRequest", "verification", {
    id: direct("sensitive"),
    subjectUserId: selfReference("restricted"),
    organizationId: direct("sensitive"),
    type: direct("sensitive"),
    status: direct("sensitive"),
    assignedReviewerId: selfReference("restricted"),
    assignedAt: direct("sensitive"),
    claimExpiresAt: direct("sensitive"),
    decidedByReviewerId: selfReference("restricted"),
    decidedAt: direct("sensitive"),
    decision: direct("sensitive"),
    decisionNote: direct("restricted"),
    needsMoreInfoNote: direct("restricted"),
    createdAt: direct("sensitive"),
    updatedAt: direct("sensitive"),
  }),
];

function entriesFromDefinitions(
  definitions: readonly ModelDefinitionRecord[],
): FieldClassification[] {
  const entries: FieldClassification[] = [];

  for (const definition of definitions) {
    for (const [field, spec] of Object.entries(definition.fields)) {
      entries.push({
        model: definition.model,
        field,
        context: definition.context,
        classification: spec.classification,
        personalData: spec.personalData,
        ...(spec.subjectScope === undefined ? {} : { subjectScope: spec.subjectScope }),
      });
    }
  }

  return entries;
}

/**
 * Reads the model and scalar-field names from Prisma's generated client. This
 * is the authoritative runtime metadata: after `prisma generate`, a newly
 * added column immediately appears here, so the default registry fails fast at
 * startup when the column has no classification.
 */
export function collectPrismaScalarFields(
  prisma: unknown = Prisma,
): ReadonlyMap<string, readonly string[]> {
  const models = new Map<string, readonly string[]>();
  if (prisma === null || typeof prisma !== "object") {
    throw new ClassificationRegistryError(["Prisma scalar field metadata is unavailable."]);
  }
  const prismaRecord = prisma as Record<string, unknown>;

  for (const [key, value] of Object.entries(prismaRecord)) {
    if (!key.endsWith("ScalarFieldEnum") || value === null || typeof value !== "object") {
      continue;
    }
    const model = key.slice(0, -"ScalarFieldEnum".length);
    const fields = Object.values(value as Record<string, unknown>).filter(
      (field): field is string => typeof field === "string",
    );
    if (fields.length > 0) {
      models.set(model, fields);
    }
  }

  if (models.size === 0) {
    throw new ClassificationRegistryError(["Prisma scalar field metadata is unavailable."]);
  }
  return models;
}

/** Immutable lookup table for field-level classifications. */
export class ClassificationRegistry implements ClassificationLookup {
  readonly #byModel: ReadonlyMap<string, ReadonlyMap<string, FieldClassification>>;
  readonly #models: readonly string[];

  private constructor(entries: readonly FieldClassification[]) {
    const byModel = new Map<string, Map<string, FieldClassification>>();

    for (const entry of entries) {
      if (!isDataClassification(entry.classification)) {
        throw new ClassificationRegistryError([
          `${entry.model}.${entry.field} uses an unknown classification`,
        ]);
      }
      let fields = byModel.get(entry.model);
      if (fields === undefined) {
        fields = new Map<string, FieldClassification>();
        byModel.set(entry.model, fields);
      }
      if (fields.has(entry.field)) {
        throw new ClassificationRegistryError([
          `${entry.model}.${entry.field} is classified more than once`,
        ]);
      }
      fields.set(entry.field, Object.freeze({ ...entry }));
    }

    this.#byModel = byModel;
    this.#models = Object.freeze([...byModel.keys()]);
  }

  static fromEntries(entries: readonly FieldClassification[]): ClassificationRegistry {
    return new ClassificationRegistry(entries);
  }

  get(model: string, field: string): FieldClassification | undefined {
    return this.#byModel.get(model)?.get(field);
  }

  fieldsForModel(model: string): readonly FieldClassification[] {
    const fields = this.#byModel.get(model);
    return fields === undefined ? [] : [...fields.values()];
  }

  models(): readonly string[] {
    return this.#models;
  }

  modelsInContext(context: ComplianceContext): readonly string[] {
    return this.#models.filter((model) => this.fieldsForModel(model)[0]?.context === context);
  }
}

/**
 * Compares a registry with the expected Prisma model/field map and throws when
 * a model or column is missing, or when the registry has drifted ahead of
 * Prisma. Failures are configuration errors, not expected use-case results, so
 * this is intentional startup-fatal behaviour.
 */
export function assertClassificationRegistryComplete(
  registry: ClassificationLookup,
  expectedFields: ReadonlyMap<string, readonly string[]> = collectPrismaScalarFields(),
): void {
  const problems: string[] = [];
  const expectedModels = new Set(expectedFields.keys());

  for (const [model, expected] of expectedFields) {
    const registered = registry.fieldsForModel(model);
    if (registered.length === 0) {
      problems.push(`model ${model} has no classification entries`);
      continue;
    }

    const registeredNames = new Set(registered.map((entry) => entry.field));
    const expectedNames = new Set(expected);
    for (const field of expected) {
      if (!registeredNames.has(field)) {
        problems.push(`model ${model} field ${field} has no classification`);
      }
    }
    for (const entry of registered) {
      if (!expectedNames.has(entry.field)) {
        problems.push(`classification for ${model}.${entry.field} has no Prisma field`);
      }
    }
  }

  for (const model of registry.models()) {
    if (!expectedModels.has(model)) {
      problems.push(`classification model ${model} has no Prisma model`);
    }
  }

  if (problems.length > 0) {
    throw new ClassificationRegistryError(problems);
  }
}

/** Builds and validates the default registry for a Prisma metadata snapshot. */
export function createDefaultClassificationRegistry(
  expectedFields: ReadonlyMap<string, readonly string[]> = collectPrismaScalarFields(),
): ClassificationRegistry {
  const registry = ClassificationRegistry.fromEntries(entriesFromDefinitions(MODEL_DEFINITIONS));
  assertClassificationRegistryComplete(registry, expectedFields);
  return registry;
}

/**
 * Loaded when the compliance package is imported. Any unclassified Prisma
 * column or model makes this module throw before a server accepts traffic.
 */
export const classificationRegistry = createDefaultClassificationRegistry();
