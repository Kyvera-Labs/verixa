import type { SubjectDataSource, SubjectRequestAuditLog } from "../ports/subject-data-source.js";

export interface SubjectExport {
  readonly organizationId: string;
  readonly subjectId: string;
  readonly generatedAt: string;
  readonly sections: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;
}

export interface ErasureOutcome {
  readonly context: string;
  readonly status: "erased" | "retained";
  readonly affected: number;
}

/**
 * Data-subject access/erasure handling (GDPR Art. 15/17/20 shape), driven
 * under a `data-subject-request` compliance case. Aggregation goes through
 * each context's {@link SubjectDataSource} read port; erasure routes through
 * each context's own hook, never a raw delete from governance. Generating an
 * export is itself audited — who exported whose data is compliance evidence.
 */
export class ComplianceExportService {
  readonly #sources: readonly SubjectDataSource[];
  readonly #audit: SubjectRequestAuditLog;

  constructor(deps: { sources: readonly SubjectDataSource[]; audit: SubjectRequestAuditLog }) {
    this.#sources = deps.sources;
    this.#audit = deps.audit;
  }

  async exportSubjectData(params: {
    organizationId: string;
    subjectId: string;
    actorId: string;
    now?: Date;
  }): Promise<SubjectExport> {
    const sections: Record<string, readonly Readonly<Record<string, unknown>>[]> = {};
    for (const source of this.#sources) {
      sections[source.context] = await source.collect({
        organizationId: params.organizationId,
        subjectId: params.subjectId,
      });
    }
    const now = params.now ?? new Date();
    await this.#audit.record({
      organizationId: params.organizationId,
      subjectId: params.subjectId,
      actorId: params.actorId,
      action: "export_generated",
      contexts: this.#sources.map((s) => s.context),
      occurredAt: now,
    });
    return {
      organizationId: params.organizationId,
      subjectId: params.subjectId,
      generatedAt: now.toISOString(),
      sections,
    };
  }

  /** Flat CSV: one row per record, `context` first, union of record keys. */
  renderCsv(subjectExport: SubjectExport): string {
    const rows: { context: string; record: Readonly<Record<string, unknown>> }[] = [];
    const keys = new Set<string>();
    for (const [context, records] of Object.entries(subjectExport.sections)) {
      for (const record of records) {
        rows.push({ context, record });
        for (const key of Object.keys(record)) keys.add(key);
      }
    }
    const columns = ["context", ...[...keys].sort()];
    const escape = (value: unknown): string => {
      const text =
        value === undefined || value === null
          ? ""
          : typeof value === "object"
            ? JSON.stringify(value)
            : typeof value === "string"
              ? value
              : JSON.stringify(value);
      return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    };
    const lines = [columns.join(",")];
    for (const { context, record } of rows) {
      lines.push(columns.map((c) => escape(c === "context" ? context : record[c])).join(","));
    }
    return `${lines.join("\n")}\n`;
  }

  async eraseSubjectData(params: {
    organizationId: string;
    subjectId: string;
    actorId: string;
    now?: Date;
  }): Promise<readonly ErasureOutcome[]> {
    const outcomes: ErasureOutcome[] = [];
    for (const source of this.#sources) {
      if (source.erase === undefined) {
        // Append-only contexts (audit references) are retained by design.
        outcomes.push({ context: source.context, status: "retained", affected: 0 });
        continue;
      }
      const { affected } = await source.erase({
        organizationId: params.organizationId,
        subjectId: params.subjectId,
      });
      outcomes.push({ context: source.context, status: "erased", affected });
    }
    await this.#audit.record({
      organizationId: params.organizationId,
      subjectId: params.subjectId,
      actorId: params.actorId,
      action: "erasure_completed",
      contexts: outcomes.map((o) => o.context),
      occurredAt: params.now ?? new Date(),
    });
    return outcomes;
  }
}
