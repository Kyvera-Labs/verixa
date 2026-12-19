import {
  GetNotificationPreferences,
  InMemoryNotificationPreferenceRepository,
  UpdateNotificationPreferences,
} from "@verixa/notifications";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import type { Container } from "../composition-root.js";

import { registerNotificationPreferenceRoutes } from "./notification-preferences.js";

function createTestApp() {
  const repository = new InMemoryNotificationPreferenceRepository();
  const container = {
    notifications: {
      worker: undefined,
      getPreferences: new GetNotificationPreferences(repository),
      updatePreferences: new UpdateNotificationPreferences(repository),
    },
  } as unknown as Container;

  const app = Fastify();
  app.register(
    (scope) => {
      registerNotificationPreferenceRoutes(scope, container);
    },
    { prefix: "/me" },
  );
  return app;
}

describe("Notification preference routes (/me/notification-preferences)", () => {
  it("rejects unauthenticated requests with 401", async () => {
    const app = createTestApp();
    await app.ready();

    const res = await app.inject({
      method: "GET",
      url: "/me/notification-preferences",
    });

    expect(res.statusCode).toBe(401);
  });

  it("returns default preferences on GET for a user without stored overrides", async () => {
    const app = createTestApp();
    await app.ready();

    const res = await app.inject({
      method: "GET",
      url: "/me/notification-preferences",
      headers: { "x-user-id": "usr_1" },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json<{
      preferences: Array<{ category: string; channel: string; enabled: boolean }>;
    }>();
    expect(body.preferences.length).toBeGreaterThan(0);
    expect(body.preferences.some((p) => p.category === "security" && p.enabled === true)).toBe(
      true,
    );
  });

  it("persists updates on PUT and reflects them on subsequent GET", async () => {
    const app = createTestApp();
    await app.ready();

    const putRes = await app.inject({
      method: "PUT",
      url: "/me/notification-preferences",
      headers: { "x-user-id": "usr_2" },
      payload: {
        preferences: [
          { category: "marketing", channel: "email", enabled: true },
          { category: "product", channel: "webhook", enabled: false },
        ],
      },
    });

    expect(putRes.statusCode).toBe(200);

    const getRes = await app.inject({
      method: "GET",
      url: "/me/notification-preferences",
      headers: { "x-user-id": "usr_2" },
    });

    expect(getRes.statusCode).toBe(200);
    const body = getRes.json<{
      preferences: Array<{ category: string; channel: string; enabled: boolean }>;
    }>();

    const marketingEmail = body.preferences.find(
      (p) => p.category === "marketing" && p.channel === "email",
    );
    const productWebhook = body.preferences.find(
      (p) => p.category === "product" && p.channel === "webhook",
    );
    expect(marketingEmail?.enabled).toBe(true);
    expect(productWebhook?.enabled).toBe(false);
  });

  it("rejects disabling a non-suppressible category (security) with 400", async () => {
    const app = createTestApp();
    await app.ready();

    const putRes = await app.inject({
      method: "PUT",
      url: "/me/notification-preferences",
      headers: { "x-user-id": "usr_3" },
      payload: {
        preferences: [{ category: "security", channel: "email", enabled: false }],
      },
    });

    expect(putRes.statusCode).toBe(400);
    const body = putRes.json<{ error: { code: string } }>();
    expect(body.error.code).toBe("VALIDATION_ERROR");
  });
});
