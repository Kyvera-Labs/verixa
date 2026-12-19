# Plugin Development Guide

Verixa supports extending platform behavior — such as adding custom notification channels — without modifying core packages (`packages/notifications`, `packages/identity`, etc.).

## Design principle: subscribe to domain events at composition time

Core bounded contexts emit `DomainEvent` records through `DomainEventPublisher` (`packages/shared-kernel`). Extensions implement `NotificationSubscriber` (`register(publisher: DomainEventPublisher): void`) and register their handlers at composition time alongside built-in subscribers.

This gives extensions two properties by construction:

1. **Zero core edits:** Adding or removing a plugin requires no changes to `packages/notifications`.
2. **Fault isolation:** Handlers catch and report transport failures locally (`onError`), so an external webhook outage never interrupts built-in email/SMS delivery or crashes the host process.

## Reference example

- [Slack Notification Channel Example Plugin](../../examples/plugins/slack-notification-channel/README.md) (`examples/plugins/slack-notification-channel/index.ts`)
