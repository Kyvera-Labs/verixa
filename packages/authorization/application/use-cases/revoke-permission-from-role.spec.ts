import { createId, NotFoundError, Result, ValidationError } from "@verixa/shared-kernel";
import { beforeEach, describe, expect, it } from "vitest";

import { Role, type RoleId } from "../../domain/entities/role.js";
import { SystemRoleImmutableError } from "../../domain/errors/system-role-immutable-error.js";
import { InMemoryRoleRepository } from "../../infrastructure/fakes/in-memory-role-repository.js";

import { RevokePermissionFromRole } from "./revoke-permission-from-role.js";

describe("RevokePermissionFromRole", () => {
  let roleRepository: InMemoryRoleRepository;
  let revokePermission: RevokePermissionFromRole;

  beforeEach(() => {
    roleRepository = new InMemoryRoleRepository();
    revokePermission = new RevokePermissionFromRole(roleRepository);
  });

  it("revokes an existing permission from a non-system role and persists it", async () => {
    const roleResult = Role.create({
      name: "editor",
      permissions: ["users:read", "users:write"],
    });
    expect(Result.isOk(roleResult)).toBe(true);
    if (!Result.isOk(roleResult)) return;

    await roleRepository.save(roleResult.value);

    const result = await revokePermission.execute({
      roleId: roleResult.value.id,
      permission: "users:write",
    });

    expect(Result.isOk(result)).toBe(true);
    if (Result.isOk(result)) {
      expect(result.value.hasPermission("users:write")).toBe(false);
      expect(result.value.hasPermission("users:read")).toBe(true);
    }
  });

  it("returns NotFoundError when the role does not exist", async () => {
    const missingId = createId<"RoleId">() as RoleId;
    const result = await revokePermission.execute({
      roleId: missingId,
      permission: "users:read",
    });

    expect(Result.isErr(result)).toBe(true);
    if (Result.isErr(result)) {
      expect(result.error).toBeInstanceOf(NotFoundError);
    }
  });

  it("returns ValidationError when the permission key is invalid", async () => {
    const roleResult = Role.create({ name: "viewer", permissions: ["users:read"] });
    expect(Result.isOk(roleResult)).toBe(true);
    if (!Result.isOk(roleResult)) return;

    await roleRepository.save(roleResult.value);

    const result = await revokePermission.execute({
      roleId: roleResult.value.id,
      permission: "invalid-permission",
    });

    expect(Result.isErr(result)).toBe(true);
    if (Result.isErr(result)) {
      expect(result.error).toBeInstanceOf(ValidationError);
    }
  });

  it("returns SystemRoleImmutableError when revoking from a system role", async () => {
    const roleResult = Role.create({
      name: "super-admin",
      isSystemRole: true,
      permissions: ["users:read"],
    });
    expect(Result.isOk(roleResult)).toBe(true);
    if (!Result.isOk(roleResult)) return;

    await roleRepository.save(roleResult.value);

    const result = await revokePermission.execute({
      roleId: roleResult.value.id,
      permission: "users:read",
    });

    expect(Result.isErr(result)).toBe(true);
    if (Result.isErr(result)) {
      expect(result.error).toBeInstanceOf(SystemRoleImmutableError);
    }
  });
});
