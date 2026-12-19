import { NOTIFICATION_CATEGORIES, NOTIFICATION_CHANNELS } from "@verixa/notifications";
import { z } from "zod";

export const notificationCategoryZod = z.enum(NOTIFICATION_CATEGORIES);
export const notificationChannelZod = z.enum(NOTIFICATION_CHANNELS);

export const updateNotificationPreferenceItemZod = z
  .object({
    category: notificationCategoryZod,
    channel: notificationChannelZod,
    enabled: z.boolean(),
  })
  .strict();

export const updateNotificationPreferencesBodyZod = z
  .object({
    preferences: z.array(updateNotificationPreferenceItemZod).min(1),
  })
  .strict();

export type UpdateNotificationPreferencesBody = z.infer<
  typeof updateNotificationPreferencesBodyZod
>;
