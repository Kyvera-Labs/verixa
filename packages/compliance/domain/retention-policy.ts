import { Result, ValidationError } from "@verixa/shared-kernel";
import { Result, ValidationError } from "@verixa/shared-kernel";
import type { DataClassification } from "./data-classification.js";

/**
 * Post-expiry action to take on a retention-expired record. Each action
 * carries different operational and regulatory meaning:
 *
 * - `anonymize`: Irreversibly strip identifying data, preserving referential
 *   rows (useful for audit trails, order histories where identity must be
 *   unrecoverable but transaction facts are kept).
 * - `hard-delete`: Physically remove the record entirely; use only for data
 *   with no referential dependencies or audit-trail requirement.
 * - `flag-for-review`: Mark the record for manual inspection before action,
 *   e.g. if retention/erasure rules conflict or business context is ambiguous.
 */
export const RETENTION_POST_EXPIRY_ACTIONS = ["anonymize", "hard-delete", "flag-for-review"] as const;
export type RetentionPostExpiryAction = (typeof RETENTION_POST_EXPIRY_ACTIONS)[number];

/**
 * Event that triggers retention period to begin. Retention is computed from
 * the most recent occurrence of the trigger event and the policy's period.
 *
 * - `account-closure`: Record created by explicit user account deletion or
 *   organizational policy (e.g., employee leaving).
 * - `last-activity`: Time since the data subject last accessed/modified a
 *   resource in that context (application-specific: a login, an API call).
 * - `creation`: Time since the record was created, with no other trigger.
 * - `explicit-request`: Retention begins when a user or admin explicitly
 *   requests a data-retention countdown (e.g. GDPR erasure request with
 *   deferred eligibility).
 */
export const RETENTION_TRIGGER_EVENTS = [
  "account-closure",
  "last-activity",
  "creation",
  "explicit-request",
] as const;

export type RetentionTriggerEvent = (typeof RETENTION_TRIGGER_EVENTS)[number];

/**
 * Retention period as a number of days. Must be positive; zero retention
 * (immediate expiry) is not meaningful in a production retention policy.
 */
export type RetentionPeriodDays = number & { readonly __brand: "RetentionPeriodDays" };

function brandRetentionPeriodDays(days: number): RetentionPeriodDays {
  return days as RetentionPeriodDays;
}

/**
 * Runtime guard for `RetentionPostExpiryAction`.
 */
export function isRetentionPostExpiryAction(value: unknown): value is RetentionPostExpiryAction {
  return RETENTION_POST_EXPIRY_ACTIONS.some((action) => action === value);
}

/**
 * Runtime guard for `RetentionTriggerEvent`.
 */
export function isRetentionTriggerEvent(value: unknown): value is RetentionTriggerEvent {
  return RETENTION_TRIGGER_EVENTS.some((event) => event === value);
}

/**
 * Immutable, validated retention policy for one data classification.
 *
 * A retention policy defines three things:
 * 1. How long data with a given classification should be kept after a trigger event.
 * 2. What event marks the start of the retention countdown.
 * 3. What action to take once the retention period expires.
 *
 * Policies may be overridden at the context level (e.g., the `audit` context may
 * have a longer retention for `restricted` data than the global default). The
 * policy resolver applies context-specific overrides on top of classification
 * defaults, so more-specific policies shadow less-specific ones.
 *
 * Example: A `sensitive` classification may default to 90 days (creation), but
 * the `audit` context may override it to 7 years (also creation), because audit
 * logs have a regulatory retention requirement that personal data classification
 * does not.
 */
export class RetentionPolicy {
  readonly classification: DataClassification;
  readonly periodDays: RetentionPeriodDays;
  readonly triggerEvent: RetentionTriggerEvent;
  readonly postExpiryAction: RetentionPostExpiryAction;

  /**
   * Optional context override. If set, this policy applies only to records in
   * this bounded context (e.g., "audit", "identity"). If undefined, this policy
   * is a global default for the classification across all contexts.
   */
  readonly contextOverride?: string;

  private constructor(
    classification: DataClassification,
    periodDays: RetentionPeriodDays,
    triggerEvent: RetentionTriggerEvent,
    postExpiryAction: RetentionPostExpiryAction,
    contextOverride?: string,
  ) {
    this.classification = classification;
    this.periodDays = periodDays;
    this.triggerEvent = triggerEvent;
    this.postExpiryAction = postExpiryAction;
    this.contextOverride = contextOverride;
  }

  /**
   * Creates a retention policy, validating all parameters. Returns a `Result`
   * so callers must handle validation failures explicitly.
   *
   * @param classification - The data classification this policy applies to.
   * @param periodDays - Retention duration in days; must be > 0.
   * @param triggerEvent - Event marking the start of retention countdown.
   * @param postExpiryAction - Action to take after retention period expires.
   * @param contextOverride - Optional context-scoped override (e.g., "audit").
   */
  static create(
    classification: DataClassification,
    periodDays: number,
    triggerEvent: RetentionTriggerEvent,
    postExpiryAction: RetentionPostExpiryAction,
    contextOverride?: string,
  ): Result<RetentionPolicy, ValidationError> {
    const fieldErrors: Record<string, string[]> = {};

    if (periodDays <= 0 || !Number.isInteger(periodDays)) {
      fieldErrors["periodDays"] = ["must be a positive integer"];
    }

    if (contextOverride !== undefined && contextOverride.trim().length === 0) {
      fieldErrors["contextOverride"] = ["must be a non-empty string or omitted"];
    }

    if (Object.keys(fieldErrors).length > 0) {
      return Result.err(
        new ValidationError("Retention policy validation failed.", fieldErrors),
      );
    }

    return Result.ok(
      new RetentionPolicy(
        classification,
        brandRetentionPeriodDays(periodDays),
        triggerEvent,
        postExpiryAction,
        contextOverride?.trim(),
      ),
    );
  }

