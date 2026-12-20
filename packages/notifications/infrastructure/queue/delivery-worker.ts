import { Result } from "@verixa/shared-kernel";

import type { DeadLetterStore } from "../../application/ports/dead-letter-store.js";
import type {
  DeliveryQueuePort,
  DeliveryRetryPolicy,
  NotificationDeliveryFailure,
} from "../../application/ports/delivery-queue.js";
import type { NotificationWorker } from "../../application/ports/notification-runtime.js";
import {
  NotificationTransportError,
  type NotificationError,
  type NotificationSender,
} from "../../application/ports/notification-sender.js";

export interface ExponentialBackoffRetryPolicyOptions {
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly backoffFactor?: number;
  readonly nonRetryableCodes?: readonly string[];
}

const DEFAULT_NON_RETRYABLE_CODES: readonly string[] = [
  "INVALID_RECIPIENT",
  "NOTIFICATION_MALFORMED_PAYLOAD",
];

/**
 * Exponential backoff retry policy used by {@link NotificationDeliveryWorker}.
 * Returns `null` once `maxAttempts` is reached or when an error code is
 * classified as permanently non-retryable.
 */
export class ExponentialBackoffRetryPolicy implements DeliveryRetryPolicy {
  readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly backoffFactor: number;
  private readonly nonRetryableCodes: ReadonlySet<string>;

  constructor(options: ExponentialBackoffRetryPolicyOptions = {}) {
    this.maxAttempts = options.maxAttempts ?? 5;
    this.baseDelayMs = options.baseDelayMs ?? 1_000;
    this.maxDelayMs = options.maxDelayMs ?? 60_000;
    this.backoffFactor = options.backoffFactor ?? 2;
    this.nonRetryableCodes = new Set(options.nonRetryableCodes ?? DEFAULT_NON_RETRYABLE_CODES);

    if (!Number.isInteger(this.maxAttempts) || this.maxAttempts < 1) {
      throw new RangeError("maxAttempts must be a positive integer");
    }
    if (!Number.isFinite(this.baseDelayMs) || this.baseDelayMs < 0) {
      throw new RangeError("baseDelayMs must be a non-negative finite number");
    }
    if (!Number.isFinite(this.maxDelayMs) || this.maxDelayMs < this.baseDelayMs) {
      throw new RangeError("maxDelayMs must be >= baseDelayMs");
    }
    if (!Number.isFinite(this.backoffFactor) || this.backoffFactor < 1) {
      throw new RangeError("backoffFactor must be >= 1");
    }
  }

  nextDelayMs(attempt: number, error: NotificationError): number | null {
    if (this.nonRetryableCodes.has(error.code)) {
      return null;
    }
    if (attempt >= this.maxAttempts) {
      return null;
    }
    const raw = this.baseDelayMs * Math.pow(this.backoffFactor, Math.max(0, attempt - 1));
    return Math.min(this.maxDelayMs, Math.round(raw));
  }
}

export interface DeliveryBatchSummary {
  readonly processed: number;
  readonly delivered: number;
  readonly rescheduled: number;
  readonly deadLettered: number;
}

export interface NotificationDeliveryWorkerOptions {
  readonly queue: DeliveryQueuePort;
  readonly sender: NotificationSender;
  readonly deadLetters: DeadLetterStore;
  readonly retryPolicy?: DeliveryRetryPolicy;
  readonly pollIntervalMs?: number;
  readonly batchSize?: number;
  readonly clock?: () => Date;
}

/**
 * Asynchronous delivery worker that pulls due notifications from
 * {@link DeliveryQueuePort}, dispatches them through {@link NotificationSender},
 * reschedules transient failures according to {@link DeliveryRetryPolicy}, and
 * moves exhausted/permanent failures into {@link DeadLetterStore}.
 */
export class NotificationDeliveryWorker implements NotificationWorker {
  private readonly queue: DeliveryQueuePort;
  private readonly sender: NotificationSender;
  private readonly deadLetters: DeadLetterStore;
  private readonly retryPolicy: DeliveryRetryPolicy;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly clock: () => Date;

  private running = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private inFlight: Promise<void> | undefined;
  private lastError: string | undefined;

  constructor(options: NotificationDeliveryWorkerOptions) {
    this.queue = options.queue;
    this.sender = options.sender;
    this.deadLetters = options.deadLetters;
    this.retryPolicy = options.retryPolicy ?? new ExponentialBackoffRetryPolicy();
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.batchSize = options.batchSize ?? 25;
    this.clock = options.clock ?? (() => new Date());
  }

  /**
   * Pulls and processes up to `batchSize` notifications due at `now`.
   * Items scheduled in the future are untouched until their `nextAttemptAt` arrives.
   */
  async processDue(now: Date = this.clock()): Promise<DeliveryBatchSummary> {
    const due = await this.queue.claimDue(now, this.batchSize);

    let delivered = 0;
    let rescheduled = 0;
    let deadLettered = 0;

    for (const record of due) {
      const attempt = record.attempt + 1;
      const attemptTime = this.clock();

      let failureError: NotificationError | undefined;
      try {
        const result = await this.sender.send(record.notification);
        if (Result.isOk(result)) {
          await this.queue.markDelivered(record.notification.id, result.value, attemptTime);
          delivered += 1;
          continue;
        }
        failureError = result.error;
      } catch (err) {
        failureError = new NotificationTransportError(
          err instanceof Error ? err.message : String(err),
        );
      }

      const failure: NotificationDeliveryFailure = {
        attempt,
        failedAt: attemptTime,
        reason: `${failureError.code}: ${failureError.message}`,
      };

      const retryDelayMs = this.retryPolicy.nextDelayMs(attempt, failureError);
      if (retryDelayMs !== null && attempt < this.retryPolicy.maxAttempts) {
        const nextAttemptAt = new Date(attemptTime.getTime() + retryDelayMs);
        await this.queue.reschedule(record.notification.id, nextAttemptAt, failure);
        rescheduled += 1;
      } else {
        await this.deadLetters.save({
          notification: record.notification,
          failures: [...record.failures, failure],
          exhaustedAt: attemptTime,
        });
        await this.queue.markDeadLettered(record.notification.id, failure, attemptTime);
        deadLettered += 1;
      }
    }

    return {
      processed: due.length,
      delivered,
      rescheduled,
      deadLettered,
    };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastError = undefined;

    this.timer = setInterval(() => {
      if (this.inFlight !== undefined) return;
      this.inFlight = this.processDue()
        .then(() => {
          this.lastError = undefined;
        })
        .catch((err: unknown) => {
          this.lastError = err instanceof Error ? err.message : String(err);
        })
        .finally(() => {
          this.inFlight = undefined;
        });
    }, this.pollIntervalMs);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.inFlight !== undefined) {
      await this.inFlight;
    }
  }

  health(): { readonly running: boolean; readonly lastError?: string } {
    return this.lastError !== undefined
      ? { running: this.running, lastError: this.lastError }
      : { running: this.running };
  }
}
