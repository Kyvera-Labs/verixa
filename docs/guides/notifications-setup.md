# Notifications setup

Notification delivery is intentionally split into a queue boundary and a
delivery adapter. A worker can retry transient failures without making the
request that triggered a notification wait for an external provider.

## Delivery queue and worker

Outbound notifications are decoupled from the triggering request path via `RedisDeliveryQueue` (or `InMemoryDeliveryQueue` for tests) and `NotificationDeliveryWorker`:

1. **Fast enqueue (`DeliveryQueuePort.enqueue`)**: writes the notification record into a Redis hash (`<prefix>:records`) and schedules its due epoch timestamp in a Redis sorted set (`<prefix>:schedule`). No network call to the email/SMS/webhook provider occurs on the request path.
2. **Scheduled polling (`NotificationDeliveryWorker`)**: implements `NotificationWorker` (`start()`, `stop()`, `health()`). On each tick, it atomically claims items whose `nextAttemptAt <= now` and invokes `NotificationSender.send`.
3. **Scheduled retries (`ExponentialBackoffRetryPolicy`)**: transient failures (`NotificationTransportError`, `NotificationTimeoutError`) are rescheduled into the sorted set at `now + delayMs` (`baseDelayMs * backoffFactor^(attempt - 1)`, capped at `maxDelayMs`), so retries run at their scheduled time rather than immediately.
4. **Status tracking and dead-lettering**:
   - Successful deliveries update the record status to `delivered` and store the `DeliveryReceipt`.
   - Exhausted retries or permanent errors (`INVALID_RECIPIENT`, `NOTIFICATION_MALFORMED_PAYLOAD`) persist the full failure history into `DeadLetterStore` and transition the queue status to `dead_letter`.

## Dead letters

When the delivery worker exhausts its retry policy, it should save the original
`NotificationMessage` together with every failed attempt in a `DeadLetterStore`.
The failure history is operational data: it explains whether the provider
timed out, rejected the recipient, or returned an upstream error.

`ReplayDeadLetterNotification` sends the original message back through the
normal `NotificationDeliveryQueue`. It deletes the dead-letter record only
after enqueue succeeds. That ordering is deliberate: a queue outage must not
turn an operator's replay into permanent data loss. The in-memory store is
provided for tests; production deployments should supply durable persistence.

## Notification preferences

Per-user notification preferences are persisted in the `notification_preferences` table via `PrismaNotificationPreferenceRepository` (`@verixa/notifications`).

- **Categories:** `security`, `account`, `billing`, `product`, `marketing`
- **Channels:** `email`, `sms`, `webhook`
- **Non-suppressible categories:** `security` cannot be disabled; attempts to set `enabled: false` on a non-suppressible category are rejected by `UpdateNotificationPreferences` with a `ValidationError` (mapped to HTTP `400 VALIDATION_ERROR`).
- **API endpoints:**
  - `GET /me/notification-preferences` returns the caller's effective preferences (falling back to defaults when no override is stored).
  - `PUT /me/notification-preferences` validates and persists preference updates for the authenticated user (`x-user-id`).
