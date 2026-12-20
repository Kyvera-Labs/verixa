import type {
  DeliveryQueuePort,
  DeliveryStatus,
  NotificationDeliveryFailure,
  QueuedNotificationRecord,
} from "../../application/ports/delivery-queue.js";
import type {
  DeliveryReceipt,
  NotificationMessage,
} from "../../application/ports/notification-sender.js";

/**
 * Minimal Redis client subset required by {@link RedisDeliveryQueue}.
 * Compatible with `ioredis` clients provided by the host application (Issue 046).
 */
export interface RedisQueueClient {
  zadd(key: string, score: number | string, member: string): Promise<number | string>;
  zrangebyscore(
    key: string,
    min: number | string,
    max: number | string,
    limitKeyword: "LIMIT",
    offset: number,
    count: number,
  ): Promise<string[]>;
  zrem(key: string, ...members: string[]): Promise<number>;
  hset(key: string, field: string, value: string): Promise<number>;
  hget(key: string, field: string): Promise<string | null>;
  eval?(script: string, numkeys: number, ...args: Array<string | number>): Promise<unknown>;
}

export interface RedisDeliveryQueueOptions {
  readonly keyPrefix?: string;
  readonly clock?: () => Date;
}

interface SerializedFailure {
  readonly attempt: number;
  readonly failedAt: string;
  readonly reason: string;
}

interface SerializedReceipt {
  readonly messageId: string;
  readonly channel: "email" | "sms" | "webhook";
  readonly deliveredAt: string;
}

interface SerializedRecord {
  readonly notification: NotificationMessage;
  readonly status: DeliveryStatus;
  readonly attempt: number;
  readonly nextAttemptAt: string;
  readonly enqueuedAt: string;
  readonly updatedAt: string;
  readonly failures: readonly SerializedFailure[];
  readonly receipt?: SerializedReceipt | undefined;
}

const CLAIM_DUE_LUA = `
local ids = redis.call("ZRANGEBYSCORE", KEYS[1], "-inf", ARGV[1], "LIMIT", 0, tonumber(ARGV[2]))
if #ids == 0 then
  return {}
end
redis.call("ZREM", KEYS[1], unpack(ids))
return ids
`;

function serializeRecord(record: QueuedNotificationRecord): string {
  const payload: SerializedRecord = {
    notification: record.notification,
    status: record.status,
    attempt: record.attempt,
    nextAttemptAt: record.nextAttemptAt.toISOString(),
    enqueuedAt: record.enqueuedAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    failures: record.failures.map((f) => ({
      attempt: f.attempt,
      failedAt: f.failedAt.toISOString(),
      reason: f.reason,
    })),
    ...(record.receipt !== undefined
      ? {
          receipt: {
            messageId: record.receipt.messageId,
            channel: record.receipt.channel,
            deliveredAt: record.receipt.deliveredAt.toISOString(),
          },
        }
      : {}),
  };
  return JSON.stringify(payload);
}

function deserializeRecord(raw: string): QueuedNotificationRecord {
  const parsed = JSON.parse(raw) as SerializedRecord;
  return Object.freeze({
    notification: Object.freeze({ ...parsed.notification }),
    status: parsed.status,
    attempt: parsed.attempt,
    nextAttemptAt: new Date(parsed.nextAttemptAt),
    enqueuedAt: new Date(parsed.enqueuedAt),
    updatedAt: new Date(parsed.updatedAt),
    failures: Object.freeze(
      parsed.failures.map((f) =>
        Object.freeze({
          attempt: f.attempt,
          failedAt: new Date(f.failedAt),
          reason: f.reason,
        }),
      ),
    ),
    ...(parsed.receipt !== undefined
      ? {
          receipt: Object.freeze({
            messageId: parsed.receipt.messageId,
            channel: parsed.receipt.channel,
            deliveredAt: new Date(parsed.receipt.deliveredAt),
          }),
        }
      : {}),
  });
}

/**
 * Durable Redis-backed outbound notification queue.
 *
 * Uses a sorted set (`<prefix>:schedule`) scored by epoch ms for due-time
 * polling and a hash (`<prefix>:records`) storing full delivery state so
 * enqueueing is O(log N) and never touches an external notification provider
 * on the triggering request path.
 */
