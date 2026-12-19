import { Result } from "@verixa/shared-kernel";
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from "fastify";

import type { Container } from "../composition-root.js";
import { sendApiError, sendDomainError } from "../http/error-response.js";
import { registerZodSchema } from "../openapi/zod-registry.js";

import {
  updateNotificationPreferencesBodyZod,
  type UpdateNotificationPreferencesBody,
} from "./schemas/notification-preference-schemas.js";

function resolveAuthenticatedUserId(
  request: FastifyRequest,
  reply: FastifyReply,
): string | undefined {
  const raw = request.headers["x-user-id"];
  const userId = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  if (userId === undefined || userId.length === 0) {
    sendApiError(reply, "AUTHENTICATION_FAILED", "Authentication required.");
    return undefined;
  }
  return userId;
}

/**
 * Registers `/me/notification-preferences` endpoints for reading and updating
 * the authenticated user's notification category and channel preferences.
 */
export function registerNotificationPreferenceRoutes<TLogger extends FastifyBaseLogger>(
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression,
    RawReplyDefaultExpression,
    TLogger
  >,
  container: Container,
): void {
  const updateBodySchema = registerZodSchema(
    app,
    "UpdateNotificationPreferencesBody",
    updateNotificationPreferencesBodyZod,
  );

  app.get("/notification-preferences", async (request, reply) => {
    const userId = resolveAuthenticatedUserId(request, reply);
    if (userId === undefined) {
      return;
    }

    const preferences = await container.notifications.getPreferences.execute(userId);
    await reply.status(200).send({
      preferences: preferences.map((pref) => ({
        category: pref.category,
        channel: pref.channel,
        enabled: pref.enabled,
        updatedAt: pref.updatedAt.toISOString(),
      })),
    });
  });

  app.put<{ Body: UpdateNotificationPreferencesBody }>(
    "/notification-preferences",
    { schema: { body: updateBodySchema } },
    async (request, reply) => {
      const userId = resolveAuthenticatedUserId(request, reply);
      if (userId === undefined) {
        return;
      }

      const result = await container.notifications.updatePreferences.execute({
        userId,
        updates: request.body.preferences,
      });

      if (Result.isErr(result)) {
        sendDomainError(reply, result.error);
        return;
      }

      await reply.status(200).send({
        preferences: result.value.map((pref) => ({
          category: pref.category,
          channel: pref.channel,
          enabled: pref.enabled,
          updatedAt: pref.updatedAt.toISOString(),
        })),
      });
    },
  );
}
