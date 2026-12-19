// Public surface of @verixa/notifications. Curating it (and deciding whether
// the registry stays internal) is still to be done.

export {
  NotificationTemplate,
  type NotificationChannel,
  type NotificationTemplateDefinition,
} from "./domain/entities/notification-template.js";
export { TemplateRegistry } from "./domain/services/template-registry.js";
export type { NotificationTemplateRepository } from "./application/ports/notification-template-repository.js";
export { InMemoryNotificationTemplateRepository } from "./infrastructure/in-memory-notification-template-repository.js";
export { CachedNotificationTemplateRepository } from "./infrastructure/cached-template-repository.js";
export type { CachedTemplateRepositoryOptions } from "./infrastructure/cached-template-repository.js";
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
  type NotificationDeliveryFailure,
  type NotificationDeliveryQueue,
} from "./application/ports/delivery-queue.js";
export {
  type DeadLetterNotification,
  type DeadLetterStore,
} from "./application/ports/dead-letter-store.js";
export { InMemoryDeadLetterStore } from "./infrastructure/persistence/dead-letter-store.js";
export { ReplayDeadLetterNotification } from "./application/use-cases/replay-dead-letter-notification.js";
