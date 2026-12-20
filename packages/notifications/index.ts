// Public surface of @verixa/notifications. Curating it (and deciding whether
// the registry stays internal) is still to be done.

export {
  NotificationTemplate,
  type NotificationChannel,
  type NotificationTemplateDefinition,
} from "./domain/entities/notification-template.js";
export { TemplateRegistry } from "./domain/services/template-registry.js";
export {
  InMemoryNotificationDispatcher,
  NotificationService,
  type NotificationDispatcher,
  type NotificationReceipt,
  type SendNotificationInput,
} from "./src/index.js";

export {
  NotificationError,
  InvalidRecipientError,
  NotificationTimeoutError,
  MalformedNotificationPayloadError,
  NotificationTransportError,
  type NotificationMessage,
  type DeliveryReceipt,
  type NotificationSender,
} from "./application/ports/notification-sender.js";

export {
  NoopNotificationSender,
  type NoopNotificationSenderOptions,
} from "./infrastructure/adapters/noop-notification-sender.js";

export {
  HttpNotificationSender,
  type HttpNotificationSenderConfig,
} from "./infrastructure/adapters/http-notification-sender.js";
export type {
  NotificationComposition,
  NotificationSubscriber,
  NotificationWorker,
} from "./application/ports/notification-runtime.js";

export {
  type DeliveryQueuePort,
  type DeliveryRetryPolicy,
  type DeliveryStatus,
  type NotificationDeliveryFailure,
  type NotificationDeliveryQueue,
  type QueuedNotificationRecord,
} from "./application/ports/delivery-queue.js";
export {
  InMemoryDeliveryQueue,
  RedisDeliveryQueue,
  type RedisDeliveryQueueOptions,
  type RedisQueueClient,
} from "./infrastructure/queue/delivery-queue.js";
export {
  ExponentialBackoffRetryPolicy,
  NotificationDeliveryWorker,
  type DeliveryBatchSummary,
  type ExponentialBackoffRetryPolicyOptions,
  type NotificationDeliveryWorkerOptions,
} from "./infrastructure/queue/delivery-worker.js";
export {
  type DeadLetterNotification,
  type DeadLetterStore,
} from "./application/ports/dead-letter-store.js";
export { InMemoryDeadLetterStore } from "./infrastructure/persistence/dead-letter-store.js";
export { ReplayDeadLetterNotification } from "./application/use-cases/replay-dead-letter-notification.js";

export {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  NON_SUPPRESSIBLE_CATEGORIES,
  DEFAULT_CATEGORY_PREFERENCES,
  isNonSuppressibleCategory,
  type NotificationCategory,
  type NotificationPreferenceRecord,
  type UpsertNotificationPreferenceInput,
} from "./domain/entities/notification-preference.js";
export type { NotificationPreferenceRepository } from "./application/ports/notification-preference-repository.js";
export {
  InMemoryNotificationPreferenceRepository,
  PrismaNotificationPreferenceRepository,
  type NotificationPreferenceDelegate,
} from "./infrastructure/persistence/prisma-notification-preference-repository.js";
export {
  GetNotificationPreferences,
  UpdateNotificationPreferences,
  type PreferenceUpdateItem,
} from "./application/use-cases/manage-notification-preferences.js";
export {
  EMAIL_VERIFICATION_TEMPLATE,
  PASSWORD_RESET_TEMPLATE,
  renderEmailVerificationContent,
  renderPasswordResetContent,
} from "./domain/templates/credential-templates.js";
export {
  NotificationCredentialNotifier,
  type CredentialDeliveryPort,
  type NotificationCredentialNotifierOptions,
} from "./infrastructure/event-handlers/credentials-notification-subscriber.js";
