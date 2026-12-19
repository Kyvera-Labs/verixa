import { randomUUID } from "node:crypto";

import type { NotificationPreferenceRepository } from "../../application/ports/notification-preference-repository.js";
import {
  DEFAULT_CATEGORY_PREFERENCES,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  type NotificationCategory,
  type NotificationPreferenceRecord,
  type UpsertNotificationPreferenceInput,
} from "../../domain/entities/notification-preference.js";
import type { NotificationChannel } from "../../domain/entities/notification-template.js";

interface PrismaPreferenceRow {
  readonly id: string;
  readonly userId: string;
  readonly category: string;
  readonly channel: string;
  readonly enabled: boolean;
  readonly updatedAt: Date;
}

/** Structural delegate matching `prisma.notificationPreference` without leaking Prisma types. */
export interface NotificationPreferenceDelegate {
  findMany(args: { where: { userId: string } }): Promise<PrismaPreferenceRow[]>;
  upsert(args: {
    where: { userId_category_channel: { userId: string; category: string; channel: string } };
    create: {
      id: string;
      userId: string;
      category: string;
      channel: string;
      enabled: boolean;
      updatedAt: Date;
    };
    update: { enabled: boolean; updatedAt: Date };
  }): Promise<PrismaPreferenceRow>;
}

function buildEffectiveList(
  userId: string,
  overrides: readonly NotificationPreferenceRecord[],
): NotificationPreferenceRecord[] {
  const byKey = new Map<string, NotificationPreferenceRecord>();
  for (const item of overrides) {
    byKey.set(`${item.category}:${item.channel}`, item);
  }
  const epoch = new Date(0);
  const result: NotificationPreferenceRecord[] = [];
  for (const category of NOTIFICATION_CATEGORIES) {
    for (const channel of NOTIFICATION_CHANNELS) {
      const stored = byKey.get(`${category}:${channel}`);
      result.push(
        stored ?? {
          userId,
          category,
          channel,
          enabled: DEFAULT_CATEGORY_PREFERENCES[category][channel],
          updatedAt: epoch,
        },
      );
    }
  }
  return result;
}

function toDomain(row: PrismaPreferenceRow): NotificationPreferenceRecord {
  return {
    userId: row.userId,
    category: row.category as NotificationCategory,
    channel: row.channel as NotificationChannel,
    enabled: row.enabled,
    updatedAt: row.updatedAt,
  };
}

export class InMemoryNotificationPreferenceRepository implements NotificationPreferenceRepository {
  private readonly rows = new Map<string, NotificationPreferenceRecord>();

  async findByUser(userId: string): Promise<NotificationPreferenceRecord[]> {
    await Promise.resolve();
    return [...this.rows.values()].filter((r) => r.userId === userId);
  }

  async getEffectivePreferences(userId: string): Promise<NotificationPreferenceRecord[]> {
    const overrides = await this.findByUser(userId);
    return buildEffectiveList(userId, overrides);
  }

  async upsert(input: UpsertNotificationPreferenceInput): Promise<NotificationPreferenceRecord> {
    await Promise.resolve();
    const record: NotificationPreferenceRecord = {
      userId: input.userId,
      category: input.category,
      channel: input.channel,
      enabled: input.enabled,
      updatedAt: input.updatedAt ?? new Date(),
    };
    this.rows.set(`${input.userId}:${input.category}:${input.channel}`, record);
    return record;
  }
}

export class PrismaNotificationPreferenceRepository implements NotificationPreferenceRepository {
  constructor(
    private readonly delegate: NotificationPreferenceDelegate,
    private readonly idGenerator: () => string = () => randomUUID(),
  ) {}

  async findByUser(userId: string): Promise<NotificationPreferenceRecord[]> {
    const rows = await this.delegate.findMany({ where: { userId } });
    return rows.map(toDomain);
  }

  async getEffectivePreferences(userId: string): Promise<NotificationPreferenceRecord[]> {
    const overrides = await this.findByUser(userId);
    return buildEffectiveList(userId, overrides);
  }

  async upsert(input: UpsertNotificationPreferenceInput): Promise<NotificationPreferenceRecord> {
    const now = input.updatedAt ?? new Date();
    const row = await this.delegate.upsert({
      where: {
        userId_category_channel: {
          userId: input.userId,
          category: input.category,
          channel: input.channel,
        },
      },
      create: {
        id: this.idGenerator(),
        userId: input.userId,
        category: input.category,
        channel: input.channel,
        enabled: input.enabled,
        updatedAt: now,
      },
      update: {
        enabled: input.enabled,
        updatedAt: now,
      },
    });
    return toDomain(row);
  }
}
