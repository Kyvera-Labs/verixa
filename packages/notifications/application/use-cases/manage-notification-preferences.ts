import { Result, ValidationError } from "@verixa/shared-kernel";

import {
  isNonSuppressibleCategory,
  type NotificationCategory,
  type NotificationPreferenceRecord,
} from "../../domain/entities/notification-preference.js";
import type { NotificationChannel } from "../../domain/entities/notification-template.js";
import type { NotificationPreferenceRepository } from "../ports/notification-preference-repository.js";

export interface PreferenceUpdateItem {
  readonly category: NotificationCategory;
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
}

export class GetNotificationPreferences {
  constructor(private readonly repository: NotificationPreferenceRepository) {}

  async execute(userId: string): Promise<NotificationPreferenceRecord[]> {
    return this.repository.getEffectivePreferences(userId);
  }
}

export class UpdateNotificationPreferences {
  constructor(private readonly repository: NotificationPreferenceRepository) {}

  async execute(params: {
    readonly userId: string;
    readonly updates: readonly PreferenceUpdateItem[];
  }): Promise<Result<NotificationPreferenceRecord[], ValidationError>> {
    for (const item of params.updates) {
      if (isNonSuppressibleCategory(item.category) && !item.enabled) {
        return Result.err(
          new ValidationError(`Notification category "${item.category}" cannot be disabled.`),
        );
      }
    }

    for (const item of params.updates) {
      await this.repository.upsert({
        userId: params.userId,
        category: item.category,
        channel: item.channel,
        enabled: item.enabled,
      });
    }

    const updated = await this.repository.getEffectivePreferences(params.userId);
    return Result.ok(updated);
  }
}
