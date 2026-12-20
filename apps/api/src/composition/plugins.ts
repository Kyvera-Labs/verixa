import {
  PluginRegistry,
  type DomainEventPublisher,
  type Logger,
  type PluginNotificationSender,
  type VerixaPlugin,
} from "@verixa/shared-kernel";

export interface PluginSystemOptions {
  readonly eventPublisher: DomainEventPublisher;
  readonly logger: Logger;
  readonly plugins?: readonly VerixaPlugin[];
}

export interface PluginSystem {
  readonly registry: PluginRegistry;
  readonly notificationChannels: ReadonlyMap<string, PluginNotificationSender>;
}

/**
 * Wires the plugin registry and extension-point capabilities at composition-root time.
 * Custom notification channels registered by plugins are collected in `notificationChannels`
 * and domain event subscriptions are bound to the shared `eventPublisher`.
 */
export async function createPluginSystem(options: PluginSystemOptions): Promise<PluginSystem> {
  const notificationChannels = new Map<string, PluginNotificationSender>();

  const registry = new PluginRegistry({
    eventPublisher: options.eventPublisher,
    logger: options.logger,
    registerNotificationChannel: (channel, sender) => {
      notificationChannels.set(channel, sender);
    },
  });

  for (const plugin of options.plugins ?? []) {
    await registry.register(plugin);
  }

  return { registry, notificationChannels };
}
