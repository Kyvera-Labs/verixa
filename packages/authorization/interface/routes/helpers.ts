import { ConflictError, NotFoundError, ValidationError } from "@verixa/shared-kernel";
import type { FastifyReply, FastifyRequest } from "fastify";

import type { Role } from "../../domain/entities/role.js";
import type { UserRoleAssignment } from "../../domain/entities/user-role-assignment.js";
import { SystemRoleImmutableError } from "../../domain/errors/system-role-immutable-error.js";
import type { AuthenticatedPrincipal } from "../guards/require-permission.js";

/**
 * Standard API error envelope matching `apps/api/src/http/error-response.ts`
 *. Every failure returned by `/v1/authorization` uses this exact
 * shape so clients never need endpoint-specific error parsing.
 */
export interface StandardErrorBody {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly requestId: string;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export interface CallerIdentity {
  readonly userId: string;
  readonly orgId: string | null;
}

export type PermissionCheckFn = {
  hasPermission(userId: string, orgId: string | null, permission: string): Promise<boolean>;
};

export type RequestMaybeWithPrincipal = FastifyRequest & {
  readonly principal?: AuthenticatedPrincipal | undefined;
};

/**
 * Resolves the caller identity from `request.principal`, which only a server-side
 * authentication hook sets. Client-supplied headers such as `x-user-id` and
 * `x-organization-id` are never trusted: any caller could set them to an
 * administrator's ID and then assign roles or grant permissions, which is the
 * transport-layer bypass these routes must rule out. Until verified authentication from
 * the access token lands, these routes stay unwired in production.
 */
export function resolveCaller(request: RequestMaybeWithPrincipal): CallerIdentity | undefined {
  if (!request.principal?.userId) {
    return undefined;
  }
  return {
    userId: request.principal.userId,
    orgId: request.principal.orgId ?? null,
  };
}

export function sendStandardError(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): void {
  const body: StandardErrorBody = {
    error: {
      code,
      message,
      requestId: reply.request.id,
      ...(details === undefined ? {} : { details }),
    },
  };
  void reply.status(status).send(body);
}

/** Replies with 401 when no authenticated principal is present. */
export function sendUnauthenticated(reply: FastifyReply): void {
  sendStandardError(reply, 401, "AUTHENTICATION_FAILED", "Authentication required.");
}

/**
 * Replies with 403 Forbidden using the standard error envelope. Never leaks
 * the name of the missing permission.
 */
export function sendForbidden(reply: FastifyReply): void {
  sendStandardError(reply, 403, "FORBIDDEN", "You do not have permission to perform this action.");
}

/**
 * Belt-and-suspenders route-level permission guard.
 *
 * Returns the resolved caller identity if authorized, or `undefined` after
 * sending a 401 (no authenticated principal) or 403 response in the standard
 * error shape.
 */
export async function requireRoutePermission(
  checker: PermissionCheckFn,
  request: RequestMaybeWithPrincipal,
  reply: FastifyReply,
  permission: string,
  targetOrgId?: string | null,
): Promise<CallerIdentity | undefined> {
  const caller = resolveCaller(request);
  if (caller === undefined) {
    sendUnauthenticated(reply);
    return undefined;
  }

  // Prevent cross-organization access when caller specifies or is scoped to an org.
  if (targetOrgId !== undefined && caller.orgId !== null && targetOrgId !== caller.orgId) {
    sendForbidden(reply);
    return undefined;
  }

  const effectiveOrgId = targetOrgId !== undefined ? targetOrgId : caller.orgId;
  const allowed = await checker.hasPermission(caller.userId, effectiveOrgId, permission);
  if (!allowed) {
    sendForbidden(reply);
    return undefined;
  }

  return caller;
}

/**
 * Maps authorization use-case domain errors to the platform's standard HTTP status
 * codes and error envelope. Internal/unknown errors are logged and never
 * returned verbatim.
 */
export function sendUseCaseError(reply: FastifyReply, error: unknown): void {
  if (error instanceof NotFoundError) {
    sendStandardError(reply, 404, "NOT_FOUND", error.message);
    return;
  }
  if (error instanceof ValidationError) {
    const details =
      Object.keys(error.fieldErrors).length > 0 ? { fields: error.fieldErrors } : undefined;
    sendStandardError(reply, 400, "VALIDATION_ERROR", error.message, details);
    return;
  }
  if (error instanceof ConflictError) {
    sendStandardError(reply, 409, "CONFLICT", error.message);
    return;
  }
  if (error instanceof SystemRoleImmutableError) {
    sendStandardError(reply, 403, "SYSTEM_ROLE_IMMUTABLE", error.message);
    return;
  }

  reply.log.error({ err: error }, "unhandled error in authorization route");
  sendStandardError(reply, 500, "INTERNAL_ERROR", "An unexpected error occurred.");
}

export function serializeRole(role: Role) {
  return {
    id: role.id,
    name: role.name,
    description: role.description,
    isSystemRole: role.isSystemRole,
    permissions: Array.from(role.permissions).sort(),
  };
}

export function serializeAssignment(assignment: UserRoleAssignment) {
  return {
    id: assignment.id,
    userId: assignment.userId,
    roleId: assignment.roleId,
    orgId: assignment.orgId,
    assignedBy: assignment.assignedBy,
    assignedAt: assignment.assignedAt.toISOString(),
    expiresAt: assignment.expiresAt ? assignment.expiresAt.toISOString() : null,
  };
}
