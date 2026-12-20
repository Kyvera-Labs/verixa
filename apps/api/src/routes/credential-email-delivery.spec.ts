import {
  NotificationCredentialNotifier,
  type DeliveryReceipt,
  type NotificationError,
  type NotificationMessage,
  type NotificationSender,
} from "@verixa/notifications";
import { Result } from "@verixa/shared-kernel";
import Fastify from "fastify";
import { beforeAll, describe, expect, it } from "vitest";

import { buildContainer, type Container } from "../composition-root.js";

import { registerAuthRoutes } from "./auth.js";

class SpyNotificationSender implements NotificationSender {
  readonly sent: NotificationMessage[] = [];

  send(message: NotificationMessage): Promise<Result<DeliveryReceipt, NotificationError>> {
    this.sent.push(message);
    return Promise.resolve(
      Result.ok({
        messageId: message.id,
        channel: message.channel,
        deliveredAt: new Date("2026-12-17T00:00:00.000Z"),
      }),
    );
  }
}

describe("Credential email delivery wiring", () => {
  beforeAll(() => {
    process.env["SESSION_ACCESS_TOKEN_SECRET"] ??= "test-only-secret-value-at-least-32-chars";
  });

  it("wires notification preferences and notificationSender into buildContainer", async () => {
    const sender = new SpyNotificationSender();
    const container = buildContainer(undefined, { notificationSender: sender });

    expect(container.notifications.getPreferences).toBeDefined();
    expect(container.notifications.updatePreferences).toBeDefined();
    expect(container.credentials.requestEmailVerification).toBeDefined();
    expect(container.credentials.requestPasswordReset).toBeDefined();

    await container.dispose();
  });

  it("delivers verification and password-reset emails through NotificationSender when triggered by auth routes", async () => {
    const sender = new SpyNotificationSender();
    const notifier = new NotificationCredentialNotifier(sender, {
      baseUrl: "https://app.verixa.test",
    });

    const container = {
      credentials: {
        registerUserWithPassword: { execute: () => Promise.resolve(Result.ok({})) },
        authenticateWithPassword: { execute: () => Promise.resolve(Result.ok({})) },
        verifyEmail: { execute: () => Promise.resolve(Result.ok(undefined)) },
        requestEmailVerification: {
          execute: async (input: { email: string }) => {
            await notifier.sendEmailVerification({
              email: input.email,
              rawToken: "verify_token_123",
              expiresAt: new Date("2026-12-18T00:00:00.000Z"),
            });
            return Result.ok(undefined);
          },
        },
        requestPasswordReset: {
          execute: async (input: { email: string }) => {
            await notifier.sendPasswordReset({
              email: input.email,
              rawToken: "reset_token_456",
              expiresAt: new Date("2026-12-18T00:00:00.000Z"),
            });
            return Result.ok(undefined);
          },
        },
        confirmPasswordReset: { execute: () => Promise.resolve(Result.ok(undefined)) },
      },
      sessions: {
        issueSession: { execute: () => Promise.resolve(Result.ok({})) },
        refreshAccessToken: { execute: () => Promise.resolve(Result.ok({})) },
        logout: { execute: () => Promise.resolve(Result.ok(undefined)) },
      },
      audit: {
        recordEvent: { execute: () => Promise.resolve(undefined) },
      },
    } as unknown as Container;

    const app = Fastify();
    app.register(
      (scope) => {
        registerAuthRoutes(scope, container);
      },
      { prefix: "/auth" },
    );
    await app.ready();

    const verifyRes = await app.inject({
      method: "POST",
      url: "/auth/request-verification-email",
      payload: { email: "alice@example.com" },
    });
    expect(verifyRes.statusCode).toBe(200);

    const resetRes = await app.inject({
      method: "POST",
      url: "/auth/forgot-password",
      payload: { email: "bob@example.com" },
    });
    expect(resetRes.statusCode).toBe(200);

    expect(sender.sent).toHaveLength(2);
    expect(sender.sent[0]).toMatchObject({
      channel: "email",
      recipient: "alice@example.com",
    });
    expect(sender.sent[0]!.body).toContain(
      "https://app.verixa.test/verify-email?token=verify_token_123",
    );

    expect(sender.sent[1]).toMatchObject({
      channel: "email",
      recipient: "bob@example.com",
    });
    expect(sender.sent[1]!.body).toContain(
      "https://app.verixa.test/reset-password?token=reset_token_456",
    );
  });
});
