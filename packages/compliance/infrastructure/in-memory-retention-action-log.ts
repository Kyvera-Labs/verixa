import type {
  RetentionActionKey,
  RetentionActionLog,
  RetentionActionRecord,
} from "../application/ports/retention-enforcement.js";

/** Process-local action log, for tests and single-process development. */
export class InMemoryRetentionActionLog implements RetentionActionLog {
  private readonly entries: RetentionActionRecord[] = [];

  append(record: RetentionActionRecord): Promise<void> {
    this.entries.push(record);
    return Promise.resolve();
  }

  wasCompleted(key: RetentionActionKey): Promise<boolean> {
    return Promise.resolve(
      this.entries.some(
        (entry) =>
          entry.context === key.context &&
          entry.model === key.model &&
          entry.recordId === key.recordId &&
          entry.action === key.action &&
          (entry.outcome === "applied" || entry.outcome === "already-applied"),
      ),
    );
  }

  /** Everything recorded, oldest first. */
  all(): readonly RetentionActionRecord[] {
    return [...this.entries];
  }
}
