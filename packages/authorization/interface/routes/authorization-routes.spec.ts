import { Result } from "@verixa/shared-kernel";
import Fastify, { type FastifyInstance } from "fastify";
import supertest from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthorizationEvaluator } from "../../application/ports/authorization-evaluator.js";
import type {
  PolicySimulationEngine,
  PolicySimulationRun,
  PolicySource,
} from "../../application/ports/policy-simulation-engine.js";
import { AssignPermissionToRole } from "../../application/use-cases/assign-permission-to-role.js";
import { AssignRoleToUser } from "../../application/use-cases/assign-role-to-user.js";
import { AuthorizeAction } from "../../application/use-cases/authorize-action.js";
import { RevokePermissionFromRole } from "../../application/use-cases/revoke-permission-from-role.js";
import { RevokeRoleFromUser } from "../../application/use-cases/revoke-role-from-user.js";
import { SimulatePolicy } from "../../application/use-cases/simulate-policy.js";
import type { AuthorizationRequest } from "../../domain/attribute-context.js";
import type { PolicyId } from "../../domain/entities/policy.js";
import { Role, type OrgId } from "../../domain/entities/role.js";
import { UserRoleAssignment, type UserId } from "../../domain/entities/user-role-assignment.js";
import { Permission } from "../../domain/value-objects/permission.js";
import { InMemoryPermissionRepository } from "../../infrastructure/fakes/in-memory-permission-repository.js";
import { InMemoryRoleRepository } from "../../infrastructure/fakes/in-memory-role-repository.js";
import { InMemoryUserRoleAssignmentRepository } from "../../infrastructure/fakes/in-memory-user-role-assignment-repository.js";
import type { AuthenticatedPrincipal } from "../guards/require-permission.js";

import {
  registerAuthorizationRoutes,
  type AuthorizationRouteDependencies,
} from "./authorization-routes.js";

interface ErrorJson {
  error: {
    code: string;
    message: string;
    requestId: string;
    details?: Record<string, unknown>;
  };
}

function unwrap<T, E extends Error>(result: Result<T, E>): T {
  if (Result.isErr(result)) throw result.error;
  return result.value;
}

interface PermissionListJson {
  items: Array<{ key: string; description?: string }>;
}

interface RoleJson {
  id: string;
  name: string;
  description: string;
  isSystemRole: boolean;
  permissions: string[];
}

interface AssignmentJson {
  id: string;
  userId: string;
  roleId: string;
  orgId: string | null;
  assignedBy: string;
  assignedAt: string;
  expiresAt: string | null;
}

interface DecisionJson {
  granted: boolean;
  reason: string;
  matchedPolicyIds: string[];
  evaluatedAt: string;
}

interface SimulationJson {
  policyLabel: string;
  passed: number;
  failed: number;
  success: boolean;
}

function expectStandardForbidden(body: unknown, forbiddenSecretTerms: string[] = []): void {
  const parsed = body as ErrorJson;
  expect(parsed.error).toBeDefined();
  expect(parsed.error.code).toBe("FORBIDDEN");
  expect(typeof parsed.error.message).toBe("string");
  expect(typeof parsed.error.requestId).toBe("string");
  expect(parsed.error.requestId.length).toBeGreaterThan(0);
  for (const term of forbiddenSecretTerms) {
    expect(parsed.error.message).not.toContain(term);
  }
}

