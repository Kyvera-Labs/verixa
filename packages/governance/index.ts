// Curated public surface of @verixa/governance. Nothing outside this package
// should import from a deep path; see docs/guides/domain-modeling.md
// ("Package encapsulation").

export { ApprovalChain } from "./domain/approval-chain.js";
export type { ApprovalDecision, ApprovalRecord } from "./domain/approval-chain.js";
export {
  ComplianceApprovalRecorded,
  ComplianceCase,
  ComplianceCaseOpened,
  ComplianceCaseTransitioned,
} from "./domain/compliance-case.js";
export type {
  ComplianceCaseId,
  ComplianceCaseProps,
  StateHistoryEntry,
} from "./domain/compliance-case.js";
export {
  WORKFLOW_DEFINITIONS,
  WORKFLOW_TYPES,
  getWorkflowDefinition,
  isWorkflowType,
} from "./domain/workflow-definitions.js";
export type {
  TransitionRule,
  WorkflowDefinition,
  WorkflowType,
} from "./domain/workflow-definitions.js";

export type { ApproverEligibility } from "./application/ports/approver-eligibility.js";
export type {
  ComplianceCaseFilter,
  ComplianceCaseRepository,
} from "./application/ports/compliance-case-repository.js";
export {
  GetComplianceCase,
  ListComplianceCases,
  OpenComplianceCase,
  RecordComplianceApproval,
  TransitionComplianceCase,
} from "./application/use-cases/compliance-case-use-cases.js";

export { InMemoryComplianceCaseRepository } from "./infrastructure/in-memory-compliance-case-repository.js";

export {
  COMPLIANCE_CASE_PERMISSIONS,
  registerComplianceCaseRoutes,
} from "./interface/http/compliance-case-routes.js";
export type {
  ComplianceCaseRouteDependencies,
  PermissionCheck,
} from "./interface/http/compliance-case-routes.js";

export {
  PERMITTED_RETENTION_ACTIONS,
  RETENTION_ACTIONS,
  RETENTION_RESOURCE_TYPES,
  RetentionRule,
  isActionPermitted,
} from "./domain/retention-rule.js";
export type {
  RetentionAction,
  RetentionResourceType,
  RetentionRuleId,
  RetentionRuleProps,
} from "./domain/retention-rule.js";
export type {
  ApplyOutcome,
  ExpiredResource,
  RetentionTarget,
} from "./application/ports/retention-target.js";
export type {
  RetentionActionLog,
  RetentionActionRecord,
  RetentionOutcome,
  RetentionRuleSource,
} from "./application/ports/retention-ports.js";
export { RetentionEnforcementJob } from "./application/retention-enforcement-job.js";
export type {
  RetentionEnforcementJobOptions,
  RetentionRunSummary,
} from "./application/retention-enforcement-job.js";
export { InMemoryRetentionActionLog } from "./infrastructure/in-memory-retention-action-log.js";

export {
  Policy,
  PolicyVersion,
  type PolicyId,
  type PolicyStatus,
  type Ruleset,
} from "./domain/policy.js";

export {
  OrganizationMembership,
  type OrganizationId,
  type OrganizationMembershipId,
  type OrganizationRole,
  type UserId,
} from "./domain/organization-membership.js";
export {
  AddMember,
  ChangeMemberRole,
  RemoveMember,
  type MembershipRepository,
} from "./application/use-cases/manage-membership.js";

export {
  PolicyToAbacRuleTranslator,
  PolicyTranslationError,
} from "./application/policy-to-abac-translator.js";
export type {
  GovernancePolicy,
  TranslatedPolicy,
} from "./application/policy-to-abac-translator.js";

export {
  POLICY_TEMPLATES,
  getPolicyTemplate,
  instantiatePolicyTemplate,
  listPolicyTemplates,
  type PolicyTemplate,
} from "./domain/policy-templates.js";
export {
  POLICY_TEMPLATE_PERMISSIONS,
  registerPolicyTemplateRoutes,
  type PolicyTemplateRouteDependencies,
} from "./interface/http/policy-template-routes.js";
export type {
  SubjectDataSource,
  SubjectRequestAuditLog,
} from "./application/ports/subject-data-source.js";
export {
  ComplianceExportService,
  type ErasureOutcome,
  type SubjectExport,
} from "./application/use-cases/export-subject-data.js";
