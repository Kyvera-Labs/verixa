/**
 * One bounded context's contribution to a data-subject request. Governance
 * aggregates through these ports only — it never queries another context's
 * tables, so each context keeps owning its schema and its deletion rules.
 */
export interface SubjectDataSource {
  /** Context name used as the export section key, e.g. `identity`. */
  readonly context: string;
  /** Everything this context holds about the subject, as plain records. */
  collect(params: {
    organizationId: string;
    subjectId: string;
  }): Promise<readonly Readonly<Record<string, unknown>>[]>;
  /**
   * The context's own erasure/anonymization hook. Optional: contexts whose
   * records are append-only (audit) omit it and are reported as retained.
   * Must be idempotent — erasure may be retried after a partial failure.
   */
  erase?(params: { organizationId: string; subjectId: string }): Promise<{ affected: number }>;
}

/** Audit sink: export generation and erasure are themselves recorded. */
export interface SubjectRequestAuditLog {
  record(entry: {
    organizationId: string;
    subjectId: string;
    actorId: string;
    action: "export_generated" | "erasure_completed";
    contexts: readonly string[];
    occurredAt: Date;
  }): Promise<void>;
}
