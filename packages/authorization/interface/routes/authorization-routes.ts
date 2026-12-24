import { Result } from "@verixa/shared-kernel";
import type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from "fastify";

import type { AssignPermissionToRole } from "../../application/use-cases/assign-permission-to-role.js";
import type { AssignRoleToUser } from "../../application/use-cases/assign-role-to-user.js";
import type { AuthorizeAction } from "../../application/use-cases/authorize-action.js";
import type { RevokePermissionFromRole } from "../../application/use-cases/revoke-permission-from-role.js";
import type { RevokeRoleFromUser } from "../../application/use-cases/revoke-role-from-user.js";
import type {
  PolicyFixtureSet,
  SimulatePolicy,
} from "../../application/use-cases/simulate-policy.js";
import type { OrgId, RoleId } from "../../domain/entities/role.js";
import type { UserId, UserRoleAssignmentId } from "../../domain/entities/user-role-assignment.js";
import type { AttributeBag } from "../../domain/value-objects/attribute-context.js";

import {
  requireRoutePermission,
  sendForbidden,
  sendUseCaseError,
  serializeAssignment,
  serializeRole,
  type PermissionCheckFn,
} from "./helpers.js";
import {
  AUTHORIZATION_ROUTE_SCHEMAS,
  authzAssignRoleBodyRef,
  authzAssignmentParamsRef,
  authzEvaluateBodyRef,
  authzRevokeUserRoleQueryRef,
  authzRoleParamsRef,
  authzRolePermissionBodyRef,
  authzSimulatePolicyBodyRef,
  authzUserParamsRef,
  authzUserRoleParamsRef,
} from "./schemas.js";

/**
 * Minimal catalog reader for permission listing. Keeps route handlers decoupled
 * from `PermissionRepository` internals and persistence adapters.
 */
export interface PermissionCatalogReader {
  listPermissions(): Promise<readonly { readonly key: string; readonly description?: string }[]>;
}

/**
 * Use cases and ports wired into the `/v1/authorization` REST surface.
 *
 * Route handlers translate HTTP to these use cases and back — no business
 * logic, no direct repository queries, and no Prisma access.
 */
export interface AuthorizationRouteDependencies {
  readonly permissions: PermissionCheckFn;
  readonly catalog: PermissionCatalogReader;
  readonly assignPermissionToRole: AssignPermissionToRole;
  readonly revokePermissionFromRole: RevokePermissionFromRole;
  readonly assignRoleToUser: AssignRoleToUser;
  readonly revokeRoleFromUser: RevokeRoleFromUser;
  readonly authorizeAction: AuthorizeAction;
  readonly simulatePolicy?: SimulatePolicy | undefined;
}

interface RoleParams {
  roleId: string;
}
interface UserParams {
  userId: string;
}
interface UserRoleParams {
  userId: string;
  roleId: string;
}
interface AssignmentParams {
  assignmentId: string;
}
interface RolePermissionBody {
  permission: string;
}
interface AssignRoleBody {
  roleId: string;
  orgId?: string | null;
  expiresAt?: string;
}
interface RevokeUserRoleQuery {
  orgId?: string;
}
interface EvaluateBody {
  subjectId: string;
  tenantId?: string;
  action: string;
  resourceType: string;
  resourceId: string;
  subjectAttributes?: AttributeBag;
  resourceAttributes?: AttributeBag;
  environmentAttributes?: AttributeBag;
}

/**
 * Registers the authorization REST routes under the plugin prefix
 * (mounted at `/v1/authorization` by the composition root).
 *
 * Every route enforces a belt-and-suspenders permission check before invoking
 * its use case so a misconfigured caller or transport bug cannot bypass RBAC
 * or ABAC rules.
 */
