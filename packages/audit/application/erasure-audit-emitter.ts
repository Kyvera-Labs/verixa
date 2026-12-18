import { Result } from "@verixa/shared-kernel";

import { AuditEvent, type AuditEventId } from "../domain/entities/audit-event.js";

import type {
  AppendAuditEventError,
  AuditEventRepository,
} from "./ports/audit-event-repository.js";

export type ErasureEligibilityDecision = "eligible" | "ineligible" | "partial";

export interface ErasureAuditInput {
  readonly requestId: string;
  readonly organizationId: string;
  readonly eligibilityDecision: ErasureEligibilityDecision;
  readonly countsByContext: Readonly<Record<string, number>>;
  readonly occurredAt?: Date | undefined;
}

export interface ErasureTombstone {
  readonly auditEventId: AuditEventId;
  readonly requestId: string;
  readonly organizationId: string;
  readonly timestamp: Date;
  readonly eligibilityDecision: ErasureEligibilityDecision;
  readonly countsByContext: Readonly<Record<string, number>>;
}

const ERASURE_RESOURCE_TYPE = "erasure_request";
const ERASURE_ACTION = "compliance.erasure.executed" as const;

/**
 * Emits and queries non-identifying erasure tombstone `AuditEvent` records (Issue 423).
 *
 * Proves that erasure ran for regulatory accountability without retaining any personal data:
 * `actorId` is omitted, `resourceId` is the erasure request id (never a user id or email), and
 * `metadata` is strictly limited to decision and per-context record counts.
 */
export class ErasureAuditEmitter {
  constructor(private readonly repository: AuditEventRepository) {}

  async emit(input: ErasureAuditInput): Promise<Result<ErasureTombstone, AppendAuditEventError>> {
    const timestamp = input.occurredAt ?? new Date();
    const countsByContext = Object.freeze({ ...input.countsByContext });

    const event = AuditEvent.create({
      actorId: undefined,
      action: ERASURE_ACTION,
      resourceType: ERASURE_RESOURCE_TYPE,
      resourceId: input.requestId,
      organizationId: input.organizationId,
      timestamp,
      metadata: {
        requestId: input.requestId,
        eligibilityDecision: input.eligibilityDecision,
        tombstoneCounts: countsByContext,
        occurredAt: timestamp.toISOString(),
      },
    });

    const appended = await this.repository.append(event);
    if (Result.isErr(appended)) {
      return appended;
    }

    return Result.ok({
      auditEventId: event.id,
      requestId: input.requestId,
      organizationId: input.organizationId,
      timestamp: event.timestamp,
      eligibilityDecision: input.eligibilityDecision,
      countsByContext,
    });
  }

  async findTombstoneByRequestId(
    organizationId: string,
    requestId: string,
  ): Promise<ErasureTombstone | undefined> {
    const page = await this.repository.query(
      {
        organizationId,
        action: ERASURE_ACTION,
        resourceType: ERASURE_RESOURCE_TYPE,
        resourceId: requestId,
      },
      { limit: 1 },
    );

    const event = page.events[0];
    if (event === undefined) {
      return undefined;
    }

    return {
      auditEventId: event.id,
      requestId,
      organizationId: event.organizationId,
      timestamp: event.timestamp,
      eligibilityDecision: event.metadata["eligibilityDecision"] as ErasureEligibilityDecision,
      countsByContext: event.metadata["tombstoneCounts"] as Readonly<Record<string, number>>,
    };
  }
}
