export type AbuseAuditAction =
  | "rate_limiting.limit_exceeded"
  | "rate_limiting.captcha_challenged"
  | "rate_limiting.anomaly_flagged";

export interface AbuseAuditRecordCommand {
  readonly action: AbuseAuditAction;
  readonly actorId?: string | undefined;
  readonly subjectId?: string | undefined;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly occurredAt?: Date | undefined;
}

/**
 * Structural port matching `@verixa/audit`'s `AuditRecorder` (`RecordAuditEvent`),
 * allowing `@verixa/rate-limiting` to emit durable, hash-chained audit events
 * without coupling directly to audit persistence internals.
 */
export interface AbuseAuditRecorderPort {
  execute(command: AbuseAuditRecordCommand): Promise<unknown>;
}

export interface RateLimitExceededEvent {
  readonly type: "RateLimitExceeded";
  readonly actorIp?: string | undefined;
  readonly accountId?: string | undefined;
  readonly route: string;
  readonly strategy: string;
  readonly limit?: number | undefined;
  readonly remaining?: number | undefined;
  readonly retryAfterSeconds?: number | undefined;
  readonly occurredAt?: Date | undefined;
}

export interface CaptchaChallengeIssuedEvent {
  readonly type: "CaptchaChallengeIssued";
  readonly actorIp?: string | undefined;
  readonly accountId?: string | undefined;
  readonly route: string;
  readonly detector: string;
  readonly reason: string;
  readonly occurredAt?: Date | undefined;
}

export interface AnomalyFlaggedEvent {
  readonly type: "AnomalyFlagged";
  readonly actorIp?: string | undefined;
  readonly accountId?: string | undefined;
  readonly route: string;
  readonly detector: string;
  readonly flagType: string;
  readonly severity?: string | undefined;
  readonly detail?: string | undefined;
  readonly occurredAt?: Date | undefined;
}

export type AbuseAuditEvent =
  RateLimitExceededEvent | CaptchaChallengeIssuedEvent | AnomalyFlaggedEvent;

function resolveActorId(actorIp?: string, accountId?: string): string {
  if (accountId && actorIp) return `${accountId} (${actorIp})`;
  return accountId ?? actorIp ?? "anonymous";
}

function toRecordCommand(event: AbuseAuditEvent): AbuseAuditRecordCommand {
  const actorId = resolveActorId(event.actorIp, event.accountId);
  const baseMetadata: Record<string, string> = {
    eventType: event.type,
    route: event.route,
    ...(event.actorIp !== undefined ? { actorIp: event.actorIp } : {}),
    ...(event.accountId !== undefined ? { accountId: event.accountId } : {}),
  };

  switch (event.type) {
    case "RateLimitExceeded":
      return {
        action: "rate_limiting.limit_exceeded",
        actorId,
        subjectId: event.route,
        occurredAt: event.occurredAt,
        metadata: {
          ...baseMetadata,
          detector: event.strategy,
          ...(event.limit !== undefined ? { limit: String(event.limit) } : {}),
          ...(event.remaining !== undefined ? { remaining: String(event.remaining) } : {}),
          ...(event.retryAfterSeconds !== undefined
            ? { retryAfterSeconds: String(event.retryAfterSeconds) }
            : {}),
        },
      };
    case "CaptchaChallengeIssued":
      return {
        action: "rate_limiting.captcha_challenged",
        actorId,
        subjectId: event.route,
        occurredAt: event.occurredAt,
        metadata: {
          ...baseMetadata,
          detector: event.detector,
          reason: event.reason,
        },
      };
    case "AnomalyFlagged":
      return {
        action: "rate_limiting.anomaly_flagged",
        actorId,
        subjectId: event.route,
        occurredAt: event.occurredAt,
        metadata: {
          ...baseMetadata,
          detector: event.detector,
          flagType: event.flagType,
          ...(event.severity !== undefined ? { severity: event.severity } : {}),
          ...(event.detail !== undefined ? { detail: event.detail } : {}),
        },
      };
  }
}

/**
 * Emits Phase 15 abuse signals (`RateLimitExceeded`, `CaptchaChallengeIssued`,
 * `AnomalyFlagged`) into Phase 10's append-only audit log via its ingestion port.
 */
export class AbuseAuditEmitter {
  readonly #recorder: AbuseAuditRecorderPort;

  constructor(recorder: AbuseAuditRecorderPort) {
    this.#recorder = recorder;
  }

  async emit(event: AbuseAuditEvent): Promise<unknown> {
    return this.#recorder.execute(toRecordCommand(event));
  }
}
