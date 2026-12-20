import { Result } from "@verixa/shared-kernel";
import { describe, expect, it, vi } from "vitest";

import {
  InvalidRecipientError,
  NotificationTransportError,
  type DeliveryReceipt,
  type NotificationMessage,
  type NotificationSender,
} from "../../application/ports/notification-sender.js";
import { ReplayDeadLetterNotification } from "../../application/use-cases/replay-dead-letter-notification.js";
import { InMemoryDeadLetterStore } from "../persistence/dead-letter-store.js";

import {
  InMemoryDeliveryQueue,
  RedisDeliveryQueue,
  type RedisQueueClient,
} from "./delivery-queue.js";
import { ExponentialBackoffRetryPolicy, NotificationDeliveryWorker } from "./delivery-worker.js";

/**
 * Faithful in-process fake of the Redis commands used by RedisDeliveryQueue
 * (sorted set + hash + atomic claim script) so integration tests exercise the
 * exact Redis serialization, score-range polling, and Lua-eval claim path.
 */
class FakeRedisQueueClient implements RedisQueueClient {
  private readonly hashes = new Map<string, Map<string, string>>();
  private readonly zsets = new Map<string, Map<string, number>>();

  zadd(key: string, score: number | string, member: string): Promise<number> {
    let zset = this.zsets.get(key);
    if (!zset) {
      zset = new Map<string, number>();
      this.zsets.set(key, zset);
    }
    const existed = zset.has(member);
    zset.set(member, Number(score));
    return Promise.resolve(existed ? 0 : 1);
  }

  zrangebyscore(
    key: string,
    min: number | string,
    max: number | string,
    _limitKeyword: "LIMIT",
    offset: number,
    count: number,
  ): Promise<string[]> {
    const zset = this.zsets.get(key);
    if (!zset) return Promise.resolve([]);
    const minScore = min === "-inf" ? -Infinity : Number(min);
    const maxScore = max === "+inf" ? Infinity : Number(max);

    const matching = [...zset.entries()]
      .filter(([, s]) => s >= minScore && s <= maxScore)
      .sort((a, b) => a[1] - b[1])
      .slice(offset, offset + count)
      .map(([member]) => member);

    return Promise.resolve(matching);
  }

  zrem(key: string, ...members: string[]): Promise<number> {
    const zset = this.zsets.get(key);
    if (!zset) return Promise.resolve(0);
    let removed = 0;
    for (const member of members) {
      if (zset.delete(member)) removed += 1;
    }
    return Promise.resolve(removed);
  }

  hset(key: string, field: string, value: string): Promise<number> {
    let hash = this.hashes.get(key);
    if (!hash) {
      hash = new Map<string, string>();
      this.hashes.set(key, hash);
    }
    const existed = hash.has(field);
    hash.set(field, value);
    return Promise.resolve(existed ? 0 : 1);
  }

  hget(key: string, field: string): Promise<string | null> {
    return Promise.resolve(this.hashes.get(key)?.get(field) ?? null);
  }

  async eval(
    _script: string,
    _numkeys: number,
    ...args: Array<string | number>
  ): Promise<string[]> {
    const key = String(args[0]);
    const maxScore = Number(args[1]);
    const limit = Number(args[2]);
    const ids = await this.zrangebyscore(key, "-inf", maxScore, "LIMIT", 0, limit);
    if (ids.length > 0) {
      await this.zrem(key, ...ids);
    }
    return ids;
  }
}

function makeMessage(id: string): NotificationMessage {
  return {
    id,
    recipient: "alice@example.com",
    channel: "email",
    subject: "Security verification",
    body: "Your verification code is 123456.",
  };
}