describe("Authorization REST routes (/v1/authorization)", () => {
  let app: FastifyInstance;
  let roleRepo: InMemoryRoleRepository;
  let permRepo: InMemoryPermissionRepository;
  let assignmentRepo: InMemoryUserRoleAssignmentRepository;
  let customRole: Role;
  let systemRole: Role;
  let grantedPermissions: Map<string, Set<string>>;
  let authorizeEvaluator: AuthorizationEvaluator;
  let simulateEngine: PolicySimulationEngine;
  let deps: AuthorizationRouteDependencies;
  let injectedPrincipal: AuthenticatedPrincipal | undefined;
  /**
   * Stands in for the server-side authentication hook that will populate
   * `request.principal`: the test headers below are read only by
   * this hook, never by the routes. Switch it off to prove that a bare
   * `x-user-id` header is not trusted.
   */
  let authenticateFromTestHeaders: boolean;

  const adminHeaders = {
    "x-user-id": "usr_admin",
    "x-organization-id": "org_a",
  };
  const viewerHeaders = {
    "x-user-id": "usr_viewer",
    "x-organization-id": "org_a",
  };
  const nobodyHeaders = {
    "x-user-id": "usr_nobody",
    "x-organization-id": "org_a",
  };

  beforeEach(async () => {
    roleRepo = new InMemoryRoleRepository();
    permRepo = new InMemoryPermissionRepository();
    assignmentRepo = new InMemoryUserRoleAssignmentRepository();

    const pRead = unwrap(Permission.create("roles:read"));
    const pWrite = unwrap(Permission.create("roles:write"));
    const pDocsRead = unwrap(Permission.create("docs:read"));
    await permRepo.save(pRead);
    await permRepo.save(pWrite);
    await permRepo.save(pDocsRead);

    customRole = unwrap(
      Role.create({
        name: "editor",
        description: "Editor role",
        isSystemRole: false,
        permissions: [pRead],
      }),
    );
    systemRole = unwrap(
      Role.create({
        name: "super-admin",
        description: "System role",
        isSystemRole: true,
        permissions: [pRead, pWrite],
      }),
    );
    await roleRepo.save(customRole);
    await roleRepo.save(systemRole);

    grantedPermissions = new Map<string, Set<string>>([
      ["usr_admin:org_a", new Set(["roles:read", "roles:write"])],
      ["usr_viewer:org_a", new Set(["roles:read"])],
      ["usr_nobody:org_a", new Set()],
    ]);

    authorizeEvaluator = {
      authorize: vi.fn((req: AuthorizationRequest) =>
        Promise.resolve({
          effect: req.action === "docs:read" ? ("PERMIT" as const) : ("DENY" as const),
          source: "abac" as const,
          reason: req.action === "docs:read" ? "Allowed by policy" : "Denied by policy",
          matchedPolicyIds: req.action === "docs:read" ? (["pol_1" as PolicyId] as const) : [],
        }),
      ),
    };

    simulateEngine = {
      simulate: vi.fn((policy: PolicySource): Promise<PolicySimulationRun> =>
        Promise.resolve({
          policyLabel: policy.kind === "stored" ? `${policy.ref}@1` : policy.label,
          combinedEffect: "PERMIT",
          combiningAlgorithm: "deny-overrides",
          matchedPolicyIds: ["pol_1"],
          rules: [],
        }),
      ),
    };

    deps = {
      permissions: {
        hasPermission: (userId, orgId, permission) => {
          const key = `${userId}:${orgId ?? ""}`;
          return Promise.resolve(grantedPermissions.get(key)?.has(permission) ?? false);
        },
      },
      catalog: {
        listPermissions: () =>
          Promise.resolve([
            { key: "roles:read", description: "View roles" },
            { key: "roles:write", description: "Manage roles" },
            { key: "docs:read", description: "Read documents" },
          ]),
      },
      assignPermissionToRole: new AssignPermissionToRole(roleRepo, permRepo),
      revokePermissionFromRole: new RevokePermissionFromRole(roleRepo),
      assignRoleToUser: new AssignRoleToUser(assignmentRepo, roleRepo),
      revokeRoleFromUser: new RevokeRoleFromUser(assignmentRepo),
      authorizeAction: new AuthorizeAction(authorizeEvaluator),
      simulatePolicy: new SimulatePolicy(simulateEngine),
    };

    injectedPrincipal = undefined;
    authenticateFromTestHeaders = true;
    app = Fastify({
      logger: false,
      ajv: {
        customOptions: {
          removeAdditional: false,
        },
      },
    });
    app.addHook("onRequest", (request, _reply, done) => {
      const target = request as unknown as { principal?: AuthenticatedPrincipal };
      if (injectedPrincipal !== undefined) {
        target.principal = injectedPrincipal;
      } else if (authenticateFromTestHeaders) {
        const userId = request.headers["x-user-id"];
        const orgId = request.headers["x-organization-id"];
        if (typeof userId === "string") {
          target.principal = {
            userId: userId as UserId,
            orgId: typeof orgId === "string" ? (orgId as OrgId) : null,
          };
        }
      }
      done();
    });
    app.register(
      (scope) => {
        registerAuthorizationRoutes(scope, deps);
      },
      { prefix: "/v1/authorization" },
    );
    await app.ready();
  });

  describe("GET /v1/authorization/permissions", () => {
    it("lists catalog permissions for an authorized caller", async () => {
      const res = await supertest(app.server)
        .get("/v1/authorization/permissions")
        .set(viewerHeaders);

      expect(res.status).toBe(200);
      const body = res.body as PermissionListJson;
      expect(body.items).toHaveLength(3);
      expect(body.items.map((p) => p.key)).toContain("docs:read");
    });

    it("insufficient permission returns 403 with standard error shape", async () => {
      const res = await supertest(app.server)
        .get("/v1/authorization/permissions")
        .set(nobodyHeaders);

      expect(res.status).toBe(403);
      expectStandardForbidden(res.body, ["roles:read"]);
    });

    it("missing identity returns 401 with standard error shape", async () => {
      const res = await supertest(app.server).get("/v1/authorization/permissions");

      expect(res.status).toBe(401);
      const body = res.body as { error: { code: string; message: string; requestId: string } };
      expect(body.error.code).toBe("AUTHENTICATION_FAILED");
      expect(typeof body.error.requestId).toBe("string");
    });
  });

  describe("POST /v1/authorization/roles/:roleId/permissions", () => {
    it("assigns a registered permission to a role", async () => {
      const res = await supertest(app.server)
        .post(`/v1/authorization/roles/${customRole.id}/permissions`)
        .set(adminHeaders)
        .send({ permission: "docs:read" });

      expect(res.status).toBe(200);
      const body = res.body as RoleJson;
      expect(body.id).toBe(customRole.id);
      expect(body.permissions).toContain("docs:read");
    });

    it("rejects unknown fields in body before invoking the use case", async () => {
      const spy = vi.spyOn(deps.assignPermissionToRole, "execute");
      const res = await supertest(app.server)
        .post(`/v1/authorization/roles/${customRole.id}/permissions`)
        .set(adminHeaders)
        .send({ permission: "docs:read", extra: true });

      expect(res.status).toBe(400);
      expect(spy).not.toHaveBeenCalled();
    });

    it("returns 400 VALIDATION_ERROR for an unregistered permission", async () => {
      const res = await supertest(app.server)
        .post(`/v1/authorization/roles/${customRole.id}/permissions`)
        .set(adminHeaders)
        .send({ permission: "unknown:action" });

      expect(res.status).toBe(400);
      expect((res.body as ErrorJson).error.code).toBe("VALIDATION_ERROR");
      expect((res.body as ErrorJson).error.requestId).toBeDefined();
    });

    it("returns 404 NOT_FOUND for a missing role", async () => {
      const res = await supertest(app.server)
        .post("/v1/authorization/roles/missing_role/permissions")
        .set(adminHeaders)
        .send({ permission: "docs:read" });

      expect(res.status).toBe(404);
      expect((res.body as ErrorJson).error.code).toBe("NOT_FOUND");
    });

    it("insufficient permission returns 403 with standard error shape", async () => {
      const spy = vi.spyOn(deps.assignPermissionToRole, "execute");
      const res = await supertest(app.server)
        .post(`/v1/authorization/roles/${customRole.id}/permissions`)
        .set(viewerHeaders)
        .send({ permission: "docs:read" });

      expect(res.status).toBe(403);
      expectStandardForbidden(res.body, ["roles:write"]);
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe("DELETE /v1/authorization/roles/:roleId/permissions", () => {
    it("revokes a permission from a custom role", async () => {
      const res = await supertest(app.server)
        .delete(`/v1/authorization/roles/${customRole.id}/permissions`)
        .set(adminHeaders)
        .send({ permission: "roles:read" });

      expect(res.status).toBe(200);
      expect((res.body as RoleJson).permissions).not.toContain("roles:read");
    });

    it("returns 403 SYSTEM_ROLE_IMMUTABLE when mutating a system role", async () => {
      const res = await supertest(app.server)
        .delete(`/v1/authorization/roles/${systemRole.id}/permissions`)
        .set(adminHeaders)
        .send({ permission: "roles:read" });

      expect(res.status).toBe(403);
      expect((res.body as ErrorJson).error.code).toBe("SYSTEM_ROLE_IMMUTABLE");
    });

    it("insufficient permission returns 403 with standard error shape", async () => {
      const spy = vi.spyOn(deps.revokePermissionFromRole, "execute");
      const res = await supertest(app.server)
        .delete(`/v1/authorization/roles/${customRole.id}/permissions`)
        .set(viewerHeaders)
        .send({ permission: "roles:read" });

      expect(res.status).toBe(403);
      expectStandardForbidden(res.body, ["roles:write"]);
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe("POST /v1/authorization/users/:userId/roles", () => {
    it("assigns a role to a user within the caller's organization", async () => {
      const res = await supertest(app.server)
        .post("/v1/authorization/users/usr_target/roles")
        .set(adminHeaders)
        .send({ roleId: customRole.id, orgId: "org_a" });

      expect(res.status).toBe(201);
      const body = res.body as AssignmentJson;
      expect(body.userId).toBe("usr_target");
      expect(body.roleId).toBe(customRole.id);
      expect(body.orgId).toBe("org_a");
      expect(body.assignedBy).toBe("usr_admin");
    });

    it("rejects cross-organization role assignment with 403 standard error shape", async () => {
      const res = await supertest(app.server)
        .post("/v1/authorization/users/usr_target/roles")
        .set(adminHeaders)
        .send({ roleId: customRole.id, orgId: "org_other" });

      expect(res.status).toBe(403);
      expectStandardForbidden(res.body);
    });

    it("rejects a bare x-user-id header with 401 when no principal is authenticated", async () => {
      authenticateFromTestHeaders = false;
      const spy = vi.spyOn(deps.assignRoleToUser, "execute");
      const res = await supertest(app.server)
        .post("/v1/authorization/users/usr_target/roles")
        .set(adminHeaders) // spoofed admin identity, no authenticated principal
        .send({ roleId: customRole.id, orgId: "org_a" });

      expect(res.status).toBe(401);
      expect((res.body as { error: { code: string } }).error.code).toBe("AUTHENTICATION_FAILED");
      expect(spy).not.toHaveBeenCalled();
    });

    it("prefers verified request.principal over spoofed x-user-id header", async () => {
      injectedPrincipal = { userId: "usr_nobody" as UserId, orgId: "org_a" as OrgId };
      const res = await supertest(app.server)
        .post("/v1/authorization/users/usr_target/roles")
        .set(adminHeaders) // spoofed admin header must be ignored
        .send({ roleId: customRole.id, orgId: "org_a" });

      expect(res.status).toBe(403);
      expectStandardForbidden(res.body);
    });

    it("insufficient permission returns 403 with standard error shape", async () => {
      const spy = vi.spyOn(deps.assignRoleToUser, "execute");
      const res = await supertest(app.server)
        .post("/v1/authorization/users/usr_target/roles")
        .set(viewerHeaders)
        .send({ roleId: customRole.id });

      expect(res.status).toBe(403);
      expectStandardForbidden(res.body, ["roles:write"]);
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe("DELETE /v1/authorization/users/:userId/roles/:roleId", () => {
    it("revokes an active role assignment by tuple", async () => {
      const assignment = unwrap(
        UserRoleAssignment.create({
          userId: "usr_target" as UserId,
          roleId: customRole.id,
          orgId: "org_a" as OrgId,
          assignedBy: "usr_admin" as UserId,
        }),
      );
      await assignmentRepo.save(assignment);

      const res = await supertest(app.server)
        .delete(`/v1/authorization/users/usr_target/roles/${customRole.id}?orgId=org_a`)
        .set(adminHeaders);

      expect(res.status).toBe(204);
    });

    it("returns 404 when no matching assignment exists", async () => {
      const res = await supertest(app.server)
        .delete(`/v1/authorization/users/usr_target/roles/${customRole.id}?orgId=org_a`)
        .set(adminHeaders);

      expect(res.status).toBe(404);
      expect((res.body as ErrorJson).error.code).toBe("NOT_FOUND");
    });

    it("rejects cross-organization revocation with 403 standard error shape", async () => {
      const res = await supertest(app.server)
        .delete(`/v1/authorization/users/usr_target/roles/${customRole.id}?orgId=org_other`)
        .set(adminHeaders);

      expect(res.status).toBe(403);
      expectStandardForbidden(res.body);
    });

    it("insufficient permission returns 403 with standard error shape", async () => {
      const res = await supertest(app.server)
        .delete(`/v1/authorization/users/usr_target/roles/${customRole.id}?orgId=org_a`)
        .set(viewerHeaders);

      expect(res.status).toBe(403);
      expectStandardForbidden(res.body, ["roles:write"]);
    });
  });

  describe("DELETE /v1/authorization/assignments/:assignmentId", () => {
    it("revokes an assignment by ID", async () => {
      const assignment = unwrap(
        UserRoleAssignment.create({
          userId: "usr_target" as UserId,
          roleId: customRole.id,
          orgId: "org_a" as OrgId,
          assignedBy: "usr_admin" as UserId,
        }),
      );
      await assignmentRepo.save(assignment);

      const res = await supertest(app.server)
        .delete(`/v1/authorization/assignments/${assignment.id}`)
        .set(adminHeaders);

      expect(res.status).toBe(204);
    });

    it("insufficient permission returns 403 with standard error shape", async () => {
      const res = await supertest(app.server)
        .delete("/v1/authorization/assignments/asgn_123")
        .set(viewerHeaders);

      expect(res.status).toBe(403);
      expectStandardForbidden(res.body, ["roles:write"]);
    });
  });

  describe("POST /v1/authorization/evaluate", () => {
    it("returns the evaluation preview decision for an authorized caller", async () => {
      const res = await supertest(app.server)
        .post("/v1/authorization/evaluate")
        .set(viewerHeaders)
        .send({
          subjectId: "usr_alice",
          action: "docs:read",
          resourceType: "document",
          resourceId: "doc_1",
        });

      expect(res.status).toBe(200);
      const body = res.body as DecisionJson;
      expect(body.granted).toBe(true);
      expect(body.matchedPolicyIds).toEqual(["pol_1"]);
      expect(typeof body.reason).toBe("string");
      expect(typeof body.evaluatedAt).toBe("string");
    });

    it("rejects cross-organization evaluation preview with 403 standard error shape", async () => {
      const res = await supertest(app.server)
        .post("/v1/authorization/evaluate")
        .set(viewerHeaders)
        .send({
          subjectId: "usr_alice",
          tenantId: "org_other",
          action: "docs:read",
          resourceType: "document",
          resourceId: "doc_1",
        });

      expect(res.status).toBe(403);
      expectStandardForbidden(res.body);
    });

    it("insufficient permission returns 403 with standard error shape", async () => {
      const spy = vi.spyOn(deps.authorizeAction, "execute");
      const res = await supertest(app.server)
        .post("/v1/authorization/evaluate")
        .set(nobodyHeaders)
        .send({
          subjectId: "usr_alice",
          action: "docs:read",
          resourceType: "document",
          resourceId: "doc_1",
        });

      expect(res.status).toBe(403);
      expectStandardForbidden(res.body, ["roles:read"]);
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe("POST /v1/authorization/policies/simulate", () => {
    it("returns a simulation report for valid fixtures", async () => {
      const res = await supertest(app.server)
        .post("/v1/authorization/policies/simulate")
        .set(viewerHeaders)
        .send({
          policy: { kind: "stored", ref: "document-access" },
          fixtures: [
            {
              name: "owner may read",
              expectedEffect: "PERMIT",
              context: { subject: { id: "u1" }, resource: { id: "d1" }, action: { name: "read" } },
            },
          ],
        });

      expect(res.status).toBe(200);
      const body = res.body as SimulationJson;
      expect(body.policyLabel).toBe("document-access@1");
      expect(body.passed).toBe(1);
      expect(body.failed).toBe(0);
      expect(body.success).toBe(true);
    });

    it("returns 400 VALIDATION_ERROR when fixtures array is empty", async () => {
      const res = await supertest(app.server)
        .post("/v1/authorization/policies/simulate")
        .set(viewerHeaders)
        .send({
          policy: { kind: "stored", ref: "document-access" },
          fixtures: [],
        });

      expect(res.status).toBe(400);
      expect((res.body as ErrorJson).error.code).toBe("VALIDATION_ERROR");
      expect((res.body as ErrorJson).error.details).toBeDefined();
    });

    it("insufficient permission returns 403 with standard error shape", async () => {
      const res = await supertest(app.server)
        .post("/v1/authorization/policies/simulate")
        .set(nobodyHeaders)
        .send({
          policy: { kind: "stored", ref: "document-access" },
          fixtures: [
            {
              name: "owner may read",
              expectedEffect: "PERMIT",
              context: { subject: { id: "u1" }, resource: { id: "d1" }, action: { name: "read" } },
            },
          ],
        });

      expect(res.status).toBe(403);
      expectStandardForbidden(res.body, ["roles:read"]);
    });
  });
});