export class RedisDeliveryQueue implements DeliveryQueuePort {
  private readonly scheduleKey: string;
  private readonly recordsKey: string;
  private readonly clock: () => Date;

  constructor(
    private readonly redis: RedisQueueClient,
    options: RedisDeliveryQueueOptions = {},
  ) {
    const prefix = options.keyPrefix ?? "verixa:notifications:delivery";
    this.scheduleKey = `${prefix}:schedule`;
    this.recordsKey = `${prefix}:records`;
    this.clock = options.clock ?? (() => new Date());
  }

  async enqueue(message: NotificationMessage, runAt?: Date): Promise<void> {
    const now = this.clock();
    const scheduledAt = runAt ?? now;
    const record: QueuedNotificationRecord = {
      notification: { ...message },
      status: "pending",
      attempt: 0,
      nextAttemptAt: scheduledAt,
      enqueuedAt: now,
      updatedAt: now,
      failures: [],
    };

    await this.redis.hset(this.recordsKey, message.id, serializeRecord(record));
    await this.redis.zadd(this.scheduleKey, scheduledAt.getTime(), message.id);
  }

  async claimDue(now: Date, limit: number): Promise<readonly QueuedNotificationRecord[]> {
    if (limit <= 0) return [];
    const maxScore = now.getTime();

    let dueIds: string[];
    if (typeof this.redis.eval === "function") {
      const result = await this.redis.eval(CLAIM_DUE_LUA, 1, this.scheduleKey, maxScore, limit);
      dueIds = Array.isArray(result) ? result.map(String) : [];
    } else {
      dueIds = await this.redis.zrangebyscore(
        this.scheduleKey,
        "-inf",
        maxScore,
        "LIMIT",
        0,
        limit,
      );
      if (dueIds.length > 0) {
        await this.redis.zrem(this.scheduleKey, ...dueIds);
      }
    }

    const claimed: QueuedNotificationRecord[] = [];
    for (const id of dueIds) {
      const raw = await this.redis.hget(this.recordsKey, id);
      if (raw !== null) {
        claimed.push(deserializeRecord(raw));
      }
    }
    return claimed;
  }

  async markDelivered(
    notificationId: string,
    receipt: DeliveryReceipt,
    deliveredAt: Date,
  ): Promise<QueuedNotificationRecord | undefined> {
    const existing = await this.getStatus(notificationId);
    if (!existing) return undefined;

    const updated: QueuedNotificationRecord = {
      ...existing,
      status: "delivered",
      attempt: existing.attempt + 1,
      updatedAt: deliveredAt,
      receipt,
    };
    await this.redis.hset(this.recordsKey, notificationId, serializeRecord(updated));
    await this.redis.zrem(this.scheduleKey, notificationId);
    return updated;
  }

  async reschedule(
    notificationId: string,
    nextAttemptAt: Date,
    failure: NotificationDeliveryFailure,
  ): Promise<QueuedNotificationRecord | undefined> {
    const existing = await this.getStatus(notificationId);
    if (!existing) return undefined;

    const updated: QueuedNotificationRecord = {
      ...existing,
      status: "retrying",
      attempt: failure.attempt,
      nextAttemptAt,
      updatedAt: failure.failedAt,
      failures: [...existing.failures, failure],
    };
    await this.redis.hset(this.recordsKey, notificationId, serializeRecord(updated));
    await this.redis.zadd(this.scheduleKey, nextAttemptAt.getTime(), notificationId);
    return updated;
  }

  async markDeadLettered(
    notificationId: string,
    failure: NotificationDeliveryFailure,
    exhaustedAt: Date,
  ): Promise<QueuedNotificationRecord | undefined> {
    const existing = await this.getStatus(notificationId);
    if (!existing) return undefined;

    const updated: QueuedNotificationRecord = {
      ...existing,
      status: "dead_letter",
      attempt: failure.attempt,
      updatedAt: exhaustedAt,
      failures: [...existing.failures, failure],
    };
    await this.redis.hset(this.recordsKey, notificationId, serializeRecord(updated));
    await this.redis.zrem(this.scheduleKey, notificationId);
    return updated;
  }

