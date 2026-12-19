import type {
  NotificationPreferenceRecord,
  UpsertNotificationPreferenceInput,
} from "../../domain/entities/notification-preference.js";

export interface NotificationPreferenceRepository {
  findByUser(userId: string): Promise<NotificationPreferenceRecord[]>;
  getEffectivePreferences(userId: string): Promise<NotificationPreferenceRecord[]>;
  upsert(input: UpsertNotificationPreferenceInput): Promise<NotificationPreferenceRecord>;
}
