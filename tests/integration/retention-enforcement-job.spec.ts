import {
  InMemoryRetentionActionLog,
  RetentionEnforcementJob,
  type DataClassification,
  type ExpiredRetentionRecord,
  type RetentionApplyOutcome,
  type RetentionEnforcementAction,
  type RetentionEnforcementTrigger,
  type RetentionHoldDecision,
  type RetentionHoldQuery,
  type RetentionLegalHoldGate,
  type RetentionPolicyCatalog,
  type RetentionPolicyView,
  type RetentionTarget,
  type RetentionTargetQuery,
} from "@verixa/compliance";
import { describe, expect, it } from "vitest";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-06-01T00:00:00Z");

function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * DAY);
}

function catalogOf(policies: readonly RetentionPolicyView[]): RetentionPolicyCatalog {
  return {
    resolve(classification, context) {
      const exact = policies.find(
        (policy) =>
          policy.classification === classification &&
          policy.contextOverride === (context ?? undefined),
      );
      if (exact !== undefined) return exact;
      return policies.find(
        (policy) =>
          policy.classification === classification && policy.contextOverride === undefined,
      );
    },
  };
}

interface SeededRecord {
  readonly recordId: string;
  readonly subjectId?: string;
  readonly triggerTimes: Partial<Record<RetentionEnforcementTrigger, Date>>;
}

/** A context-owned in-memory target implementing the retention target contract. */
class InMemoryRetentionTarget implements RetentionTarget {
  readonly applyCalls: { recordId: string; action: RetentionEnforcementAction }[] = [];
  private readonly states = new Map<string, string>();
  private readonly completed = new Map<string, Set<RetentionEnforcementAction>>();

  constructor(
    readonly context: string,
    readonly model: string,
    readonly classification: DataClassification,
    readonly supportedActions: readonly RetentionEnforcementAction[],
    private readonly records: readonly SeededRecord[],
  ) {
    for (const record of records) this.states.set(record.recordId, "active");
  }

  stateOf(recordId: string): string | undefined {
    return this.states.get(recordId);
  }

  findExpired(query: RetentionTargetQuery): Promise<readonly ExpiredRetentionRecord[]> {
    const expired = [...this.records]
      .filter((record) => {
        const triggeredAt = record.triggerTimes[query.trigger];
        return triggeredAt !== undefined && triggeredAt.getTime() <= query.cutoff.getTime();
      })
      .filter((record) => !this.completed.get(record.recordId)?.has(query.action))
      .filter(
        (record) => query.afterRecordId === undefined || record.recordId > query.afterRecordId,
      )
      .sort((left, right) => (left.recordId < right.recordId ? -1 : 1))
      .slice(0, query.limit)
      .map((record) => ({
        recordId: record.recordId,
        ...(record.subjectId === undefined ? {} : { subjectId: record.subjectId }),
      }));
    return Promise.resolve(expired);
  }

  apply(
    record: ExpiredRetentionRecord,
    action: RetentionEnforcementAction,
  ): Promise<RetentionApplyOutcome> {
    this.applyCalls.push({ recordId: record.recordId, action });
    const completed = this.completed.get(record.recordId) ?? new Set<RetentionEnforcementAction>();
    if (completed.has(action)) return Promise.resolve("already-applied");
    completed.add(action);
    this.completed.set(record.recordId, completed);
    this.states.set(
      record.recordId,
      action === "anonymize" ? "anonymized" : action === "hard-delete" ? "deleted" : "flagged",
    );
    return Promise.resolve("applied");
  }
}

class InMemoryHoldGate implements RetentionLegalHoldGate {
  readonly checks: RetentionHoldQuery[] = [];
  private readonly holds = new Map<string, { holdId: string; reason: string }>();

  hold(subjectId: string, holdId: string, reason: string): void {
    this.holds.set(subjectId, { holdId, reason });
  }

  release(subjectId: string): void {
    this.holds.delete(subjectId);
  }

  check(query: RetentionHoldQuery): Promise<RetentionHoldDecision> {
    this.checks.push(query);
    const hold = query.subjectId === undefined ? undefined : this.holds.get(query.subjectId);
    if (hold === undefined) return Promise.resolve({ held: false });
    return Promise.resolve({ held: true, holdId: hold.holdId, reason: hold.reason });
  }
}

const restrictedAnonymize: RetentionPolicyView = {
  classification: "restricted",
  periodDays: 30,
  triggerEvent: "creation",
  postExpiryAction: "anonymize",
};

