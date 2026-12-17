import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  AbuseAuditEmitter,
  type AbuseAuditRecordCommand,
  type AbuseAuditRecorderPort,
} from "./abuse-audit-emitter.js";

function makeHashChainedAuditStore(): {
  recorder: AbuseAuditRecorderPort;
  entries: Array<
    AbuseAuditRecordCommand & { sequence: number; previousHash: string; hash: string }
  >;
} {
  const entries: Array<
    AbuseAuditRecordCommand & { sequence: number; previousHash: string; hash: string }
  > = [];
  const recorder: AbuseAuditRecorderPort = {
    execute(command) {
      const previousHash = entries.at(-1)?.hash ?? "0".repeat(64);
      const sequence = entries.length + 1;
      const hash = createHash("sha256")
        .update(JSON.stringify({ sequence, previousHash, ...command }))
        .digest("hex");
      const entry = { ...command, sequence, previousHash, hash };
      entries.push(entry);
      return Promise.resolve(entry);
    },
  };
  return { recorder, entries };
}

describe("AbuseAuditEmitter", () => {
  it("records RateLimitExceeded, CaptchaChallengeIssued, and AnomalyFlagged with actor, route, and detector metadata", async () => {
    const { recorder, entries } = makeHashChainedAuditStore();
    const emitter = new AbuseAuditEmitter(recorder);
    const t0 = new Date("2026-10-15T12:00:00.000Z");

    await emitter.emit({
      type: "RateLimitExceeded",
      actorIp: "203.0.113.10",
      accountId: "user-1",
      route: "POST /auth/login",
      strategy: "composite",
      limit: 5,
      remaining: 0,
      retryAfterSeconds: 60,
      occurredAt: t0,
    });

    await emitter.emit({
      type: "CaptchaChallengeIssued",
      actorIp: "203.0.113.10",
      route: "POST /auth/login",
      detector: "CaptchaTriggerPolicy",
      reason: "consecutive_failures",
      occurredAt: new Date(t0.getTime() + 1000),
    });

    await emitter.emit({
      type: "AnomalyFlagged",
      accountId: "user-1",
      actorIp: "198.51.100.42",
      route: "POST /auth/login",
      detector: "ImpossibleTravelDetector",
      flagType: "impossible_travel",
      severity: "high",
      detail: "9500 km/h",
      occurredAt: new Date(t0.getTime() + 2000),
    });

    expect(entries).toHaveLength(3);

    expect(entries[0]).toMatchObject({
      sequence: 1,
      action: "rate_limiting.limit_exceeded",
      actorId: "user-1 (203.0.113.10)",
      subjectId: "POST /auth/login",
      metadata: {
        eventType: "RateLimitExceeded",
        route: "POST /auth/login",
        actorIp: "203.0.113.10",
        accountId: "user-1",
        detector: "composite",
        limit: "5",
        remaining: "0",
        retryAfterSeconds: "60",
      },
    });

    expect(entries[1]).toMatchObject({
      sequence: 2,
      action: "rate_limiting.captcha_challenged",
      actorId: "203.0.113.10",
      subjectId: "POST /auth/login",
      previousHash: entries[0]?.hash,
      metadata: {
        eventType: "CaptchaChallengeIssued",
        route: "POST /auth/login",
        actorIp: "203.0.113.10",
        detector: "CaptchaTriggerPolicy",
        reason: "consecutive_failures",
      },
    });

    expect(entries[2]).toMatchObject({
      sequence: 3,
      action: "rate_limiting.anomaly_flagged",
      actorId: "user-1 (198.51.100.42)",
      subjectId: "POST /auth/login",
      previousHash: entries[1]?.hash,
      metadata: {
        eventType: "AnomalyFlagged",
        route: "POST /auth/login",
        actorIp: "198.51.100.42",
        accountId: "user-1",
        detector: "ImpossibleTravelDetector",
        flagType: "impossible_travel",
        severity: "high",
        detail: "9500 km/h",
      },
    });
  });

  it("falls back to anonymous when neither accountId nor actorIp is provided", async () => {
    const { recorder, entries } = makeHashChainedAuditStore();
    const emitter = new AbuseAuditEmitter(recorder);

    await emitter.emit({
      type: "CaptchaChallengeIssued",
      route: "POST /auth/register",
      detector: "CaptchaTriggerPolicy",
      reason: "global_threshold",
    });

    expect(entries[0]?.actorId).toBe("anonymous");
  });
});
