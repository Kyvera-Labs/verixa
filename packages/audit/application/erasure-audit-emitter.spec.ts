import { Result } from "@verixa/shared-kernel";
import { describe, expect, it } from "vitest";

import type { AuditEvent, AuditEventId } from "../domain/entities/audit-event.js";

import { ErasureAuditEmitter } from "./erasure-audit-emitter.js";
import {
  databaseUnavailableError,
  type AppendAuditEventError,
  type AuditEventFilters,
  type AuditEventRepository,
  type PaginatedAuditEvents,
  type PaginationParams,
} from "./ports/audit-event-repository.js";

class InMemoryAuditEventRepository implements AuditEventRepository {
  private readonly events: AuditEvent[] = [];

  append(event: AuditEvent): Promise<Result<void, AppendAuditEventError>> {
    this.events.push(event);
    return Promise.resolve(Result.ok(undefined));
  }

  findById(id: AuditEventId, organizationId: string): Promise<AuditEvent | undefined> {
    return Promise.resolve(
      this.events.find((e) => e.id === id && e.organizationId === organizationId),
    );
  }

  query(filters: AuditEventFilters, pagination: PaginationParams): Promise<PaginatedAuditEvents> {
    const matching = this.events.filter(
      (e) =>
        e.organizationId === filters.organizationId &&
        (filters.action === undefined || e.action === filters.action) &&
        (filters.resourceType === undefined || e.resourceType === filters.resourceType) &&
        (filters.resourceId === undefined || e.resourceId === filters.resourceId),
    );
    return Promise.resolve({ events: matching.slice(0, pagination.limit) });
  }

  getSequenceRange(
    organizationId: string,
    _fromId?: AuditEventId,
    limit = 100,
  ): Promise<readonly AuditEvent[]> {
    return Promise.resolve(
      this.events.filter((e) => e.organizationId === organizationId).slice(0, limit),
    );
  }
}

describe("ErasureAuditEmitter (Issue 423)", () => {
  it("emits a tombstone AuditEvent without any personal-data fields", async () => {
    const repo = new InMemoryAuditEventRepository();
    const emitter = new ErasureAuditEmitter(repo);
    const occurredAt = new Date("2026-12-18T12:00:00.000Z");

    const result = await emitter.emit({
      requestId: "erasure-req-001",
      organizationId: "org-1",
      eligibilityDecision: "eligible",
      countsByContext: { identity: 1, credentials: 1, sessions: 3 },
      occurredAt,
    });

    expect(Result.isOk(result)).toBe(true);
    if (!Result.isOk(result)) return;

    const stored = await repo.findById(result.value.auditEventId, "org-1");
    expect(stored).toBeDefined();
    expect(stored?.actorId).toBeUndefined();
    expect(stored?.action).toBe("compliance.erasure.executed");
    expect(stored?.resourceType).toBe("erasure_request");
    expect(stored?.resourceId).toBe("erasure-req-001");
    expect(stored?.metadata).toEqual({
      requestId: "erasure-req-001",
      eligibilityDecision: "eligible",
      tombstoneCounts: { identity: 1, credentials: 1, sessions: 3 },
      occurredAt: "2026-12-18T12:00:00.000Z",
    });
    expect("email" in (stored?.metadata ?? {})).toBe(false);
    expect("userId" in (stored?.metadata ?? {})).toBe(false);
    expect("displayName" in (stored?.metadata ?? {})).toBe(false);
  });

  it("queries the tombstone by erasure request id", async () => {
    const repo = new InMemoryAuditEventRepository();
    const emitter = new ErasureAuditEmitter(repo);

    await emitter.emit({
      requestId: "erasure-req-lookup",
      organizationId: "org-2",
      eligibilityDecision: "partial",
      countsByContext: { identity: 1, audit: 0 },
    });

    const tombstone = await emitter.findTombstoneByRequestId("org-2", "erasure-req-lookup");
    expect(tombstone).toBeDefined();
    expect(tombstone?.requestId).toBe("erasure-req-lookup");
    expect(tombstone?.eligibilityDecision).toBe("partial");
    expect(tombstone?.countsByContext).toEqual({ identity: 1, audit: 0 });
  });

  it("survives independently of any underlying user record", async () => {
    const users = new Map<string, { email: string }>([["user-1", { email: "alice@example.com" }]]);
    const repo = new InMemoryAuditEventRepository();
    const emitter = new ErasureAuditEmitter(repo);

    await emitter.emit({
      requestId: "erasure-req-survive",
      organizationId: "org-3",
      eligibilityDecision: "eligible",
      countsByContext: { identity: 1 },
    });
    users.delete("user-1");

    const tombstone = await emitter.findTombstoneByRequestId("org-3", "erasure-req-survive");
    expect(tombstone).toBeDefined();
    expect(tombstone?.countsByContext).toEqual({ identity: 1 });
  });

  it("returns undefined when no tombstone exists for the request id", async () => {
    const repo = new InMemoryAuditEventRepository();
    const emitter = new ErasureAuditEmitter(repo);

    await expect(emitter.findTombstoneByRequestId("org-1", "missing-req")).resolves.toBeUndefined();
  });

  it("propagates append errors from the audit event repository", async () => {
    const failingRepo = new InMemoryAuditEventRepository();
    failingRepo.append = () => Promise.resolve(Result.err(databaseUnavailableError("db down")));
    const emitter = new ErasureAuditEmitter(failingRepo);

    const result = await emitter.emit({
      requestId: "erasure-req-err",
      organizationId: "org-1",
      eligibilityDecision: "eligible",
      countsByContext: { identity: 1 },
    });

    expect(Result.isErr(result)).toBe(true);
  });
});
