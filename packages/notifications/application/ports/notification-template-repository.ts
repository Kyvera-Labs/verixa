import type { NotificationTemplate } from "../../domain/entities/notification-template.js";

/**
 * Persistence port for editable notification templates.
 *
 * The compile-time {@link import("../../domain/services/template-registry.js").TemplateRegistry}
 * remains the source of built-in defaults; this port is the seam for deployments that manage
 * template definitions as reference data. Implementations return `undefined` for a missing key,
 * never throw for absence, and make `save`/`delete` idempotent.
 */
export interface NotificationTemplateRepository {
  findByKey(key: string): Promise<NotificationTemplate | undefined>;
  findAll(): Promise<NotificationTemplate[]>;
  save(template: NotificationTemplate): Promise<void>;
  delete(key: string): Promise<void>;
}
