import { NotFoundError, Result, ValidationError } from "@verixa/shared-kernel";

import type { Role, RoleId } from "../../domain/entities/role.js";
import { PermissionMatcher } from "../../domain/services/permission-matcher.js";
import { Permission } from "../../domain/value-objects/permission.js";
import type { AuthorizationDecisionCacheInvalidator } from "../ports/authorization-decision-cache-invalidator.js";
import type { PermissionRepository } from "../ports/permission-repository.js";
import type { RoleRepository } from "../ports/role-repository.js";

export interface AssignPermissionToRoleCommand {
  readonly roleId: RoleId;
  readonly permission: string;
}

export type AssignPermissionToRoleError = NotFoundError | ValidationError;

/**
 * Orchestrates assigning a permission to a Role.
 *
 * Enforces cross-aggregate catalog validation: verifies that the target permission exists in
 * the authoritative `PermissionRepository` catalog before modifying the `Role` aggregate.
 */
export class AssignPermissionToRole {
  constructor(
    private readonly roleRepository: RoleRepository,
    private readonly permissionRepository: PermissionRepository,
    private readonly cacheInvalidator?: AuthorizationDecisionCacheInvalidator,
  ) {}

  async execute(
    command: AssignPermissionToRoleCommand,
  ): Promise<Result<Role, AssignPermissionToRoleError>> {
    const role = await this.roleRepository.findById(command.roleId);
    if (role === undefined) {
      return Result.err(new NotFoundError(`Role with ID "${command.roleId}" was not found.`));
    }

    const permissionResult = Permission.create(command.permission);
    if (Result.isErr(permissionResult)) {
      return permissionResult;
    }

    const permission = permissionResult.value;

    if (PermissionMatcher.isGlobalWildcard(permission) && !role.isSystemRole) {
      return Result.err(
        new ValidationError('Global wildcard "*:*" can only be granted to system roles.', {
          permission: ["system_role_only"],
        }),
      );
    }

    const catalogPermission = await this.permissionRepository.findByKey(permission.key);
    if (catalogPermission === undefined) {
      return Result.err(
        new ValidationError(
          `Permission "${permission.key}" is not registered in the system catalog.`,
          { permission: ["unregistered_permission"] },
        ),
      );
    }

    role.grant(permission);
    await this.roleRepository.save(role);
    await this.cacheInvalidator?.invalidatePermissionDecisions();

    return Result.ok(role);
  }
}