  async getStatus(notificationId: string): Promise<QueuedNotificationRecord | undefined> {
    const raw = await this.redis.hget(this.recordsKey, notificationId);
    return raw !== null ? deserializeRecord(raw) : undefined;
  }
}

/**
 * Deterministic in-memory delivery queue implementing the exact same due-time
 * semantics as {@link RedisDeliveryQueue} for fast unit tests and local runs.
 */
export class InMemoryDeliveryQueue implements DeliveryQueuePort {
  private readonly records = new Map<string, QueuedNotificationRecord>();
  private readonly schedule = new Map<string, number>();
  private readonly clock: () => Date;

  constructor(options: { readonly clock?: () => Date } = {}) {
    this.clock = options.clock ?? (() => new Date());
  }

  enqueue(message: NotificationMessage, runAt?: Date): Promise<void> {
    const now = this.clock();
    const scheduledAt = runAt ?? now;
    const record: QueuedNotificationRecord = Object.freeze({
      notification: Object.freeze({ ...message }),
      status: "pending",
      attempt: 0,
      nextAttemptAt: scheduledAt,
      enqueuedAt: now,
      updatedAt: now,
      failures: Object.freeze([]),
    });
    this.records.set(message.id, record);
    this.schedule.set(message.id, scheduledAt.getTime());
    return Promise.resolve();
  }

  claimDue(now: Date, limit: number): Promise<readonly QueuedNotificationRecord[]> {
    if (limit <= 0) return Promise.resolve([]);
    const cutoff = now.getTime();

    const dueEntries = [...this.schedule.entries()]
      .filter(([, score]) => score <= cutoff)
      .sort((a, b) => a[1] - b[1])
      .slice(0, limit);

    const claimed: QueuedNotificationRecord[] = [];
    for (const [id] of dueEntries) {
      this.schedule.delete(id);
      const record = this.records.get(id);
      if (record) {
        claimed.push(record);
      }
    }
    return Promise.resolve(claimed);
  }

  markDelivered(
    notificationId: string,
    receipt: DeliveryReceipt,
    deliveredAt: Date,
  ): Promise<QueuedNotificationRecord | undefined> {
    const existing = this.records.get(notificationId);
    if (!existing) return Promise.resolve(undefined);

    const updated: QueuedNotificationRecord = Object.freeze({
      ...existing,
      status: "delivered",
      attempt: existing.attempt + 1,
      updatedAt: deliveredAt,
      receipt: Object.freeze({ ...receipt }),
    });
    this.records.set(notificationId, updated);
    this.schedule.delete(notificationId);
    return Promise.resolve(updated);
  }

  reschedule(
    notificationId: string,
    nextAttemptAt: Date,
    failure: NotificationDeliveryFailure,
  ): Promise<QueuedNotificationRecord | undefined> {
    const existing = this.records.get(notificationId);
    if (!existing) return Promise.resolve(undefined);

    const updated: QueuedNotificationRecord = Object.freeze({
      ...existing,
      status: "retrying",
      attempt: failure.attempt,
      nextAttemptAt,
      updatedAt: failure.failedAt,
      failures: Object.freeze([...existing.failures, Object.freeze({ ...failure })]),
    });
    this.records.set(notificationId, updated);
    this.schedule.set(notificationId, nextAttemptAt.getTime());
    return Promise.resolve(updated);
  }

  markDeadLettered(
    notificationId: string,
    failure: NotificationDeliveryFailure,
    exhaustedAt: Date,
  ): Promise<QueuedNotificationRecord | undefined> {
    const existing = this.records.get(notificationId);
    if (!existing) return Promise.resolve(undefined);

    const updated: QueuedNotificationRecord = Object.freeze({
      ...existing,
      status: "dead_letter",
      attempt: failure.attempt,
      updatedAt: exhaustedAt,
      failures: Object.freeze([...existing.failures, Object.freeze({ ...failure })]),
    });
    this.records.set(notificationId, updated);
    this.schedule.delete(notificationId);
    return Promise.resolve(updated);
  }

  getStatus(notificationId: string): Promise<QueuedNotificationRecord | undefined> {
    return Promise.resolve(this.records.get(notificationId));
  }
}
