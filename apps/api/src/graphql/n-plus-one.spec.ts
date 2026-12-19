import type { OrganizationId, User } from "@verixa/identity";
import { asId, Result } from "@verixa/shared-kernel";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import type { Container } from "../composition-root.js";

import { registerGraphQLServer } from "./server.js";

function makeOrg(id: string, ownerId: string) {
  const now = new Date("2026-12-17T00:00:00.000Z");
  return {
    id: asId<"OrganizationId">(id),
    name: `Org ${id}`,
    slug: `org-${id}`,
    ownerId: asId<"UserId">(ownerId),
    status: "active",
    createdAt: now,
    updatedAt: now,
  };
}

function makeUser(id: string): User {
  const now = new Date("2026-12-17T00:00:00.000Z");
  return {
    id: asId<"UserId">(id),
    email: { value: `${id}@example.com` },
    displayName: { value: `User ${id}` },
    personName: undefined,
    status: "active",
    createdAt: now,
    updatedAt: now,
    deletedAt: undefined,
  } as unknown as User;
}

describe("GraphQL N+1 query elimination (#399)", () => {
  it("issues a constant O(1) batched query count for Organization.users regardless of collection size", async () => {
    for (const orgCount of [2, 20]) {
      const orgs = Array.from({ length: orgCount }, (_, i) => makeOrg(`org_${i}`, "owner_1"));
      const usersByOrg = new Map<OrganizationId, User[]>(
        orgs.map((o) => [o.id, [makeUser(`usr_${o.id}`)]]),
      );

      const getUsersByOrganizationIds = vi.fn(() => Promise.resolve(Result.ok(usersByOrg)));
      const getUser = vi.fn(() => Promise.resolve(Result.ok(makeUser("owner_1"))));

      const container = {
        identity: {
          listOrganizations: { execute: () => Promise.resolve(Result.ok(orgs)) },
          getUsersByOrganizationIds: { execute: getUsersByOrganizationIds },
          getUser: { execute: getUser },
        },
      } as unknown as Container;

      const app = Fastify({ logger: false });
      await registerGraphQLServer(app, { container });
      await app.ready();

      const res = await app.inject({
        method: "POST",
        url: "/graphql",
        payload: {
          query: "{ organizations { id name users { id displayName } owner { id displayName } } }",
        },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json<{ data: { organizations: Array<{ id: string; users: unknown[] }> } }>();
      expect(body.data.organizations).toHaveLength(orgCount);
      // Bounded O(1) calls regardless of whether orgCount is 2 or 20:
      expect(getUsersByOrganizationIds).toHaveBeenCalledTimes(1);
      expect(getUser).toHaveBeenCalledTimes(1);

      await app.close();
    }
  });
});
