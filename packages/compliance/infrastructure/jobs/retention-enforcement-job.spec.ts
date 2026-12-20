import { describe, expect, it } from "vitest";

import type {
  ExpiredRetentionRecord,
  RetentionHoldDecision,
  RetentionHoldQuery,
  RetentionLegalHoldGate,
  RetentionPolicyCatalog,
  RetentionPolicyView,
  RetentionTarget,
  RetentionTargetQuery,
} from "../../application/ports/retention-enforcement.js";
import type { DataClassification } from "../../domain/data-classification.js";
import type { RetentionEnforcementAction } from "../../domain/retention-enforcement.js";
import { InMemoryRetentionActionLog } from "../in-memory-retention-action-log.js";

import { RetentionEnforcementJob } from "./retention-enforcement-job.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-06-01T00:00:00Z");

interface FakeRecord {
  readonly recordId: string;
  readonly triggerAt: Date;
  readonly subjectId?: string;
}

function aged(recordId: string, days: number, subjectId?: string): FakeRecord {
  return {
    recordId,
    triggerAt: new Date(NOW.getTime() - days * DAY),
    ...(subjectId === undefined ? {} : { subjectId }),
  };
}

function catalogOf(policies: readonly RetentionPolicyView[]): RetentionPolicyCatalog {
  return {
    resolve(classification, context) {
      const scoped = policies.find(
        (policy) =>
          policy.classification === classification &&
          policy.contextOverride === (context ?? undefined),
      );
      if (scoped !== undefined) return scoped;
      return policies.find(
        (policy) =>
          policy.classification === classification && policy.contextOverride === undefined,
      );
    },
  };
}

class FakeTarget implements RetentionTarget {
  readonly applyCalls: { recordId: string; action: RetentionEnforcementAction }[] = [];
  readonly queries: RetentionTargetQuery[] = [];
  readonly done = new Map<string, Set<RetentionEnforcementAction>>();
  readonly failOn = new Set<string>();

  constructor(
    readonly context: string,
    readonly model: string,
    readonly classification: DataClassification,
    readonly supportedActions: readonly RetentionEnforcementAction[],
    private readonly records: readonly FakeRecord[],
  ) {}

  findExpired(query: RetentionTargetQuery): Promise<readonly ExpiredRetentionRecord[]> {
    this.queries.push(query);
    const expired = [...this.records]
      .filter((record) => record.triggerAt.getTime() <= query.cutoff.getTime())
      .filter((record) => !this.done.get(record.recordId)?.has(query.action))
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
  ): Promise<"applied" | "already-applied"> {
    this.applyCalls.push({ recordId: record.recordId, action });
    if (this.failOn.has(record.recordId)) return Promise.reject(new Error("boom"));
    const completed = this.done.get(record.recordId) ?? new Set<RetentionEnforcementAction>();
    const already = completed.has(action);
    completed.add(action);
    this.done.set(record.recordId, completed);
    return Promise.resolve(already ? "already-applied" : "applied");
  }
}

class FakeHoldGate implements RetentionLegalHoldGate {
  readonly checks: RetentionHoldQuery[] = [];
  readonly heldRecords = new Set<string>();
  readonly heldSubjects = new Set<string>();
  failure: Error | undefined = undefined;

  check(query: RetentionHoldQuery): Promise<RetentionHoldDecision> {
    this.checks.push(query);
    if (this.failure !== undefined) return Promise.reject(this.failure);
    if (this.heldRecords.has(query.recordId)) {
      return Promise.resolve({
        held: true,
        holdId: `hold:${query.recordId}`,
        reason: "litigation",
      });
    }
    if (query.subjectId !== undefined && this.heldSubjects.has(query.subjectId)) {
      return Promise.resolve({
        held: true,
        holdId: `subject-hold:${query.subjectId}`,
        reason: "investigation",
      });
    }
    return Promise.resolve({ held: false });
  }
}

