import { buildContainer, type Container } from "@verixa/api/composition-root";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestPrismaClient, databaseAvailability } from "./helpers/database.js";
import { createHttpTestClient, type HttpTestClient } from "./helpers/http-client.js";

const available = await databaseAvailability();

const REVIEWER = { "x-user-id": "usr_reviewer", "x-org-id": "org_123" };
const MEMBER = { "x-user-id": "usr_member", "x-org-id": "org_123" };

/** Grants `verification:review` to the reviewer principal only; other lookups fall through. */
function withReviewer(base: Container): Container {
  const authorization = Object.assign(
    Object.create(base.authorization) as Container["authorization"],
    {
      hasPermission: (userId: string, _organizationId: string, permission: string) =>
        Promise.resolve(userId === REVIEWER["x-user-id"] && permission === "verification:review"),
    },
  );
  return { ...base, authorization };
}

describe.skipIf(!available)("Verification and Review Queue HTTP API", () => {
  const prisma = createTestPrismaClient();
  let container: Container;
  let client: HttpTestClient;

  beforeAll(async () => {
    container = withReviewer(buildContainer(prisma));
    client = await createHttpTestClient(container);
  }, 60_000);

  afterAll(async () => {
    await client.close();
    await prisma.$disconnect();
  }, 60_000);

  it("submits verification request successfully", async () => {
    const response = await client.request.post("/verification").set(MEMBER).send({
      subjectUserId: "user_123",
      verificationType: "identity-document",
    });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      status: "pending_evidence",
    });
  });

  it("rejects an unauthenticated caller on queue with 401", async () => {
    const response = await client.request.get("/verification/review-queue");
    expect(response.status).toBe(401);
  });

  it("rejects non-reviewer caller on queue with 403", async () => {
    const response = await client.request.get("/verification/review-queue").set(MEMBER);
    expect(response.status).toBe(403);
  });

  it("allows reviewer caller on queue", async () => {
    const response = await client.request.get("/verification/review-queue").set(REVIEWER);
    expect(response.status).toBe(200);
    expect(Array.isArray(response.body)).toBe(true);
  });

  it("allows reviewer to make a decision", async () => {
    const response = await client.request
      .post("/verification/review-queue/req_123/decision")
      .set(REVIEWER)
      .send({ decision: "approve" });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      status: "approved",
    });
  });
});
