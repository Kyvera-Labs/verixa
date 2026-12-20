import { Result } from "@verixa/shared-kernel";
import { describe, expect, it } from "vitest";

import type {
  DeliveryReceipt,
  NotificationError,
  NotificationMessage,
  NotificationSender,
} from "../application/ports/notification-sender.js";
import {
  GetNotificationPreferences,
  UpdateNotificationPreferences,
} from "../application/use-cases/manage-notification-preferences.js";
import { NotificationCredentialNotifier } from "../infrastructure/event-handlers/credentials-notification-subscriber.js";
import { InMemoryNotificationPreferenceRepository } from "../infrastructure/persistence/prisma-notification-preference-repository.js";

class CapturingSender implements NotificationSender {
  public readonly sent: NotificationMessage[] = [];

  async send(message: NotificationMessage): Promise<Result<DeliveryReceipt, NotificationError>> {
    await Promise.resolve();
    this.sent.push(message);
    return Result.ok({
      messageId: message.id,
      channel: message.channel,
      deliveredAt: new Date(),
    });
  }
}

describe("NotificationCredentialNotifier (#217)", () => {
  it("renders and delivers password reset email with reset-link payload", async () => {
    const sender = new CapturingSender();
    const notifier = new NotificationCredentialNotifier(sender, {
      baseUrl: "https://app.verixa.example",
    });

    await notifier.sendPasswordReset({
      email: "alice@example.com",
      rawToken: "reset-tok-123",
      expiresAt: new Date("2026-12-17T12:00:00.000Z"),
    });

    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]?.recipient).toBe("alice@example.com");
    expect(sender.sent[0]?.channel).toBe("email");
    expect(sender.sent[0]?.subject).toContain("Reset");
    expect(sender.sent[0]?.body).toContain(
      "https://app.verixa.example/reset-password?token=reset-tok-123",
    );
  });

  it("renders and delivers email verification link", async () => {
    const sender = new CapturingSender();
    const notifier = new NotificationCredentialNotifier(sender, {
      baseUrl: "https://app.verixa.example",
    });

    await notifier.sendEmailVerification({
      email: "bob@example.com",
      rawToken: "verify-tok-456",
      expiresAt: new Date("2026-12-17T12:00:00.000Z"),
    });

    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]?.recipient).toBe("bob@example.com");
    expect(sender.sent[0]?.body).toContain(
      "https://app.verixa.example/verify-email?token=verify-tok-456",
    );
  });

  it("swallows sender errors so credential flows remain resilient", async () => {
    const failingSender: NotificationSender = {
      send: () => Promise.reject(new Error("SMTP down")),
    };
    const errors: string[] = [];
    const notifier = new NotificationCredentialNotifier(failingSender, {
      onDeliveryError: (kind) => errors.push(kind),
    });

    await expect(
      notifier.sendPasswordReset({
        email: "alice@example.com",
        rawToken: "tok",
        expiresAt: new Date(),
      }),
    ).resolves.toBeUndefined();
    expect(errors).toEqual(["password-reset"]);
  });
});

describe("Notification preference use cases (#216)", () => {
  it("rejects disabling non-suppressible security category", async () => {
    const repo = new InMemoryNotificationPreferenceRepository();
    const update = new UpdateNotificationPreferences(repo);
    const res = await update.execute({
      userId: "user-1",
      updates: [{ category: "security", channel: "email", enabled: false }],
    });
    expect(Result.isErr(res)).toBe(true);
  });

  it("persists valid updates and returns them on get", async () => {
    const repo = new InMemoryNotificationPreferenceRepository();
    const update = new UpdateNotificationPreferences(repo);
    const get = new GetNotificationPreferences(repo);

    const res = await update.execute({
      userId: "user-1",
      updates: [{ category: "marketing", channel: "email", enabled: true }],
    });
    expect(Result.isOk(res)).toBe(true);

    const list = await get.execute("user-1");
    expect(list.find((p) => p.category === "marketing" && p.channel === "email")?.enabled).toBe(
      true,
    );
  });
});