describe("Notification delivery queue & worker (#211)", () => {
  it("enqueues without invoking the provider on the request path, then delivers and updates status end-to-end (RedisDeliveryQueue)", async () => {
    let nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const clock = () => new Date(nowMs);
    const redis = new FakeRedisQueueClient();
    const queue = new RedisDeliveryQueue(redis, { clock });
    const deadLetters = new InMemoryDeadLetterStore();

    const receipt: DeliveryReceipt = {
      messageId: "provider-msg-1",
      channel: "email",
      deliveredAt: new Date(nowMs + 100),
    };
    const send = vi.fn<NotificationSender["send"]>().mockResolvedValue(Result.ok(receipt));
    const worker = new NotificationDeliveryWorker({
      queue,
      sender: { send },
      deadLetters,
      clock,
    });

    const msg = makeMessage("notif-e2e-1");
    await queue.enqueue(msg);

    // Enqueue must NOT invoke the provider synchronously on the request path
    expect(send).not.toHaveBeenCalled();

    const pendingRecord = await queue.getStatus(msg.id);
    expect(pendingRecord?.status).toBe("pending");
    expect(pendingRecord?.attempt).toBe(0);

    // Worker pulls due notification, dispatches via sender, and persists delivered status + receipt
    nowMs += 100;
    const summary = await worker.processDue();
    expect(summary).toEqual({
      processed: 1,
      delivered: 1,
      rescheduled: 0,
      deadLettered: 0,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(msg);

    const deliveredRecord = await queue.getStatus(msg.id);
    expect(deliveredRecord?.status).toBe("delivered");
    expect(deliveredRecord?.attempt).toBe(1);
    expect(deliveredRecord?.receipt).toEqual(receipt);
  });

  it("processes retries at their scheduled backoff time, never immediately", async () => {
    let nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const clock = () => new Date(nowMs);
    const redis = new FakeRedisQueueClient();
    const queue = new RedisDeliveryQueue(redis, { clock });
    const deadLetters = new InMemoryDeadLetterStore();

    const receipt: DeliveryReceipt = {
      messageId: "provider-msg-retry-ok",
      channel: "email",
      deliveredAt: new Date(nowMs + 3_000),
    };
    const send = vi
      .fn<NotificationSender["send"]>()
      .mockResolvedValueOnce(Result.err(new NotificationTransportError("SMTP 503 busy")))
      .mockResolvedValueOnce(Result.err(new NotificationTransportError("SMTP 503 still busy")))
      .mockResolvedValueOnce(Result.ok(receipt));

    const retryPolicy = new ExponentialBackoffRetryPolicy({
      maxAttempts: 4,
      baseDelayMs: 1_000,
      backoffFactor: 2,
      maxDelayMs: 10_000,
    });

    const worker = new NotificationDeliveryWorker({
      queue,
      sender: { send },
      deadLetters,
      retryPolicy,
      clock,
    });

    const msg = makeMessage("notif-retry-1");
    await queue.enqueue(msg);

    // Attempt 1 fails -> scheduled for t + 1000ms
    const first = await worker.processDue();
    expect(first).toEqual({ processed: 1, delivered: 0, rescheduled: 1, deadLettered: 0 });
    expect((await queue.getStatus(msg.id))?.status).toBe("retrying");

    // Immediately polling at t + 999ms must NOT process the retry early
    nowMs += 999;
    expect(await worker.processDue()).toEqual({
      processed: 0,
      delivered: 0,
      rescheduled: 0,
      deadLettered: 0,
    });
    expect(send).toHaveBeenCalledTimes(1);

    // At t + 1000ms: attempt 2 runs, fails -> scheduled for +2000ms (t + 3000ms)
    nowMs += 1;
    const second = await worker.processDue();
    expect(second).toEqual({ processed: 1, delivered: 0, rescheduled: 1, deadLettered: 0 });
    expect(send).toHaveBeenCalledTimes(2);

    // At t + 2999ms: still not due
    nowMs += 1_999;
    expect((await worker.processDue()).processed).toBe(0);

    // At t + 3000ms: attempt 3 runs and succeeds
    nowMs += 1;
    const third = await worker.processDue();
    expect(third).toEqual({ processed: 1, delivered: 1, rescheduled: 0, deadLettered: 0 });
    expect(send).toHaveBeenCalledTimes(3);

    const finalRecord = await queue.getStatus(msg.id);
    expect(finalRecord?.status).toBe("delivered");
    expect(finalRecord?.failures).toHaveLength(2);
    expect(finalRecord?.receipt).toEqual(receipt);
  });

  it("moves exhausted deliveries to DeadLetterStore and supports replay back through the queue", async () => {
    let nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const clock = () => new Date(nowMs);
    const queue = new InMemoryDeliveryQueue({ clock });
    const deadLetters = new InMemoryDeadLetterStore();

    const send = vi
      .fn<NotificationSender["send"]>()
      .mockResolvedValueOnce(Result.err(new NotificationTransportError("down #1")))
      .mockResolvedValueOnce(Result.err(new NotificationTransportError("down #2")))
      .mockResolvedValueOnce(
        Result.ok({
          messageId: "replayed-ok",
          channel: "email",
          deliveredAt: new Date(nowMs + 5_000),
        }),
      );

    const worker = new NotificationDeliveryWorker({
      queue,
      sender: { send },
      deadLetters,
      retryPolicy: new ExponentialBackoffRetryPolicy({
        maxAttempts: 2,
        baseDelayMs: 500,
        maxDelayMs: 5_000,
      }),
      clock,
    });

    const msg = makeMessage("notif-dlq-1");
    await queue.enqueue(msg);

    // Attempt 1 -> reschedule
    await worker.processDue();
    // Attempt 2 -> exhausted -> dead-lettered
    nowMs += 500;
    const exhaustedBatch = await worker.processDue();
    expect(exhaustedBatch).toEqual({ processed: 1, delivered: 0, rescheduled: 0, deadLettered: 1 });

    expect((await queue.getStatus(msg.id))?.status).toBe("dead_letter");
    const dlqEntry = await deadLetters.find(msg.id);
    expect(dlqEntry?.failures).toHaveLength(2);

    // Replay through ReplayDeadLetterNotification and deliver cleanly
    const replay = new ReplayDeadLetterNotification(deadLetters, queue);
    const replayResult = await replay.execute(msg.id);
    expect(Result.isOk(replayResult)).toBe(true);
    expect(await deadLetters.find(msg.id)).toBeUndefined();

    const afterReplay = await worker.processDue();
    expect(afterReplay.delivered).toBe(1);
    expect((await queue.getStatus(msg.id))?.status).toBe("delivered");
  });

  it("dead-letters non-retryable errors immediately on attempt 1 without scheduling retries", async () => {
    const now = new Date(Date.UTC(2026, 11, 20, 12, 0, 0));
    const queue = new InMemoryDeliveryQueue({ clock: () => now });
    const deadLetters = new InMemoryDeadLetterStore();
    const send = vi
      .fn<NotificationSender["send"]>()
      .mockResolvedValue(Result.err(new InvalidRecipientError("malformed email")));

    const worker = new NotificationDeliveryWorker({
      queue,
      sender: { send },
      deadLetters,
      clock: () => now,
    });

    const msg = makeMessage("notif-perm-fail");
    await queue.enqueue(msg);

    const summary = await worker.processDue();
    expect(summary).toEqual({ processed: 1, delivered: 0, rescheduled: 0, deadLettered: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    expect((await queue.getStatus(msg.id))?.status).toBe("dead_letter");
    expect((await deadLetters.find(msg.id))?.failures).toHaveLength(1);
  });

  it("supports NotificationWorker start/health/stop lifecycle with graceful drain", async () => {
    vi.useFakeTimers();
    try {
      const queue = new InMemoryDeliveryQueue();
      const deadLetters = new InMemoryDeadLetterStore();
      let releaseSend!: () => void;
      const send = vi.fn<NotificationSender["send"]>(
        () =>
          new Promise((resolve) => {
            releaseSend = () =>
              resolve(
                Result.ok({
                  messageId: "drained-1",
                  channel: "email",
                  deliveredAt: new Date(),
                }),
              );
          }),
      );

      const worker = new NotificationDeliveryWorker({
        queue,
        sender: { send },
        deadLetters,
        pollIntervalMs: 50,
      });

      expect(worker.health()).toEqual({ running: false });
      await queue.enqueue(makeMessage("notif-drain-1"));

      worker.start();
      expect(worker.health()).toEqual({ running: true });

      // Trigger first poll tick; send() is now in flight
      await vi.advanceTimersByTimeAsync(50);
      expect(send).toHaveBeenCalledTimes(1);

      let stopped = false;
      const stopPromise = worker.stop().then(() => {
        stopped = true;
      });
      await Promise.resolve();
      // stop() waits for the in-flight send to drain
      expect(stopped).toBe(false);

      releaseSend();
      await stopPromise;
      expect(stopped).toBe(true);
      expect(worker.health()).toEqual({ running: false });
      expect((await queue.getStatus("notif-drain-1"))?.status).toBe("delivered");
    } finally {
      vi.useRealTimers();
    }
  });
});
