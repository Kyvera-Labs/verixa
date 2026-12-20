import { type NotificationChannel } from "./notification-template.js";

export type NotificationCategory = "security" | "account" | "billing" | "product" | "marketing";

export const NOTIFICATION_CATEGORIES: readonly NotificationCategory[] = [
  "security",
  "account",
  "billing",
  "product",
  "marketing",
];

export const NOTIFICATION_CHANNELS: readonly NotificationChannel[] = ["email", "sms", "webhook"];

/** Security notifications cannot be suppressed by user preference. */
export const NON_SUPPRESSIBLE_CATEGORIES: ReadonlySet<NotificationCategory> = new Set(["security"]);

export const DEFAULT_CATEGORY_PREFERENCES: Record<
  NotificationCategory,
  Record<NotificationChannel, boolean>
> = {
  security: { email: true, sms: false, webhook: false },
  account: { email: true, sms: false, webhook: false },
  billing: { email: true, sms: false, webhook: false },
  product: { email: true, sms: false, webhook: false },
  marketing: { email: false, sms: false, webhook: false },
};

export interface NotificationPreferenceRecord {
  readonly userId: string;
  readonly category: NotificationCategory;
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
  readonly updatedAt: Date;
}

export interface UpsertNotificationPreferenceInput {
  readonly userId: string;
  readonly category: NotificationCategory;
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
  readonly updatedAt?: Date;
}

export function isNonSuppressibleCategory(category: NotificationCategory): boolean {
  return NON_SUPPRESSIBLE_CATEGORIES.has(category);
}
