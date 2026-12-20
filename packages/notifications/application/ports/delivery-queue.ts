import type {
  DeliveryReceipt,
  NotificationError,
  NotificationMessage,
} from "./notification-sender.js";

/** A notification that has failed one delivery attempt. */
export interface NotificationDeliveryFailure {
  readonly attempt: number;
  readonly failedAt: Date;
  readonly reason: string;
}

/** Lifecycle status of a queued outbound notification. */
export type DeliveryStatus = "pending" | "retrying" | "delivered" | "dead_letter";

/** Durable queue record tracked across enqueue, retries, delivery, and dead-lettering. */
export interface QueuedNotificationRecord {
  readonly notification: NotificationMessage;
  readonly status: DeliveryStatus;
  readonly attempt: number;
  readonly nextAttemptAt: Date;
  readonly enqueuedAt: Date;
  readonly updatedAt: Date;
  readonly failures: readonly NotificationDeliveryFailure[];
  readonly receipt?: DeliveryReceipt | undefined;
}

/** Retry scheduling policy consulted by the delivery worker on failed attempts. */
export interface DeliveryRetryPolicy {
  readonly maxAttempts: number;
  /**
   * Returns the delay in milliseconds before the next attempt, or `null` when
   * the notification should not be retried (exhausted or non-retryable).
   */
  nextDelayMs(attempt: number, error: NotificationError): number | null;
}

/** The queue boundary shared by delivery and dead-letter replay. */
export interface NotificationDeliveryQueue {
  enqueue(message: NotificationMessage, runAt?: Date): Promise<void>;
}

/** Full durable queue boundary used by the asynchronous delivery worker. */
export interface DeliveryQueuePort extends NotificationDeliveryQueue {
  /** Atomically claims up to `limit` items whose `nextAttemptAt <= now`. */
  claimDue(now: Date, limit: number): Promise<readonly QueuedNotificationRecord[]>;
  /** Marks a claimed notification as delivered with its provider receipt. */
  markDelivered(
    notificationId: string,
    receipt: DeliveryReceipt,
    deliveredAt: Date,
  ): Promise<QueuedNotificationRecord | undefined>;
  /** Records a failure and reschedules the notification for `nextAttemptAt`. */
  reschedule(
    notificationId: string,
    nextAttemptAt: Date,
    failure: NotificationDeliveryFailure,
  ): Promise<QueuedNotificationRecord | undefined>;
  /** Records the terminal failure and marks the notification as dead-lettered. */
  markDeadLettered(
    notificationId: string,
    failure: NotificationDeliveryFailure,
    exhaustedAt: Date,
  ): Promise<QueuedNotificationRecord | undefined>;
  /** Inspects the current persisted state of a queued notification. */
  getStatus(notificationId: string): Promise<QueuedNotificationRecord | undefined>;
}
