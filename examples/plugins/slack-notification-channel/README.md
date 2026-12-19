# Slack Notification Channel Example Plugin

Reference plugin implementation adding a Slack incoming-webhook notification channel alongside Verixa's built-in email and SMS channels **without modifying `packages/notifications`**.

## Why this pattern

Modifying `packages/notifications` for every third-party integration couples core delivery code to vendor-specific APIs and makes it hard to disable or swap channels per deployment. Instead, this plugin implements the `NotificationSubscriber` / `DomainEventPublisher` contract:

- It subscribes to the same `DomainEvent` stream as built-in notification channels.
- Disabling it (`enabled: false` or omitting `plugin.register(publisher)`) removes the channel with zero core code changes.
- Delivery errors are caught per-event via `onError` so a Slack outage never crashes the host process or blocks built-in channels.

We rejected adding a Slack-specific adapter directly inside `packages/notifications` because every new channel would otherwise require core package releases and lockfile/dependency changes.

## Local dev setup

1. Create a Slack Incoming Webhook URL (or run a local HTTP echo server on `http://localhost:4000/webhook`).
2. Export the webhook URL:

```bash
export SLACK_WEBHOOK_URL="https://hooks.slack.com/services/T000/B000/XXXX"
```

3. Register the plugin at composition time against your `DomainEventPublisher`:

```ts
import { InMemoryEventPublisher } from "@verixa/shared-kernel";
import { createSlackNotificationPlugin } from "./index.js";

const publisher = new InMemoryEventPublisher();
const slackPlugin = createSlackNotificationPlugin({
  webhookUrl: process.env["SLACK_WEBHOOK_URL"],
  enabled: process.env["SLACK_NOTIFICATIONS_ENABLED"] !== "false",
});

slackPlugin.register(publisher);
```

4. To disable the plugin without changing any core code, set `enabled: false` (or `SLACK_NOTIFICATIONS_ENABLED=false`) or skip calling `slackPlugin.register(publisher)`.

## Verification

See [`tests/examples/slack-notification-channel.spec.ts`](../../../tests/examples/slack-notification-channel.spec.ts) for the integration test verifying:

- The Slack channel receives the same domain events as built-in subscribers.
- Disabling the plugin (`enabled: false`) removes the channel cleanly.
- Webhook HTTP/network failures are isolated and do not affect other subscribers.

## See also

- [Plugin Development Guide](../../../docs/guides/plugin-development.md)
