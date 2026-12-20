import { describe, expect, it, vi } from "vitest";

import { BaseDomainEvent } from "../domain/domain-event.js";
import { InMemoryEventPublisher } from "../infrastructure/in-memory-event-publisher.js";
import type { Logger } from "../infrastructure/logger.js";

import { PluginRegistry } from "./plugin-registry.js";
import type {
  PluginContext,
  PluginNotificationMessage,
  PluginNotificationSender,
  VerixaPlugin,
} from "./plugin.js";

class TestDomainEvent extends BaseDomainEvent {
  readonly eventName = "test.user.created";

  constructor(aggregateId: string) {
    super(aggregateId);
  }
}

function createMockLogger(): Logger {
  return {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  } as unknown as Logger;
}

describe("PluginRegistry", () => {
  it("invokes lifecycle hooks in registration order and supports deregistration", async () => {
    const order: string[] = [];
    const channels = new Map<string, PluginNotificationSender>();
    const eventPublisher = new InMemoryEventPublisher();
    const logger = createMockLogger();

    const context: PluginContext = {
      eventPublisher,
      logger,
      registerNotificationChannel: (channel, sender) => {
        channels.set(channel, sender);
      },
    };

    const registry = new PluginRegistry(context);

    const first: VerixaPlugin = {
      name: "first-plugin",
      onRegister: () => {
        order.push("first:register");
      },
      onRequest: () => {
        order.push("first:request");
      },
      onDomainEvent: () => {
        order.push("first:event");
      },
    };

    const second: VerixaPlugin = {
      name: "second-plugin",
      onRegister: () => {
        order.push("second:register");
      },
      onRequest: () => {
        order.push("second:request");
      },
      onDomainEvent: () => {
        order.push("second:event");
      },
    };

    await registry.register(first);
    await registry.register(second);

    expect(registry.has("first-plugin")).toBe(true);
    expect(registry.list()).toHaveLength(2);

    await registry.runOnRequest({ method: "GET", path: "/v1/health" });
    await registry.runOnDomainEvent(new TestDomainEvent("user-1"));

    expect(order).toEqual([
      "first:register",
      "second:register",
      "first:request",
      "second:request",
      "first:event",
      "second:event",
    ]);

    expect(registry.unregister("first-plugin")).toBe(true);
    expect(registry.has("first-plugin")).toBe(false);
    expect(registry.unregister("first-plugin")).toBe(false);

    order.length = 0;
    await registry.runOnRequest({ method: "POST", path: "/v1/users" });
    expect(order).toEqual(["second:request"]);
  });

  it("isolates hook failures so a misbehaving plugin cannot crash the host or block other plugins", async () => {
    const logger = createMockLogger();
    const context: PluginContext = {
      eventPublisher: new InMemoryEventPublisher(),
      logger,
      registerNotificationChannel: vi.fn(),
    };

    const registry = new PluginRegistry(context);
    const healthyCalls: string[] = [];

    const broken: VerixaPlugin = {
      name: "broken-plugin",
      onRegister: () => {
        throw new Error("boom in onRegister");
      },
      onRequest: () => Promise.reject(new Error("boom in onRequest")),
      onDomainEvent: () => {
        throw new Error("boom in onDomainEvent");
      },
    };

    const healthy: VerixaPlugin = {
      name: "healthy-plugin",
      onRegister: () => {
        healthyCalls.push("register");
      },
      onRequest: () => {
        healthyCalls.push("request");
      },
      onDomainEvent: () => {
        healthyCalls.push("event");
      },
    };

    await expect(registry.register(broken)).resolves.toBeUndefined();
    await expect(registry.register(healthy)).resolves.toBeUndefined();
    await expect(registry.runOnRequest({ method: "GET", path: "/" })).resolves.toBeUndefined();
    await expect(registry.runOnDomainEvent(new TestDomainEvent("user-2"))).resolves.toBeUndefined();

    expect(healthyCalls).toEqual(["register", "request", "event"]);
    expect(logger.error).toHaveBeenCalledTimes(3);
  });

  it("allows plugins to subscribe to domain events and register custom notification channels", async () => {
    const eventPublisher = new InMemoryEventPublisher();
    const channels = new Map<string, PluginNotificationSender>();
    const receivedEvents: string[] = [];
    const sentMessages: PluginNotificationMessage[] = [];

    const registry = new PluginRegistry({
      eventPublisher,
      logger: createMockLogger(),
      registerNotificationChannel: (channel, sender) => {
        channels.set(channel, sender);
      },
    });

    const slackPlugin: VerixaPlugin = {
      name: "slack-notifier",
      onRegister: (ctx) => {
        ctx.registerNotificationChannel("slack", {
          send: (msg) => {
            sentMessages.push(msg);
          },
        });
        ctx.eventPublisher.subscribe<TestDomainEvent>("test.user.created", (event) => {
          receivedEvents.push(event.aggregateId);
        });
      },
    };

    await registry.register(slackPlugin);
    await eventPublisher.publish(new TestDomainEvent("user-42"));

    const slackSender = channels.get("slack");
    expect(slackSender).toBeDefined();
    await slackSender?.send({ recipient: "#alerts", body: "User created" });

    expect(receivedEvents).toEqual(["user-42"]);
    expect(sentMessages).toEqual([{ recipient: "#alerts", body: "User created" }]);
  });

  it("rejects duplicate plugin names and handles plugins with optional hooks omitted", async () => {
    const registry = new PluginRegistry({
      eventPublisher: new InMemoryEventPublisher(),
      logger: createMockLogger(),
      registerNotificationChannel: vi.fn(),
    });

    const minimal: VerixaPlugin = { name: "minimal-plugin" };
    await registry.register(minimal);
    await expect(registry.register({ name: "minimal-plugin" })).rejects.toThrow(
      'Plugin "minimal-plugin" is already registered.',
    );

    const reqPromise = registry.runOnRequest({ method: "GET", path: "/health" });
    await expect(reqPromise).resolves.toBeUndefined();
    const eventPromise = registry.runOnDomainEvent(new TestDomainEvent("user-3"));
    await expect(eventPromise).resolves.toBeUndefined();
  });
});
