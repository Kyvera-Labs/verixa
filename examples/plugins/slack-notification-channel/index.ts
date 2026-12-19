import {
  DomainError,
  Result,
  type DomainEvent,
  type DomainEventPublisher,
} from "@verixa/shared-kernel";

export interface SlackNotificationMessage {
  readonly id: string;
  readonly recipient: string;
  readonly channel: "webhook";
  readonly subject?: string | undefined;
  readonly body: string;
}

export interface SlackDeliveryReceipt {
  readonly messageId: string;
  readonly channel: "webhook";
  readonly deliveredAt: Date;
}

export abstract class SlackNotificationError extends DomainError {}

export class SlackInvalidWebhookUrlError extends SlackNotificationError {
  readonly code = "INVALID_RECIPIENT";
  readonly httpStatusHint = 400;

  constructor(message = "Slack webhook URL is missing or invalid") {
    super(message);
  }
}

export class SlackTimeoutError extends SlackNotificationError {
  readonly code = "NOTIFICATION_TIMEOUT";
  readonly httpStatusHint = 504;

  constructor(message = "Slack webhook request timed out") {
    super(message);
  }
}

export class SlackTransportError extends SlackNotificationError {
  readonly code = "NOTIFICATION_TRANSPORT_FAILED";
  readonly httpStatusHint = 503;

  constructor(message = "Failed to deliver notification to Slack webhook") {
    super(message);
  }
}

export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; statusText: string }>;

export interface SlackNotificationChannelOptions {
  /** Incoming Slack webhook URL. Defaults to `SLACK_WEBHOOK_URL` if omitted. */
  readonly webhookUrl?: string | undefined;
  /** Toggle plugin registration without modifying core code. Defaults to `true`. */
  readonly enabled?: boolean | undefined;
  /** Domain event names to forward to Slack. Defaults to all subscribed events when omitted. */
  readonly eventTypes?: readonly string[] | undefined;
  /** Request timeout in milliseconds. Defaults to `5000`. */
  readonly timeoutMs?: number | undefined;
  /** Optional custom fetch implementation for testing. */
  readonly fetchFn?: FetchLike | undefined;
  /** Optional error hook so a failing Slack webhook never crashes the host process. */
  readonly onError?: ((error: unknown, event: DomainEvent) => void) | undefined;
}

export interface SlackNotificationPlugin {
  readonly name: "slack-notification-channel";
  readonly channel: "webhook";
  readonly enabled: boolean;
  send(
    message: SlackNotificationMessage,
  ): Promise<Result<SlackDeliveryReceipt, SlackNotificationError>>;
  register(publisher: DomainEventPublisher): void;
}

function isValidWebhookUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function formatSlackPayload(message: SlackNotificationMessage): string {
  const header = message.subject !== undefined ? `*${message.subject}*\n` : "";
  return JSON.stringify({
    text: `${header}${message.body}`,
  });
}

/**
 * Creates a Slack webhook notification channel plugin that subscribes to domain events
 * via `DomainEventPublisher` without modifying `packages/notifications`.
 */
export function createSlackNotificationPlugin(
  options: SlackNotificationChannelOptions = {},
): SlackNotificationPlugin {
  const enabled = options.enabled ?? true;
  const defaultWebhookUrl = options.webhookUrl ?? process.env["SLACK_WEBHOOK_URL"] ?? "";
  const timeoutMs = options.timeoutMs ?? 5000;
  const fetchFn: FetchLike = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));

  async function send(
    message: SlackNotificationMessage,
  ): Promise<Result<SlackDeliveryReceipt, SlackNotificationError>> {
    const targetUrl = message.recipient.trim() || defaultWebhookUrl.trim();
    if (!isValidWebhookUrl(targetUrl)) {
      return Result.err(new SlackInvalidWebhookUrlError());
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchFn(targetUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: formatSlackPayload(message),
        signal: controller.signal,
      });

      if (!response.ok) {
        return Result.err(
          new SlackTransportError(
            `Slack webhook returned HTTP ${String(response.status)} ${response.statusText}`,
          ),
        );
      }

      return Result.ok({
        messageId: message.id,
        channel: "webhook",
        deliveredAt: new Date(),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        return Result.err(new SlackTimeoutError());
      }
      return Result.err(
        new SlackTransportError(
          error instanceof Error ? error.message : "Unknown Slack transport error",
        ),
      );
    } finally {
      clearTimeout(timer);
    }
  }

  function register(publisher: DomainEventPublisher): void {
    if (!enabled) {
      return;
    }

    const eventNames = options.eventTypes ?? [
      "identity.user_registered",
      "verification.email_requested",
      "credentials.password_reset_requested",
      "mfa.challenge_issued",
    ];

    for (const eventName of eventNames) {
      publisher.subscribe(eventName, async (event: DomainEvent) => {
        try {
          const result = await send({
            id: `${event.eventName}:${event.aggregateId}:${event.occurredAt.toISOString()}`,
            recipient: defaultWebhookUrl,
            channel: "webhook",
            subject: `Verixa Event: ${event.eventName}`,
            body: `Aggregate ${event.aggregateId} triggered ${event.eventName} at ${event.occurredAt.toISOString()}`,
          });

          if (Result.isErr(result) && options.onError !== undefined) {
            options.onError(result.error, event);
          }
        } catch (error) {
          options.onError?.(error, event);
        }
      });
    }
  }

  return {
    name: "slack-notification-channel",
    channel: "webhook",
    enabled,
    send,
    register,
  };
}
