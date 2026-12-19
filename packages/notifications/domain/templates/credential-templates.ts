import { Result } from "@verixa/shared-kernel";

import { NotificationTemplate } from "../entities/notification-template.js";

const EMAIL_VERIFICATION_RESULT = NotificationTemplate.create({
  key: "credentials.email-verification.email",
  channel: "email",
  subjectTemplate: "Verify your Verixa email address",
  bodyTemplate: "Verify your email by opening {{verificationUrl}} (expires at {{expiresAt}}).",
  requiredPayloadFields: ["verificationUrl", "expiresAt"],
});

if (Result.isErr(EMAIL_VERIFICATION_RESULT)) {
  throw EMAIL_VERIFICATION_RESULT.error;
}

const PASSWORD_RESET_RESULT = NotificationTemplate.create({
  key: "credentials.password-reset.email",
  channel: "email",
  subjectTemplate: "Reset your Verixa password",
  bodyTemplate: "Reset your password by opening {{resetUrl}} (expires at {{expiresAt}}).",
  requiredPayloadFields: ["resetUrl", "expiresAt"],
});

if (Result.isErr(PASSWORD_RESET_RESULT)) {
  throw PASSWORD_RESET_RESULT.error;
}

export const EMAIL_VERIFICATION_TEMPLATE = EMAIL_VERIFICATION_RESULT.value;
export const PASSWORD_RESET_TEMPLATE = PASSWORD_RESET_RESULT.value;

export function renderEmailVerificationContent(params: {
  readonly baseUrl: string;
  readonly rawToken: string;
  readonly expiresAt: Date;
}): { readonly subject: string; readonly body: string } {
  const url = new URL("/verify-email", params.baseUrl);
  url.searchParams.set("token", params.rawToken);
  return {
    subject: EMAIL_VERIFICATION_TEMPLATE.subjectTemplate ?? "Verify your Verixa email address",
    body: EMAIL_VERIFICATION_TEMPLATE.bodyTemplate
      .replace("{{verificationUrl}}", url.toString())
      .replace("{{expiresAt}}", params.expiresAt.toISOString()),
  };
}

export function renderPasswordResetContent(params: {
  readonly baseUrl: string;
  readonly rawToken: string;
  readonly expiresAt: Date;
}): { readonly subject: string; readonly body: string } {
  const url = new URL("/reset-password", params.baseUrl);
  url.searchParams.set("token", params.rawToken);
  return {
    subject: PASSWORD_RESET_TEMPLATE.subjectTemplate ?? "Reset your Verixa password",
    body: PASSWORD_RESET_TEMPLATE.bodyTemplate
      .replace("{{resetUrl}}", url.toString())
      .replace("{{expiresAt}}", params.expiresAt.toISOString()),
  };
}
