// Curated public surface of @verixa/compliance. Nothing outside this package
// should import from a deep path (`@verixa/compliance/domain/...`,
// `@verixa/compliance/application/...`) — see docs/guides/domain-modeling.md
// ("Package encapsulation") and eslint.config.mjs's `no-restricted-imports`
// rule.

// Domain: classification and manifest shapes
export {
  COMPLIANCE_CONTEXTS,
  DATA_CLASSIFICATIONS,
  SUBJECT_SCOPES,
  isDataClassification,
} from "./domain/data-classification.js";
export type {
  ClassificationLookup,
  ClassifiedField,
  ComplianceContext,
  DataClassification,
  FieldClassification,
  SubjectScope,
} from "./domain/data-classification.js";
export type {
  DataSubjectContextManifest,
  DataSubjectManifest,
  DataSubjectModelManifest,
  DataSubjectRecord,
} from "./domain/data-subject-manifest.js";

// Domain: GDPR export document
export type {
  ExportSubjectContextRecords,
  ExportSubjectManifest,
  ExportSubjectRecord,
} from "./domain/export-subject.js";
export { DataSubjectNotFoundError } from "./domain/errors/data-subject-not-found-error.js";
export {
  USER_DATA_EXPORT_SCHEMA,
  USER_DATA_EXPORT_SCHEMA_VERSION,
  buildUserDataExport,
  serializeUserDataExport,
} from "./domain/user-data-export.js";
export type {
  BuildUserDataExportInput,
  ExportFieldReference,
  UserDataExport,
  UserDataExportContext,
  UserDataExportModel,
} from "./domain/user-data-export.js";

// Application: ports for context-owned adapters
export type {
  ClassifiedModelRegistry,
  ClassifiedModelSource,
} from "./application/ports/classified-model-source.js";
export type { ExportSubjectSource } from "./application/ports/export-subject-source.js";

// Application: registry and cross-context resolver
export { InMemoryClassifiedModelRegistry } from "./application/classified-model-registry.js";
export {
  DataSubjectResolutionError,
  DataSubjectResolver,
} from "./application/data-subject-resolver.js";

// Application: GDPR export use case
export { ExportUserData } from "./application/use-cases/export-user-data.js";
export type {
  ExportUserDataCommand,
  ExportUserDataError,
} from "./application/use-cases/export-user-data.js";

// Infrastructure: field classification registry for the Prisma schema
export {
  ClassificationRegistry,
  ClassificationRegistryError,
  assertClassificationRegistryComplete,
  classificationRegistry,
  collectPrismaScalarFields,
  createDefaultClassificationRegistry,
} from "./infrastructure/classification-registry.js";
