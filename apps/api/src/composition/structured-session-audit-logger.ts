import type { Logger } from "@verixa/observability";
import type { SessionAuditLogger } from "@verixa/sessions";

/** Writes session lifecycle events to the structured log stream instead of process memory. */
export class StructuredSessionAuditLogger implements SessionAuditLogger {
  constructor(private readonly logger: Pick<Logger, "info">) {}

  record(action: string, actorId: string, metadata?: Record<string, string>): Promise<void> {
    this.logger.info({ sessionAction: action, actorId, metadata: metadata ?? {} }, "session audit");
    return Promise.resolve();
  }
}
