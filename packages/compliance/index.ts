// Curated public surface of @verixa/compliance. Nothing outside this package
// should import from a deep path (`@verixa/compliance/domain/...`,
// `@verixa/compliance/application/...`) — see docs/guides/domain-modeling.md
// ("Package encapsulation") and eslint.config.mjs's `no-restricted-imports`
// rule.

// Domain: classification and manifest shapes
export { DATA_CLASSIFICATIONS, isDataClassification } from "./domain/data-classification.js";
export type { ClassifiedField, DataClassification } from "./domain/data-classification.js";
export type {
  DataSubjectContextManifest,
  DataSubjectManifest,
  DataSubjectModelManifest,
  DataSubjectRecord,
} from "./domain/data-subject-manifest.js";

// Application: ports for context-owned adapters
export type {
  ClassifiedModelRegistry,
  ClassifiedModelSource,
} from "./application/ports/classified-model-source.js";

// Application: registry and cross-context resolver
export { InMemoryClassifiedModelRegistry } from "./application/classified-model-registry.js";
export {
  DataSubjectResolutionError,
  DataSubjectResolver,
} from "./application/data-subject-resolver.js";
export type {
  ErasureEligibilityDecision,
  ErasureEligibilityStatus,
  ErasureExecutionResult,
  ErasureRequestSnapshot,
  ErasureWorkflowUseCases,
} from "./application/erasure-workflow.js";