export function registerAuthorizationRoutes<TLogger extends FastifyBaseLogger>(
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression,
    RawReplyDefaultExpression,
    TLogger
  >,
  deps: AuthorizationRouteDependencies,
): void {
  for (const schema of AUTHORIZATION_ROUTE_SCHEMAS) {
    if (app.getSchema(schema.$id) === undefined) {
      app.addSchema(schema);
    }
  }

  // GET /permissions — list registered permissions in the catalog
  app.get("/permissions", async (request, reply) => {
    const caller = await requireRoutePermission(deps.permissions, request, reply, "roles:read");
    if (caller === undefined) return;

    const items = await deps.catalog.listPermissions();
    return reply.send({ items });
  });

  // POST /roles/:roleId/permissions — assign a permission to a role
  app.post<{ Params: RoleParams; Body: RolePermissionBody }>(
    "/roles/:roleId/permissions",
    {
      schema: {
        params: authzRoleParamsRef,
        body: authzRolePermissionBodyRef,
      },
    },
    async (request, reply) => {
      const caller = await requireRoutePermission(deps.permissions, request, reply, "roles:write");
      if (caller === undefined) return;

      const result = await deps.assignPermissionToRole.execute({
        roleId: request.params.roleId as RoleId,
        permission: request.body.permission,
      });
      if (Result.isErr(result)) {
        sendUseCaseError(reply, result.error);
        return;
      }
      return reply.send(serializeRole(result.value));
    },
  );

  // DELETE /roles/:roleId/permissions — revoke a permission from a role
  app.delete<{ Params: RoleParams; Body: RolePermissionBody }>(
    "/roles/:roleId/permissions",
    {
      schema: {
        params: authzRoleParamsRef,
        body: authzRolePermissionBodyRef,
      },
    },
    async (request, reply) => {
      const caller = await requireRoutePermission(deps.permissions, request, reply, "roles:write");
      if (caller === undefined) return;

      const result = await deps.revokePermissionFromRole.execute({
        roleId: request.params.roleId as RoleId,
        permission: request.body.permission,
      });
      if (Result.isErr(result)) {
        sendUseCaseError(reply, result.error);
        return;
      }
      return reply.send(serializeRole(result.value));
    },
  );

  // POST /users/:userId/roles — assign a role to a user
  app.post<{ Params: UserParams; Body: AssignRoleBody }>(
    "/users/:userId/roles",
    {
      schema: {
        params: authzUserParamsRef,
        body: authzAssignRoleBodyRef,
      },
    },
    async (request, reply) => {
      const targetOrgId = request.body.orgId !== undefined ? request.body.orgId : undefined;
      const caller = await requireRoutePermission(
        deps.permissions,
        request,
        reply,
        "roles:write",
        targetOrgId,
      );
      if (caller === undefined) return;

      const orgId = (
        request.body.orgId !== undefined ? request.body.orgId : caller.orgId
      ) as OrgId | null;

      const result = await deps.assignRoleToUser.execute({
        userId: request.params.userId as UserId,
        roleId: request.body.roleId as RoleId,
        orgId,
        assignedBy: caller.userId as UserId,
        ...(request.body.expiresAt !== undefined
          ? { expiresAt: new Date(request.body.expiresAt) }
          : {}),
      });
      if (Result.isErr(result)) {
        sendUseCaseError(reply, result.error);
        return;
      }
      return reply.code(201).send(serializeAssignment(result.value));
    },
  );

  // DELETE /users/:userId/roles/:roleId — revoke a role assignment by tuple
  app.delete<{ Params: UserRoleParams; Querystring: RevokeUserRoleQuery }>(
    "/users/:userId/roles/:roleId",
    {
      schema: {
        params: authzUserRoleParamsRef,
        querystring: authzRevokeUserRoleQueryRef,
      },
    },
    async (request, reply) => {
      const caller = await requireRoutePermission(
        deps.permissions,
        request,
        reply,
        "roles:write",
        request.query.orgId,
      );
      if (caller === undefined) return;

      const orgId = (request.query.orgId ?? caller.orgId) as OrgId | null;

      const result = await deps.revokeRoleFromUser.execute({
        userId: request.params.userId as UserId,
        roleId: request.params.roleId as RoleId,
        orgId,
      });
      if (Result.isErr(result)) {
        sendUseCaseError(reply, result.error);
        return;
      }
      return reply.code(204).send();
    },
  );

  // DELETE /assignments/:assignmentId — revoke a role assignment by ID
  app.delete<{ Params: AssignmentParams }>(
    "/assignments/:assignmentId",
    {
      schema: {
        params: authzAssignmentParamsRef,
      },
    },
    async (request, reply) => {
      const caller = await requireRoutePermission(deps.permissions, request, reply, "roles:write");
      if (caller === undefined) return;

      const result = await deps.revokeRoleFromUser.execute({
        assignmentId: request.params.assignmentId as UserRoleAssignmentId,
      });
      if (Result.isErr(result)) {
        sendUseCaseError(reply, result.error);
        return;
      }
      return reply.code(204).send();
    },
  );

  // POST /evaluate — preview an RBAC/ABAC policy evaluation decision
  app.post<{ Body: EvaluateBody }>(
    "/evaluate",
    {
      schema: {
        body: authzEvaluateBodyRef,
      },
    },
    async (request, reply) => {
      const caller = await requireRoutePermission(
        deps.permissions,
        request,
        reply,
        "roles:read",
        request.body.tenantId,
      );
      if (caller === undefined) return;

      const tenantId = request.body.tenantId ?? caller.orgId;
      if (tenantId === null) {
        sendForbidden(reply);
        return;
      }

      const decision = await deps.authorizeAction.execute({
        subjectId: request.body.subjectId,
        tenantId,
        action: request.body.action,
        resourceType: request.body.resourceType,
        resourceId: request.body.resourceId,
        ...(request.body.subjectAttributes !== undefined
          ? { subjectAttributes: request.body.subjectAttributes }
          : {}),
        ...(request.body.resourceAttributes !== undefined
          ? { resourceAttributes: request.body.resourceAttributes }
          : {}),
        ...(request.body.environmentAttributes !== undefined
          ? { environmentAttributes: request.body.environmentAttributes }
          : {}),
      });

      return reply.send({
        granted: decision.granted,
        reason: decision.reason,
        matchedPolicyIds: decision.matchedPolicyIds,
        evaluatedAt: decision.evaluatedAt.toISOString(),
      });
    },
  );

  // POST /policies/simulate — preview a policy against attribute fixtures
  if (deps.simulatePolicy !== undefined) {
    const simulatePolicy = deps.simulatePolicy;
    app.post<{ Body: PolicyFixtureSet }>(
      "/policies/simulate",
      {
        schema: {
          body: authzSimulatePolicyBodyRef,
        },
      },
      async (request, reply) => {
        const caller = await requireRoutePermission(deps.permissions, request, reply, "roles:read");
        if (caller === undefined) return;

        const result = await simulatePolicy.execute(request.body);
        if (Result.isErr(result)) {
          sendUseCaseError(reply, result.error);
          return;
        }
        return reply.send(result.value);
      },
    );
  }
}
