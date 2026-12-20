import type {
  ExpiredRetentionRecord,
  RetentionActionLog,
  RetentionApplyOutcome,
  RetentionHoldDecision,
  RetentionLegalHoldGate,
  RetentionPolicyCatalog,
  RetentionPolicyView,
  RetentionTarget,
} from "../../application/ports/retention-enforcement.js";
import {
  isRetentionEnforcementAction,
  isRetentionEnforcementTrigger,
  type RetentionEnforcementAction,
} from "../../domain/retention-enforcement.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RetentionEnforcementJobOptions {
  /** Records requested per scan. Default 100. */
  readonly batchSize?: number;
  /** Upper bound on scan pages per target per run, so one run always ends. Default 100. */
  readonly maxBatchesPerTarget?: number;
}

export interface RetentionRunSummary {
  readonly policiesEvaluated: number;
  readonly applied: number;
  readonly alreadyApplied: number;
  /** Skipped because the log already shows the action completed. */
  readonly skipped: number;
  /** Under legal hold: untouched and left for a later run to pick up again. */
  readonly requeued: number;
  readonly refused: number;
  readonly failed: number;
}

interface RunCounts {
  policiesEvaluated: number;
  applied: number;
  alreadyApplied: number;
  skipped: number;
  requeued: number;
  refused: number;
  failed: number;
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}

function isUsablePolicy(policy: RetentionPolicyView): boolean {
  return (
    Number.isInteger(policy.periodDays) &&
    policy.periodDays > 0 &&
    isRetentionEnforcementAction(policy.postExpiryAction) &&
    isRetentionEnforcementTrigger(policy.triggerEvent)
  );
}

/**
 * Applies each retention policy to expired records in context-owned targets.
 *
 * Safe to rerun at any time, including after a crash mid-page: targets apply
 * idempotently and the log makes completed work skippable. Held records are
 * never passed to `apply`; they are logged as `requeued` and left uncompleted
 * so the next run (or the first run after release) picks them up again.
 *
 * This job holds no timer. Call `run(now)` from a cron entry point (see
 * docs/privacy/retention-policies.md).
 */
export class RetentionEnforcementJob {
  private readonly batchSize: number;
  private readonly maxBatchesPerTarget: number;

  constructor(
    private readonly policies: RetentionPolicyCatalog,
    private readonly targets: readonly RetentionTarget[],
    private readonly legalHolds: RetentionLegalHoldGate,
    private readonly log: RetentionActionLog,
    options: RetentionEnforcementJobOptions = {},
  ) {
    this.batchSize = options.batchSize ?? 100;
    this.maxBatchesPerTarget = options.maxBatchesPerTarget ?? 100;
  }

  async run(now: Date = new Date()): Promise<RetentionRunSummary> {
    const counts: RunCounts = {
      policiesEvaluated: 0,
      applied: 0,
      alreadyApplied: 0,
      skipped: 0,
      requeued: 0,
      refused: 0,
      failed: 0,
    };

    for (const target of this.targets) {
      const policy = this.policies.resolve(target.classification, target.context);
      if (policy === undefined) continue;

      counts.policiesEvaluated += 1;
      if (!isUsablePolicy(policy)) {
        counts.refused += 1;
        await this.log.append({
          context: target.context,
          model: target.model,
          recordId: "*",
          classification: target.classification,
          action: policy.postExpiryAction,
          outcome: "refused",
          occurredAt: now,
          detail: "retention policy has an invalid period, trigger, or action",
        });
        continue;
      }

      if (!target.supportedActions.includes(policy.postExpiryAction)) {
        counts.refused += 1;
        await this.log.append({
          context: target.context,
          model: target.model,
          recordId: "*",
          classification: target.classification,
          action: policy.postExpiryAction,
          outcome: "refused",
          occurredAt: now,
          detail: `target for ${target.context}.${target.model} does not support "${policy.postExpiryAction}"`,
        });
        continue;
      }

      await this.enforce(target, policy, now, counts);
    }

    return counts;
  }

  private async enforce(
    target: RetentionTarget,
    policy: RetentionPolicyView,
    now: Date,
    counts: RunCounts,
  ): Promise<void> {
    const action = policy.postExpiryAction;
    const cutoff = new Date(now.getTime() - policy.periodDays * DAY_MS);
    let cursor: string | undefined;

    for (let batch = 0; batch < this.maxBatchesPerTarget; batch += 1) {
      const expired = await target.findExpired({
        action,
        trigger: policy.triggerEvent,
        cutoff,
        limit: this.batchSize,
        ...(cursor === undefined ? {} : { afterRecordId: cursor }),
      });
      if (expired.length === 0) return;

      for (const record of expired) {
        await this.enforceRecord(target, record, action, now, counts);
      }

      const last = expired[expired.length - 1];
      if (last === undefined || expired.length < this.batchSize) return;
      // A non-advancing cursor would replay the same page until the bound is hit.
      if (cursor !== undefined && last.recordId <= cursor) return;
      cursor = last.recordId;
    }
  }

  private async enforceRecord(
    target: RetentionTarget,
    record: ExpiredRetentionRecord,
    action: RetentionEnforcementAction,
    now: Date,
    counts: RunCounts,
  ): Promise<void> {
    const base = {
      context: target.context,
      model: target.model,
      recordId: record.recordId,
      classification: target.classification,
      action,
      occurredAt: now,
    };

    if (await this.log.wasCompleted(base)) {
      counts.skipped += 1;
      return;
    }

    let decision: RetentionHoldDecision;
    try {
      decision = await this.legalHolds.check({
        context: target.context,
        model: target.model,
        recordId: record.recordId,
        ...(record.subjectId === undefined ? {} : { subjectId: record.subjectId }),
      });
    } catch (error) {
      counts.failed += 1;
      await this.log.append({
        ...base,
        outcome: "failed",
        detail: `legal-hold check failed: ${errorDetail(error)}`,
      });
      return;
    }

    if (decision.held) {
      counts.requeued += 1;
      await this.log.append({
        ...base,
        outcome: "requeued",
        ...(decision.holdId === undefined ? {} : { holdId: decision.holdId }),
        ...(decision.reason === undefined ? {} : { detail: decision.reason }),
      });
      return;
    }

    let outcome: RetentionApplyOutcome;
    try {
      outcome = await target.apply(record, action);
    } catch (error) {
      counts.failed += 1;
      await this.log.append({
        ...base,
        outcome: "failed",
        detail: errorDetail(error),
      });
      return;
    }

    await this.log.append({ ...base, outcome });
    if (outcome === "applied") counts.applied += 1;
    else counts.alreadyApplied += 1;
  }
}