describe("RetentionEnforcementJob", () => {
  it("resolves policies by classification and context and applies each action to expired records", async () => {
    const resolved: { classification: DataClassification; context: string | undefined }[] = [];
    const catalog: RetentionPolicyCatalog = {
      resolve(classification, context) {
        resolved.push({ classification, context });
        switch (classification) {
          case "restricted":
            return {
              classification,
              periodDays: 30,
              triggerEvent: "creation",
              postExpiryAction: "anonymize",
            };
          case "sensitive":
            return {
              classification,
              periodDays: 7,
              triggerEvent: "last-activity",
              postExpiryAction: "hard-delete",
              contextOverride: "sessions",
            };
          case "internal":
            return {
              classification,
              periodDays: 365,
              triggerEvent: "account-closure",
              postExpiryAction: "flag-for-review",
            };
          default:
            return undefined;
        }
      },
    };
    const identity = new FakeTarget(
      "identity",
      "User",
      "restricted",
      ["anonymize"],
      [aged("user_old", 31), aged("user_recent", 29)],
    );
    const sessions = new FakeTarget(
      "sessions",
      "Session",
      "sensitive",
      ["hard-delete"],
      [aged("session_old", 8), aged("session_recent", 6)],
    );
    const verification = new FakeTarget(
      "verification",
      "Verification",
      "internal",
      ["flag-for-review"],
      [aged("verification_old", 366), aged("verification_recent", 364)],
    );
    const recentOnly = new FakeTarget(
      "identity",
      "Profile",
      "restricted",
      ["anonymize"],
      [aged("profile_recent", 2)],
    );
    const noPolicy = new FakeTarget(
      "identity",
      "PublicProfile",
      "public",
      ["hard-delete"],
      [aged("public_old", 500)],
    );
    const log = new InMemoryRetentionActionLog();
    const holds = new FakeHoldGate();

    const summary = await new RetentionEnforcementJob(
      catalog,
      [identity, sessions, verification, recentOnly, noPolicy],
      holds,
      log,
    ).run(NOW);

    expect(resolved).toEqual([
      { classification: "restricted", context: "identity" },
      { classification: "sensitive", context: "sessions" },
      { classification: "internal", context: "verification" },
      { classification: "restricted", context: "identity" },
      { classification: "public", context: "identity" },
    ]);
    expect(identity.queries).toEqual([
      {
        action: "anonymize",
        trigger: "creation",
        cutoff: new Date(NOW.getTime() - 30 * DAY),
        limit: 100,
      },
    ]);
    expect(sessions.queries[0]).toMatchObject({
      action: "hard-delete",
      trigger: "last-activity",
      cutoff: new Date(NOW.getTime() - 7 * DAY),
    });
    expect(verification.queries[0]).toMatchObject({
      action: "flag-for-review",
      trigger: "account-closure",
      cutoff: new Date(NOW.getTime() - 365 * DAY),
    });
    expect(noPolicy.queries).toEqual([]);
    expect(recentOnly.applyCalls).toEqual([]);
    expect(identity.applyCalls).toEqual([{ recordId: "user_old", action: "anonymize" }]);
    expect(sessions.applyCalls).toEqual([{ recordId: "session_old", action: "hard-delete" }]);
    expect(verification.applyCalls).toEqual([
      { recordId: "verification_old", action: "flag-for-review" },
    ]);
    expect(summary).toEqual({
      policiesEvaluated: 4,
      applied: 3,
      alreadyApplied: 0,
      skipped: 0,
      requeued: 0,
      refused: 0,
      failed: 0,
    });
    expect(log.all().map((entry) => [entry.context, entry.action, entry.outcome])).toEqual([
      ["identity", "anonymize", "applied"],
      ["sessions", "hard-delete", "applied"],
      ["verification", "flag-for-review", "applied"],
    ]);
  });

  it("refuses a policy with an invalid period, trigger, or action before scanning", async () => {
    const policies: RetentionPolicyView[] = [
      {
        classification: "restricted",
        periodDays: 0,
        triggerEvent: "creation",
        postExpiryAction: "anonymize",
      },
      {
        classification: "restricted",
        periodDays: 1.5,
        triggerEvent: "creation",
        postExpiryAction: "anonymize",
      },
      {
        classification: "restricted",
        periodDays: 30,
        triggerEvent: "sometimes" as never,
        postExpiryAction: "anonymize",
      },
      {
        classification: "restricted",
        periodDays: 30,
        triggerEvent: "creation",
        postExpiryAction: "delete" as never,
      },
    ];

    for (const policy of policies) {
      const target = new FakeTarget(
        "identity",
        "User",
        "restricted",
        ["anonymize"],
        [aged("user_1", 60)],
      );
      const log = new InMemoryRetentionActionLog();
      const summary = await new RetentionEnforcementJob(
        catalogOf([policy]),
        [target],
        new FakeHoldGate(),
        log,
      ).run(NOW);

      expect(target.queries).toEqual([]);
      expect(target.applyCalls).toEqual([]);
      expect(summary).toMatchObject({ policiesEvaluated: 1, refused: 1, applied: 0 });
      expect(log.all()[0]).toMatchObject({
        recordId: "*",
        action: policy.postExpiryAction,
        outcome: "refused",
      });
    }
  });

  it("refuses a policy action the target does not support", async () => {
    const target = new FakeTarget(
      "sessions",
      "Session",
      "sensitive",
      ["hard-delete"],
      [aged("session_1", 60)],
    );
    const log = new InMemoryRetentionActionLog();
    const summary = await new RetentionEnforcementJob(
      catalogOf([
        {
          classification: "sensitive",
          periodDays: 30,
          triggerEvent: "creation",
          postExpiryAction: "anonymize",
        },
      ]),
      [target],
      new FakeHoldGate(),
      log,
    ).run(NOW);

    expect(target.queries).toEqual([]);
    expect(target.applyCalls).toEqual([]);
    expect(summary).toMatchObject({ policiesEvaluated: 1, refused: 1, applied: 0 });
    expect(log.all()[0]).toMatchObject({
      context: "sessions",
      model: "Session",
      recordId: "*",
      action: "anonymize",
      outcome: "refused",
    });
  });

  it("pages through every expired record using the record id cursor", async () => {
    const records = Array.from({ length: 7 }, (_, index) => aged(`r${String(index)}`, 60));
    const target = new FakeTarget("identity", "User", "restricted", ["anonymize"], records);
    const log = new InMemoryRetentionActionLog();

    const summary = await new RetentionEnforcementJob(
      catalogOf([
        {
          classification: "restricted",
          periodDays: 30,
          triggerEvent: "creation",
          postExpiryAction: "anonymize",
        },
      ]),
      [target],
      new FakeHoldGate(),
      log,
      { batchSize: 3 },
    ).run(NOW);

    expect(target.queries.map((query) => query.afterRecordId)).toEqual([undefined, "r2", "r5"]);
    expect(target.applyCalls.map((call) => call.recordId)).toEqual([
      "r0",
      "r1",
      "r2",
      "r3",
      "r4",
      "r5",
      "r6",
    ]);
    expect(summary.applied).toBe(7);
  });

  it("stops when a non-conforming target does not advance the cursor", async () => {
    const target = new FakeTarget(
      "identity",
      "User",
      "restricted",
      ["anonymize"],
      [aged("record_1", 60)],
    );
    target.findExpired = () => Promise.resolve([{ recordId: "record_1" }]);
    const log = new InMemoryRetentionActionLog();

    const summary = await new RetentionEnforcementJob(
      catalogOf([
        {
          classification: "restricted",
          periodDays: 30,
          triggerEvent: "creation",
          postExpiryAction: "anonymize",
        },
      ]),
      [target],
      new FakeHoldGate(),
      log,
      { batchSize: 1, maxBatchesPerTarget: 5 },
    ).run(NOW);

    expect(target.applyCalls).toHaveLength(1);
    expect(summary).toMatchObject({ applied: 1, skipped: 1 });
  });

  it("skips work the log already marks complete without checking holds or calling the target", async () => {
    const target = new FakeTarget(
      "identity",
      "User",
      "restricted",
      ["anonymize"],
      [aged("user_1", 60)],
    );
    const log = new InMemoryRetentionActionLog();
    await log.append({
      context: "identity",
      model: "User",
      recordId: "user_1",
      classification: "restricted",
      action: "anonymize",
      outcome: "applied",
      occurredAt: NOW,
    });
    const holds = new FakeHoldGate();

    const summary = await new RetentionEnforcementJob(
      catalogOf([
        {
          classification: "restricted",
          periodDays: 30,
          triggerEvent: "creation",
          postExpiryAction: "anonymize",
        },
      ]),
      [target],
      holds,
      log,
    ).run(NOW);

    expect(holds.checks).toEqual([]);
    expect(target.applyCalls).toEqual([]);
    expect(log.all()).toHaveLength(1);
    expect(summary).toMatchObject({ skipped: 1, applied: 0, failed: 0 });
  });

  it("recovers when an apply completed before its log entry was written", async () => {
    const target = new FakeTarget(
      "identity",
      "User",
      "restricted",
      ["anonymize"],
      [aged("user_1", 60), aged("user_2", 61)],
    );
    await target.apply({ recordId: "user_1" }, "anonymize");
    target.applyCalls.length = 0;
    const log = new InMemoryRetentionActionLog();
    const job = new RetentionEnforcementJob(
      catalogOf([
        {
          classification: "restricted",
          periodDays: 30,
          triggerEvent: "creation",
          postExpiryAction: "anonymize",
        },
      ]),
      [target],
      new FakeHoldGate(),
      log,
    );

    const first = await job.run(NOW);
    const second = await job.run(NOW);

    expect(target.applyCalls).toEqual([{ recordId: "user_2", action: "anonymize" }]);
    expect(first).toMatchObject({ applied: 1, alreadyApplied: 0 });
    expect(second).toMatchObject({ applied: 0, alreadyApplied: 0 });
  });

  it("records an already-applied response and marks the record complete", async () => {
    const target = new FakeTarget(
      "identity",
      "User",
      "restricted",
      ["anonymize"],
      [aged("user_1", 60)],
    );
    await target.apply({ recordId: "user_1" }, "anonymize");
    target.applyCalls.length = 0;
    target.findExpired = () => Promise.resolve([{ recordId: "user_1" }]);
    const log = new InMemoryRetentionActionLog();

    const summary = await new RetentionEnforcementJob(
      catalogOf([
        {
          classification: "restricted",
          periodDays: 30,
          triggerEvent: "creation",
          postExpiryAction: "anonymize",
        },
      ]),
      [target],
      new FakeHoldGate(),
      log,
    ).run(NOW);

    expect(target.applyCalls).toEqual([{ recordId: "user_1", action: "anonymize" }]);
    expect(summary).toMatchObject({ applied: 0, alreadyApplied: 1 });
    expect(log.all()[0]).toMatchObject({ outcome: "already-applied" });
    expect(
      await log.wasCompleted({
        context: "identity",
        model: "User",
        recordId: "user_1",
        action: "anonymize",
      }),
    ).toBe(true);
  });

  it("records a failure, carries on with the batch, and retries on the next run", async () => {
    const target = new FakeTarget(
      "identity",
      "User",
      "restricted",
      ["anonymize"],
      [aged("user_1", 60), aged("user_2", 61)],
    );
    target.failOn.add("user_1");
    const log = new InMemoryRetentionActionLog();
    const job = new RetentionEnforcementJob(
      catalogOf([
        {
          classification: "restricted",
          periodDays: 30,
          triggerEvent: "creation",
          postExpiryAction: "anonymize",
        },
      ]),
      [target],
      new FakeHoldGate(),
      log,
    );

    const first = await job.run(NOW);
    target.failOn.clear();
    const second = await job.run(NOW);

    expect(first).toMatchObject({ applied: 1, failed: 1 });
    expect(log.all().find((entry) => entry.outcome === "failed")).toMatchObject({
      recordId: "user_1",
      detail: "boom",
    });
    expect(second).toMatchObject({ applied: 1, failed: 0 });
    expect(target.done.get("user_1")?.has("anonymize")).toBe(true);
  });

  it("fails closed when the legal-hold check throws and retries later", async () => {
    const target = new FakeTarget(
      "identity",
      "User",
      "restricted",
      ["anonymize"],
      [aged("user_1", 60)],
    );
    const holds = new FakeHoldGate();
    holds.failure = new Error("hold store unavailable");
    const log = new InMemoryRetentionActionLog();
    const job = new RetentionEnforcementJob(
      catalogOf([
        {
          classification: "restricted",
          periodDays: 30,
          triggerEvent: "creation",
          postExpiryAction: "anonymize",
        },
      ]),
      [target],
      holds,
      log,
    );

    const first = await job.run(NOW);
    holds.failure = undefined;
    const second = await job.run(NOW);

    expect(target.applyCalls).toHaveLength(1);
    expect(first).toMatchObject({ applied: 0, failed: 1 });
    expect(log.all()[0]).toMatchObject({
      recordId: "user_1",
      outcome: "failed",
      detail: "legal-hold check failed: hold store unavailable",
    });
    expect(second).toMatchObject({ applied: 1, failed: 0 });
  });

  it("requeues a held record even when the hold has no id or reason", async () => {
    const target = new FakeTarget(
      "identity",
      "User",
      "restricted",
      ["anonymize"],
      [aged("held", 60)],
    );
    const log = new InMemoryRetentionActionLog();
    const holds: RetentionLegalHoldGate = {
      check: () => Promise.resolve({ held: true }),
    };

    const summary = await new RetentionEnforcementJob(
      catalogOf([
        {
          classification: "restricted",
          periodDays: 30,
          triggerEvent: "explicit-request",
          postExpiryAction: "anonymize",
        },
      ]),
      [target],
      holds,
      log,
    ).run(NOW);

    expect(summary).toMatchObject({ requeued: 1, applied: 0, failed: 0 });
    expect(log.all()).toEqual([
      {
        context: "identity",
        model: "User",
        recordId: "held",
        classification: "restricted",
        action: "anonymize",
        outcome: "requeued",
        occurredAt: NOW,
      },
    ]);
  });

  it("records unknown error details when a non-Error value is thrown", async () => {
    const target = new FakeTarget(
      "identity",
      "User",
      "restricted",
      ["anonymize"],
      [aged("user_1", 60)],
    );
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- exercises the unknown-error fallback
    target.apply = () => Promise.reject("nope");
    const holds: RetentionLegalHoldGate = {
      check: () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- exercises the unknown-error fallback
        throw "hold store offline";
      },
    };
    const log = new InMemoryRetentionActionLog();

    const summary = await new RetentionEnforcementJob(
      catalogOf([
        {
          classification: "restricted",
          periodDays: 30,
          triggerEvent: "creation",
          postExpiryAction: "anonymize",
        },
      ]),
      [target],
      holds,
      log,
    ).run(NOW);

    expect(summary).toMatchObject({ failed: 1, applied: 0 });
    expect(log.all()[0]?.detail).toBe("legal-hold check failed: unknown error");

    holds.check = () => Promise.resolve({ held: false });
    await new RetentionEnforcementJob(
      catalogOf([
        {
          classification: "restricted",
          periodDays: 30,
          triggerEvent: "creation",
          postExpiryAction: "anonymize",
        },
      ]),
      [target],
      holds,
      log,
    ).run(NOW);

    expect(log.all()[1]?.detail).toBe("unknown error");
  });

  it("leaves held records untouched, logs them as requeued, and applies after release", async () => {
    const target = new FakeTarget(
      "identity",
      "User",
      "restricted",
      ["anonymize"],
      [aged("held", 60, "subject_1"), aged("free", 61)],
    );
    const holds = new FakeHoldGate();
    holds.heldSubjects.add("subject_1");
    const log = new InMemoryRetentionActionLog();
    const job = new RetentionEnforcementJob(
      catalogOf([
        {
          classification: "restricted",
          periodDays: 30,
          triggerEvent: "creation",
          postExpiryAction: "anonymize",
        },
      ]),
      [target],
      holds,
      log,
    );

    const whileHeld = await job.run(NOW);
    expect(whileHeld).toMatchObject({ applied: 1, requeued: 1, failed: 0 });
    expect(target.applyCalls).toEqual([{ recordId: "free", action: "anonymize" }]);
    expect(holds.checks.find((check) => check.recordId === "held")).toMatchObject({
      context: "identity",
      model: "User",
      subjectId: "subject_1",
    });
    expect(log.all().find((entry) => entry.outcome === "requeued")).toMatchObject({
      recordId: "held",
      holdId: "subject-hold:subject_1",
      detail: "investigation",
    });

    holds.heldSubjects.delete("subject_1");
    const afterRelease = await job.run(NOW);

    expect(afterRelease).toMatchObject({ applied: 1, requeued: 0, failed: 0 });
    expect(target.applyCalls).toEqual([
      { recordId: "free", action: "anonymize" },
      { recordId: "held", action: "anonymize" },
    ]);
  });
});