describe("retention enforcement job across in-memory contexts", () => {
  it("anonymizes expired records and leaves recent ones alone", async () => {
    const target = new InMemoryRetentionTarget(
      "identity",
      "User",
      "restricted",
      ["anonymize"],
      [
        { recordId: "user_old", triggerTimes: { creation: daysAgo(31) } },
        { recordId: "user_recent", triggerTimes: { creation: daysAgo(29) } },
      ],
    );
    const log = new InMemoryRetentionActionLog();
    const job = new RetentionEnforcementJob(
      catalogOf([restrictedAnonymize]),
      [target],
      new InMemoryHoldGate(),
      log,
    );

    const summary = await job.run(NOW);

    expect(summary).toEqual({
      policiesEvaluated: 1,
      applied: 1,
      alreadyApplied: 0,
      skipped: 0,
      requeued: 0,
      refused: 0,
      failed: 0,
    });
    expect(target.stateOf("user_old")).toBe("anonymized");
    expect(target.stateOf("user_recent")).toBe("active");
    expect(target.applyCalls).toEqual([{ recordId: "user_old", action: "anonymize" }]);
    expect(log.all()).toMatchObject([
      {
        context: "identity",
        model: "User",
        recordId: "user_old",
        action: "anonymize",
        outcome: "applied",
      },
    ]);
  });

  it("hard-deletes expired records using the context override policy", async () => {
    const target = new InMemoryRetentionTarget(
      "sessions",
      "Session",
      "sensitive",
      ["hard-delete"],
      [
        { recordId: "session_old", triggerTimes: { "last-activity": daysAgo(8) } },
        { recordId: "session_recent", triggerTimes: { "last-activity": daysAgo(6) } },
      ],
    );
    const job = new RetentionEnforcementJob(
      catalogOf([
        {
          classification: "sensitive",
          periodDays: 90,
          triggerEvent: "creation",
          postExpiryAction: "flag-for-review",
        },
        {
          classification: "sensitive",
          periodDays: 7,
          triggerEvent: "last-activity",
          postExpiryAction: "hard-delete",
          contextOverride: "sessions",
        },
      ]),
      [target],
      new InMemoryHoldGate(),
      new InMemoryRetentionActionLog(),
    );

    const summary = await job.run(NOW);

    expect(summary.applied).toBe(1);
    expect(target.stateOf("session_old")).toBe("deleted");
    expect(target.stateOf("session_recent")).toBe("active");
    expect(target.applyCalls).toEqual([{ recordId: "session_old", action: "hard-delete" }]);
  });

  it("flags expired records for review without removing them", async () => {
    const target = new InMemoryRetentionTarget(
      "verification",
      "Verification",
      "internal",
      ["flag-for-review"],
      [
        { recordId: "verification_old", triggerTimes: { creation: daysAgo(366) } },
        { recordId: "verification_recent", triggerTimes: { creation: daysAgo(364) } },
      ],
    );
    const job = new RetentionEnforcementJob(
      catalogOf([
        {
          classification: "internal",
          periodDays: 365,
          triggerEvent: "creation",
          postExpiryAction: "flag-for-review",
        },
      ]),
      [target],
      new InMemoryHoldGate(),
      new InMemoryRetentionActionLog(),
    );

    const summary = await job.run(NOW);

    expect(summary.applied).toBe(1);
    expect(target.stateOf("verification_old")).toBe("flagged");
    expect(target.stateOf("verification_recent")).toBe("active");
    expect(target.applyCalls).toEqual([
      { recordId: "verification_old", action: "flag-for-review" },
    ]);
  });

  it("skips held records, logs them as requeued, and processes them after release", async () => {
    const target = new InMemoryRetentionTarget(
      "identity",
      "User",
      "restricted",
      ["anonymize"],
      [
        {
          recordId: "held_record",
          subjectId: "subject_held",
          triggerTimes: { creation: daysAgo(60) },
        },
        {
          recordId: "clear_record",
          subjectId: "subject_clear",
          triggerTimes: { creation: daysAgo(60) },
        },
      ],
    );
    const holds = new InMemoryHoldGate();
    holds.hold("subject_held", "hold-001", "litigation");
    const log = new InMemoryRetentionActionLog();
    const job = new RetentionEnforcementJob(catalogOf([restrictedAnonymize]), [target], holds, log);

    const whileHeld = await job.run(NOW);

    expect(whileHeld).toMatchObject({ applied: 1, requeued: 1, failed: 0 });
    expect(target.stateOf("held_record")).toBe("active");
    expect(target.stateOf("clear_record")).toBe("anonymized");
    expect(target.applyCalls).toEqual([{ recordId: "clear_record", action: "anonymize" }]);
    expect(log.all().find((entry) => entry.recordId === "held_record")).toMatchObject({
      outcome: "requeued",
      holdId: "hold-001",
      detail: "litigation",
    });

    const stillHeld = await job.run(NOW);
    expect(stillHeld).toMatchObject({ applied: 0, requeued: 1 });
    expect(target.applyCalls).toHaveLength(1);

    holds.release("subject_held");
    const afterRelease = await job.run(NOW);

    expect(afterRelease).toMatchObject({ applied: 1, requeued: 0, failed: 0 });
    expect(target.stateOf("held_record")).toBe("anonymized");
    expect(target.applyCalls).toEqual([
      { recordId: "clear_record", action: "anonymize" },
      { recordId: "held_record", action: "anonymize" },
    ]);
  });

  it("is safe to re-run without repeating side effects", async () => {
    const target = new InMemoryRetentionTarget(
      "identity",
      "User",
      "restricted",
      ["anonymize"],
      [
        { recordId: "user_1", triggerTimes: { creation: daysAgo(40) } },
        { recordId: "user_2", triggerTimes: { creation: daysAgo(50) } },
      ],
    );
    const log = new InMemoryRetentionActionLog();
    const job = new RetentionEnforcementJob(
      catalogOf([restrictedAnonymize]),
      [target],
      new InMemoryHoldGate(),
      log,
    );

    const first = await job.run(NOW);
    expect(first).toMatchObject({ applied: 2, alreadyApplied: 0, failed: 0 });
    expect(target.applyCalls).toHaveLength(2);
    expect(log.all()).toHaveLength(2);

    const second = await job.run(NOW);

    expect(second).toMatchObject({
      applied: 0,
      alreadyApplied: 0,
      skipped: 0,
      failed: 0,
    });
    expect(target.applyCalls).toHaveLength(2);
    expect(log.all()).toHaveLength(2);
    expect(target.stateOf("user_1")).toBe("anonymized");
    expect(target.stateOf("user_2")).toBe("anonymized");
  });
});
