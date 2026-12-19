import Fastify, { type FastifyInstance } from "fastify";
import supertest from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { registerPolicyTemplateRoutes } from "./policy-template-routes.js";

describe("policy template routes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = Fastify();
    registerPolicyTemplateRoutes(app, {
      permissions: {
        hasPermission: (userId, orgId, permission) =>
          Promise.resolve(
            orgId === "org_a" &&
              ((userId === "admin" && permission.startsWith("policy-templates:")) ||
                (userId === "reader" && permission === "policy-templates:read")),
          ),
      },
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it("lists the catalog and instantiates a draft", async () => {
    const list = await supertest(app.server)
      .get("/organizations/org_a/policy-templates")
      .set("x-user-id", "reader")
      .expect(200);
    const items = (list.body as { items: { id: string; version: number }[] }).items;
    expect(items.length).toBeGreaterThan(0);
    expect(items[0]?.version).toBe(1);

    const created = await supertest(app.server)
      .post(`/organizations/org_a/policy-templates/${items[0]?.id ?? ""}/instantiate`)
      .set("x-user-id", "admin")
      .send({})
      .expect(201);
    const body = created.body as { status: string; template: { id: string } };
    expect(body.status).toBe("draft");
    expect(body.template.id).toBe(items[0]?.id);
  });

  it("denies readers instantiation and unknown templates 404/422", async () => {
    await supertest(app.server)
      .post("/organizations/org_a/policy-templates/require-mfa-for-admins/instantiate")
      .set("x-user-id", "reader")
      .send({})
      .expect(403);
    await supertest(app.server)
      .get("/organizations/org_a/policy-templates/nope")
      .set("x-user-id", "reader")
      .expect(404);
    await supertest(app.server).get("/organizations/org_a/policy-templates").expect(403);
  });

  it("gets one template, instantiates with a name, and rejects unknown instantiation", async () => {
    const one = await supertest(app.server)
      .get("/organizations/org_a/policy-templates/deny-stale-sessions")
      .set("x-user-id", "reader")
      .expect(200);
    expect((one.body as { id: string }).id).toBe("deny-stale-sessions");

    const named = await supertest(app.server)
      .post("/organizations/org_a/policy-templates/deny-stale-sessions/instantiate")
      .set("x-user-id", "admin")
      .send({ name: "Our stale session rule" })
      .expect(201);
    expect((named.body as { name: string }).name).toBe("Our stale session rule");

    const unknown = await supertest(app.server)
      .post("/organizations/org_a/policy-templates/nope/instantiate")
      .set("x-user-id", "admin")
      .send({})
      .expect(400);
    expect((unknown.body as { error: { code: string } }).error.code).toBeDefined();

    await supertest(app.server)
      .get("/organizations/org_a/policy-templates")
      .set("x-user-id", "")
      .expect(403);
    await supertest(app.server)
      .get("/organizations/org_b/policy-templates")
      .set("x-user-id", "admin")
      .expect(403);
  });
});
