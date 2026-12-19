import type { NotificationTemplateRepository } from "../application/ports/notification-template-repository.js";
import type { NotificationTemplate } from "../domain/entities/notification-template.js";

/** In-memory `NotificationTemplateRepository` for wiring and unit tests. */
export class InMemoryNotificationTemplateRepository implements NotificationTemplateRepository {
  private readonly templates = new Map<string, NotificationTemplate>();

  findByKey(key: string): Promise<NotificationTemplate | undefined> {
    return Promise.resolve(this.templates.get(key));
  }

  findAll(): Promise<NotificationTemplate[]> {
    return Promise.resolve([...this.templates.values()]);
  }

  save(template: NotificationTemplate): Promise<void> {
    this.templates.set(template.key, template);
    return Promise.resolve();
  }

  delete(key: string): Promise<void> {
    this.templates.delete(key);
    return Promise.resolve();
  }
}
