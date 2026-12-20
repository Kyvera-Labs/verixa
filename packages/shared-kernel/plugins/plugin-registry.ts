import type { DomainEvent } from "../domain/domain-event.js";

import type { PluginContext, PluginRequestContext, VerixaPlugin } from "./plugin.js";

/**
 * Manages plugin registration and executes lifecycle hooks with per-plugin fault isolation.
 * Errors thrown or rejected by any plugin hook are caught and logged so one misbehaving plugin
 * cannot crash the host process or starve subsequent plugins.
 */
export class PluginRegistry {
  private readonly plugins = new Map<string, VerixaPlugin>();

  constructor(private readonly context: PluginContext) {}

  async register(plugin: VerixaPlugin): Promise<void> {
    if (this.plugins.has(plugin.name)) {
      throw new Error(`Plugin "${plugin.name}" is already registered.`);
    }

    this.plugins.set(plugin.name, plugin);

    if (plugin.onRegister) {
      await this.runIsolated(plugin.name, "onRegister", () => plugin.onRegister!(this.context));
    }
  }

  unregister(name: string): boolean {
    return this.plugins.delete(name);
  }

  has(name: string): boolean {
    return this.plugins.has(name);
  }

  list(): readonly VerixaPlugin[] {
    return [...this.plugins.values()];
  }

  async runOnRequest(request: PluginRequestContext): Promise<void> {
    for (const plugin of this.plugins.values()) {
      if (plugin.onRequest) {
        await this.runIsolated(plugin.name, "onRequest", () => plugin.onRequest!(request));
      }
    }
  }

  async runOnDomainEvent(event: DomainEvent): Promise<void> {
    for (const plugin of this.plugins.values()) {
      if (plugin.onDomainEvent) {
        await this.runIsolated(plugin.name, "onDomainEvent", () => plugin.onDomainEvent!(event));
      }
    }
  }

  private async runIsolated(
    pluginName: string,
    hook: "onRegister" | "onRequest" | "onDomainEvent",
    fn: () => Promise<void> | void,
  ): Promise<void> {
    try {
      await fn();
    } catch (err: unknown) {
      this.context.logger.error({ err, plugin: pluginName, hook }, "Plugin hook failed");
    }
  }
}