  /**
   * Compares two policies for equality: classification, period, trigger, action,
   * and context override must all match.
   */
  equals(other: RetentionPolicy): boolean {
    return (
      this.classification === other.classification &&
      this.periodDays === other.periodDays &&
      this.triggerEvent === other.triggerEvent &&
      this.postExpiryAction === other.postExpiryAction &&
      this.contextOverride === other.contextOverride
    );
  }

  /**
   * Returns true if this policy is a context-scoped override.
   */
  isContextOverride(): boolean {
    return this.contextOverride !== undefined;
  }

  /**
   * Returns true if this is a global default (no context override).
   */
  isGlobalDefault(): boolean {
    return this.contextOverride === undefined;
  }
}

/**
 * A complete, validated set of retention policies organized by classification,
 * with optional context-level overrides for each. Validation ensures:
 *
 * 1. No duplicate policies (same classification + context override).
 * 2. For every context override, a global default exists for that classification.
 * 3. No conflicting overrides (multiple policies for the same classification
 *    and context, though context is unique so this would only occur from
 *    duplicate entries).
 *
 * This policy set is immutable and is typically populated once at application
 * startup from configuration, then queried during retention enforcement.
 */
export class RetentionPolicySet {
  /**
   * Policies indexed by classification. Each classification maps to:
   * - A global default (key = "")
   * - Optional context-scoped overrides (key = context name)
   */
  private readonly policies: Map<DataClassification, Map<string, RetentionPolicy>>;

  private constructor(policies: Map<DataClassification, Map<string, RetentionPolicy>>) {
    this.policies = policies;
  }

  /**
   * Creates a retention policy set from a list of policies, validating
   * completeness and absence of conflicts.
   *
   * @param policyList - List of retention policies to validate and organize.
   * @returns A validated, immutable policy set, or a ValidationError if invalid.
   */
  static create(policyList: readonly RetentionPolicy[]): Result<RetentionPolicySet, ValidationError> {
    const fieldErrors: Record<string, string[]> = {};
    const policies = new Map<DataClassification, Map<string, RetentionPolicy>>();

    // Organize policies by classification, detecting duplicates.
    for (const policy of policyList) {
      let classificationMap = policies.get(policy.classification);
      if (!classificationMap) {
        classificationMap = new Map();
        policies.set(policy.classification, classificationMap);
      }

      const contextKey = policy.contextOverride ?? "";
      if (classificationMap.has(contextKey)) {
        // Duplicate policy for the same classification and context.
        const contextLabel = policy.contextOverride
          ? `classification "${policy.classification}" in context "${policy.contextOverride}"`
          : `classification "${policy.classification}"`;
        if (!fieldErrors["policies"]) {
          fieldErrors["policies"] = [];
        }
        fieldErrors["policies"].push(`Duplicate policy for ${contextLabel}`);
      }

      classificationMap.set(contextKey, policy);
    }

    // Validate that every context override has a corresponding global default.
    for (const [classification, contextPolicies] of policies) {
      for (const [context, policy] of contextPolicies) {
        if (context !== "" && !contextPolicies.has("")) {
          if (!fieldErrors["policies"]) {
            fieldErrors["policies"] = [];
          }
          fieldErrors["policies"].push(
            `Context override for "${classification}" in "${context}" ` +
              `has no global default policy for that classification`,
          );
        }
      }
    }

    if (Object.keys(fieldErrors).length > 0) {
      return Result.err(
        new ValidationError("Retention policy set validation failed.", fieldErrors),
      );
    }

    return Result.ok(new RetentionPolicySet(policies));
  }

  /**
   * Resolves the effective retention policy for a given classification and
   * context. Returns the context-scoped override if present, otherwise the
   * global default. Returns undefined if no policy is defined.
   *
   * Override precedence (highest to lowest):
   * 1. Context-scoped override (e.g., "audit" context)
   * 2. Global default (no context)
   *
   * @param classification - Data classification to look up.
   * @param context - Optional bounded context (e.g., "audit", "identity").
   * @returns The applicable policy, or undefined if none is defined.
   */
  resolve(classification: DataClassification, context?: string): RetentionPolicy | undefined {
    const classificationMap = this.policies.get(classification);
    if (!classificationMap) {
      return undefined;
    }

    // Try context-scoped override first if context is provided.
    if (context) {
      const override = classificationMap.get(context);
      if (override) {
        return override;
      }
    }

    // Fall back to global default.
    return classificationMap.get("");
  }

  /**
   * Returns all policies in the set (flattened).
   */
  all(): readonly RetentionPolicy[] {
    const result: RetentionPolicy[] = [];
    for (const contextMap of this.policies.values()) {
      for (const policy of contextMap.values()) {
        result.push(policy);
      }
    }
    return result;
  }

  /**
   * Returns the global default policies (no context override).
   */
  globalDefaults(): readonly RetentionPolicy[] {
    return this.all().filter((p) => p.isGlobalDefault());
  }

  /**
   * Returns all context-scoped override policies.
   */
  contextOverrides(): readonly RetentionPolicy[] {
    return this.all().filter((p) => p.isContextOverride());
  }

  /**
   * Returns true if a policy exists for the given classification and context.
   */
  has(classification: DataClassification, context?: string): boolean {
    return this.resolve(classification, context) !== undefined;
  }
}
