import { randomUUID } from "node:crypto";

import {
  InMemoryNotificationPreferenceRepository,
  PrismaNotificationPreferenceRepository,
  type NotificationPreferenceDelegate,
} from "../persistence/prisma-notification-preference-repository.js";

import { notificationPreferenceRepositoryContract } from "./notification-preference-repository.contract.js";

function createFakePrismaPreferenceDelegate(): NotificationPreferenceDelegate {
  const rows = new Map<
    string,
    {
      id: string;
      userId: string;
      category: string;
      channel: string;
      enabled: boolean;
      updatedAt: Date;
    }
  >();
  return {
    findMany: async ({ where }) => {
      await Promise.resolve();
      return [...rows.values()].filter((r) => r.userId === where.userId);
    },
    upsert: async ({ where, create, update }) => {
      await Promise.resolve();
      const k = `${where.userId_category_channel.userId}:${where.userId_category_channel.category}:${where.userId_category_channel.channel}`;
      const existing = rows.get(k);
      const next = existing
        ? { ...existing, enabled: update.enabled, updatedAt: update.updatedAt }
        : create;
      rows.set(k, next);
      return next;
    },
  };
}

notificationPreferenceRepositoryContract(
  "InMemoryNotificationPreferenceRepository",
  () => new InMemoryNotificationPreferenceRepository(),
);

notificationPreferenceRepositoryContract(
  "PrismaNotificationPreferenceRepository",
  () =>
    new PrismaNotificationPreferenceRepository(createFakePrismaPreferenceDelegate(), () =>
      randomUUID(),
    ),
);
