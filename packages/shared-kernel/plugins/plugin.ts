import type { DomainEvent, DomainEventPublisher } from "../domain/domain-event.js";
import type { Logger } from "../infrastructure/logger.js";

/**
 * Minimal notification payload passed to plugin-registered notification channels.
 */
export interface PluginNotificationMessage {
  readonly recipient: string;
  readonly subject?: string;
  readonly body: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/**
 * Transport adapter contract for custom notification channels registered by plugins.
 */
export interface PluginNotificationSender {
  send(message: PluginNotificationMessage): Promise<void> | void;
}

/**
 * Request metadata passed to `onRequest` plugin hooks.
 */
export interface PluginRequestContext {
  readonly method: string;
  readonly path: string;
  readonly requestId?: string;
  readonly tenantId?: string;
  readonly actorId?: string;
}

/**
 * Host capabilities exposed to a plugin during `onRegister`.
 */
export interface PluginContext {
  readonly eventPublisher: DomainEventPublisher;
  readonly logger: Logger;
  registerNotificationChannel(channel: string, sender: PluginNotificationSender): void;
}

/**
 * Extension point contract for third-party or deployment-specific plugins.
 */
export interface VerixaPlugin {
  readonly name: string;
  readonly version?: string;
  onRegister?(context: PluginContext): Promise<void> | void;
  onRequest?(request: PluginRequestContext): Promise<void> | void;
  onDomainEvent?(event: DomainEvent): Promise<void> | void;
}
