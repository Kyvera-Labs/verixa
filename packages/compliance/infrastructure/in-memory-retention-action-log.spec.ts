import { describe, expect, it } from "vitest";

import type {
  RetentionActionKey,
  RetentionActionOutcome,
  RetentionActionRecord,
} from "../application/ports/retention-enforcement.js";

import { InMemoryRetentionActionLog } from "./in-memory-retention-action-log.js";

const NOW = new Date("2026-06-01T00:00:00Z");

const key: RetentionActionKey = {
  context: "identity",
  model: "User",
  recordId: "user_1",
  action: "anonymize",
};

function record(
  outcome: RetentionActionOutcome,
  overrides: Partial<RetentionActionRecord> = {},
): RetentionActionRecord {
  return {
    ...key,
    classification: "restricted",
    outcome,
    occurredAt: NOW,
    ...overrides,
  };
}

describe("InMemoryRetentionActionLog", () => {
  it("keeps entries in append order", async () => {
    const log = new InMemoryRetentionActionLog();
    await log.append(record("failed"));
    await log.append(record("applied"));

    expect(log.all().map((entry) => entry.outcome)).toEqual(["failed", "applied"]);
  });

  it("treats applied and already-applied as completed", async () => {
    const log = new InMemoryRetentionActionLog();
    await log.append(record("applied"));
    await log.append(record("already-applied", { recordId: "user_2" }));

    expect(await log.wasCompleted(key)).toBe(true);
    expect(await log.wasCompleted({ ...key, recordId: "user_2" })).toBe(true);
  });

  it("does not treat pending or refused outcomes as completed", async () => {
    const log = new InMemoryRetentionActionLog();
    for (const [index, outcome] of (["requeued", "refused", "failed"] as const).entries()) {
      await log.append(record(outcome, { recordId: `user_${String(index + 3)}` }));
    }

    expect(await log.wasCompleted(key)).toBe(false);
    for (let index = 3; index <= 5; index += 1) {
      expect(await log.wasCompleted({ ...key, recordId: `user_${String(index)}` })).toBe(false);
    }
  });

  it("scopes completion by context, model, record and action", async () => {
    const log = new InMemoryRetentionActionLog();
    await log.append(record("applied"));

    for (const other of [
      { ...key, context: "sessions" },
      { ...key, model: "Profile" },
      { ...key, recordId: "user_2" },
      { ...key, action: "hard-delete" as const },
    ]) {
      expect(await log.wasCompleted(other)).toBe(false);
    }
  });
});
