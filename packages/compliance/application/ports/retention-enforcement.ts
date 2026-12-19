import type { DataClassification } from "../../domain/data-classification.js";
import type {
  RetentionEnforcementAction,
  RetentionEnforcementTrigger,
} from "../../domain/retention-enforcement.js";

/**
 * The part of a resolved retention policy the job acts on.
 *
 * Issue 469's `RetentionPolicy` satisfies this shape structurally, so the job
 * consumes a `RetentionPolicySet` through `RetentionPolicyCatalog` without this
 * package redeclaring the policy value object or its validation rules.
 */
export interface RetentionPolicyView {
  readonly classification: DataClassification;
  readonly periodDays: number;
  readonly triggerEvent: RetentionEnforcementTrigger;
  readonly postExpiryAction: RetentionEnforcementAction;
  readonly contextOverride?: string;
}

/** Resolves the effective policy for a classification, honoring context overrides. */
export interface RetentionPolicyCatalog {
  resolve(classification: DataClassification, context?: string): RetentionPolicyView | undefined;
}

/** A record a target reports as expired and still awaiting its post-expiry action. */
export interface ExpiredRetentionRecord {
  /** Stable id of the record inside its own context. */
  readonly recordId: string;
  /** Subject the record belongs to, when a legal hold may be scoped by subject. */
  readonly subjectId?: string;
}

export interface RetentionTargetQuery {
  readonly action: RetentionEnforcementAction;
  readonly trigger: RetentionEnforcementTrigger;
  /** A record is expired when its trigger timestamp is at or before this instant. */
  readonly cutoff: Date;
  readonly limit: number;
  /** Return only records whose `recordId` sorts after this cursor. */
  readonly afterRecordId?: string;
}

/**
 * - `applied`: this call changed the record.
 * - `already-applied`: the requested action was already completed, or the record is gone.
 */
export type RetentionApplyOutcome = "applied" | "already-applied";

/**
 * A context-owned slice of records governed by one data classification.
 *
 * Implementations must be:
 *
 * - **Expired-only**: return records whose trigger timestamp is at or before `cutoff`.
 *   A record missing the trigger timestamp, such as an open account under
 *   `account-closure`, is not expired.
 * - **Non-repeating**: omit records whose requested `action` has already completed
 *   (deleted, anonymized, or flagged), so later runs do not offer them again.
 * - **Pageable**: return at most `limit` records sorted by `recordId`, starting
 *   after `afterRecordId` when given, so held records cannot starve the scan.
 * - **Idempotent**: repeating `apply` for the same record and action changes nothing
 *   and returns `already-applied`; a failed change throws and never returns `applied`.
 * - **Honest about support**: reject actions outside `supportedActions`.
 */
export interface RetentionTarget {
  readonly context: string;
  readonly model: string;
  readonly classification: DataClassification;
  readonly supportedActions: readonly RetentionEnforcementAction[];

  findExpired(query: RetentionTargetQuery): Promise<readonly ExpiredRetentionRecord[]>;
  apply(
    record: ExpiredRetentionRecord,
    action: RetentionEnforcementAction,
  ): Promise<RetentionApplyOutcome>;
}

/** A record identity a legal-hold check can match against a resource or a subject. */
export interface RetentionHoldQuery {
  readonly context: string;
  readonly model: string;
  readonly recordId: string;
  readonly subjectId?: string;
}

export type RetentionHoldDecision =
  | { readonly held: false }
  | { readonly held: true; readonly holdId?: string; readonly reason?: string };

/**
 * Legal-hold gate consulted before every enforcement action.
 *
 * Issue 465's eligibility policy and Issue 471's holds own the rules; the job
 * only asks whether this record is held. A check that throws is treated as held
 * (fail closed): an unavailable hold store must never let data be deleted.
 */
export interface RetentionLegalHoldGate {
  check(query: RetentionHoldQuery): Promise<RetentionHoldDecision>;
}

export type RetentionActionOutcome =
  "applied" | "already-applied" | "requeued" | "refused" | "failed";

/** One enforcement attempt, as recorded. */
export interface RetentionActionRecord {
  readonly context: string;
  readonly model: string;
  /** The affected record, or `*` for a refusal that concerns the whole target. */
  readonly recordId: string;
  readonly classification: DataClassification;
  readonly action: RetentionEnforcementAction;
  readonly outcome: RetentionActionOutcome;
  readonly occurredAt: Date;
  readonly holdId?: string;
  readonly detail?: string;
}

/** The identity of one record/action pair, scoped to its owning context and model. */
export interface RetentionActionKey {
  readonly context: string;
  readonly model: string;
  readonly recordId: string;
  readonly action: RetentionEnforcementAction;
}

/**
 * Append-only log of enforcement outcomes.
 *
 * `wasCompleted` is true only for `applied` and `already-applied`; `requeued`,
 * `refused`, and `failed` entries leave work pending for the next run.
 */
export interface RetentionActionLog {
  append(record: RetentionActionRecord): Promise<void>;
  wasCompleted(key: RetentionActionKey): Promise<boolean>;
}
