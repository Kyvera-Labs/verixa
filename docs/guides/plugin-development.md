# Plugin Development

Verixa provides a lightweight plugin architecture in `@verixa/shared-kernel` (`VerixaPlugin` and `PluginRegistry`) so deployments and third-party integrators can extend notification channels, subscribe to domain events, and observe HTTP requests without forking core packages.

## Contract (`VerixaPlugin`)

A plugin implements `VerixaPlugin`:

```ts
import type { VerixaPlugin } from "@verixa/shared-kernel";

export const slackPlugin: VerixaPlugin = {
  name: "slack-notifier",
  version: "1.0.0",
  onRegister(context) {
    context.registerNotificationChannel("slack", {
      async send(message) {
        // Deliver message via Slack webhook
      },
    });

    context.eventPublisher.subscribe("identity.user.registered", async (event) => {
      context.logger.info({ eventId: event.eventId }, "User registered");
    });
  },
  onRequest(request) {
    // Optional per-request hook
  },
  onDomainEvent(event) {
    // Optional catch-all domain event hook
  },
};
```

## Lifecycle & Fault Isolation

`PluginRegistry` executes `onRegister`, `onRequest`, and `onDomainEvent` hooks in registration order. Every hook invocation is wrapped in a `try`/`catch` boundary: if a plugin throws synchronously or returns a rejected promise, `PluginRegistry` logs the error with `{ err, plugin, hook }` and continues executing the remaining plugins.

### Design Rationale

- **Sequential fault-isolated execution over `Promise.all` or fail-fast:** Fail-fast would let a single misbehaving plugin crash the API process or block healthy plugins. Concurrent `Promise.all` without per-plugin isolation makes hook ordering non-deterministic. Sequential per-plugin isolation guarantees deterministic ordering and host stability.
- **`PluginContext` capability interface over direct `@verixa/notifications` dependency:** `@verixa/shared-kernel` is the lowest-level domain package; importing `@verixa/notifications` from it would introduce a circular package dependency. Exposing `registerNotificationChannel(channel, sender)` on `PluginContext` keeps `@verixa/shared-kernel` dependency-free while letting `apps/api/src/composition/plugins.ts` wire the concrete channel map at composition-root time.

## Composition Root Wiring

Use `createPluginSystem` in `apps/api/src/composition/plugins.ts` to instantiate `PluginRegistry`, collect custom notification channels, and register plugins at startup.

## Subscribing to domain events directly

Verixa supports extending platform behavior — such as adding custom notification channels — without modifying core packages (`packages/notifications`, `packages/identity`, etc.).

### Design principle: subscribe to domain events at composition time

Core bounded contexts emit `DomainEvent` records through `DomainEventPublisher` (`packages/shared-kernel`). Extensions implement `NotificationSubscriber` (`register(publisher: DomainEventPublisher): void`) and register their handlers at composition time alongside built-in subscribers.

This gives extensions two properties by construction:

1. **Zero core edits:** Adding or removing a plugin requires no changes to `packages/notifications`.
2. **Fault isolation:** Handlers catch and report transport failures locally (`onError`), so an external webhook outage never interrupts built-in email/SMS delivery or crashes the host process.

### Reference example

- [Slack Notification Channel Example Plugin](../../examples/plugins/slack-notification-channel/README.md) (`examples/plugins/slack-notification-channel/index.ts`)
