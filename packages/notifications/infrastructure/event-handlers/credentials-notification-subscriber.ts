import { randomUUID } from "node:crypto";

import type { NotificationSender } from "../../application/ports/notification-sender.js";
import {
  renderEmailVerificationContent,
  renderPasswordResetContent,
} from "../../domain/templates/credential-templates.js";

export interface CredentialDeliveryPort {
  sendEmailVerification(params: {
    readonly email: string;
    readonly rawToken: string;
    readonly expiresAt: Date;
  }): Promise<void>;
  sendPasswordReset(params: {
    readonly email: string;
    readonly rawToken: string;
    readonly expiresAt: Date;
  }): Promise<void>;
}

export interface NotificationCredentialNotifierOptions {
  readonly baseUrl?: string | undefined;
  readonly idGenerator?: (() => string) | undefined;
  readonly onDeliveryError?:
    ((kind: "email-verification" | "password-reset", err: unknown) => void) | undefined;
}

/**
 * Bridges credential flows (email verification, password reset) to the
 * `@verixa/notifications` `NotificationSender` port using concrete email templates.
 * Delivery failures are treated as retryable and never fail the calling use case;
 * raw tokens are never logged.
 */
export class NotificationCredentialNotifier implements CredentialDeliveryPort {
  private readonly baseUrl: string;
  private readonly idGenerator: () => string;
  private readonly onDeliveryError:
    ((kind: "email-verification" | "password-reset", err: unknown) => void) | undefined;

  constructor(
    private readonly sender: NotificationSender,
    options: NotificationCredentialNotifierOptions = {},
  ) {
    this.baseUrl = options.baseUrl ?? "http://localhost:3000";
    this.idGenerator = options.idGenerator ?? (() => randomUUID());
    this.onDeliveryError = options.onDeliveryError;
  }

  async sendEmailVerification(params: {
    readonly email: string;
    readonly rawToken: string;
    readonly expiresAt: Date;
  }): Promise<void> {
    const rendered = renderEmailVerificationContent({
      baseUrl: this.baseUrl,
      rawToken: params.rawToken,
      expiresAt: params.expiresAt,
    });
    try {
      await this.sender.send({
        id: this.idGenerator(),
        channel: "email",
        recipient: params.email,
        subject: rendered.subject,
        body: rendered.body,
      });
    } catch (err) {
      this.onDeliveryError?.("email-verification", err);
    }
  }

  async sendPasswordReset(params: {
    readonly email: string;
    readonly rawToken: string;
    readonly expiresAt: Date;
  }): Promise<void> {
    const rendered = renderPasswordResetContent({
      baseUrl: this.baseUrl,
      rawToken: params.rawToken,
      expiresAt: params.expiresAt,
    });
    try {
      await this.sender.send({
        id: this.idGenerator(),
        channel: "email",
        recipient: params.email,
        subject: rendered.subject,
        body: rendered.body,
      });
    } catch (err) {
      this.onDeliveryError?.("password-reset", err);
    }
  }
}
