import { InMemoryCachePort } from "@verixa/shared-kernel";
import { describe, expect, it } from "vitest";

import type { AuthorizationRepository } from "../application/authorization-repository.js";
import type { RoleAssignment, RoleRecord } from "../domain/authorization.js";

import { CachedAuthorizationRepository } from "./cached-authorization-repository.js";

class ToggleAuthorizationRepository implements AuthorizationRepository {
  permitted = true;
  permissionCalls = 0;
  readonly roles: RoleRecord[] = [
    {
      id: "role_1",
      name: "viewer",
      description: "Read only",
      isSystemRole: false,
      permissions: [],
    },
  ];

  listRoles(): Promise<RoleRecord[]> {
    return Promise.resolve([...this.roles]);
  }

  getRole(id: string): Promise<RoleRecord | undefined> {
    return Promise.resolve(this.roles.find((role) => role.id === id));
  }

  createRole(input: Omit<RoleRecord, "id" | "permissions">): Promise<RoleRecord> {
    const role: RoleRecord = { ...input, id: `role_${this.roles.length + 1}`, permissions: [] };
    this.roles.push(role);
    return Promise.resolve(role);
  }

  updateRole(id: string, input: { name?: string; description?: string }): Promise<RoleRecord> {
    const role = this.roles.find((candidate) => candidate.id === id);
    if (role === undefined) return Promise.reject(new Error("not found"));
    const updated = { ...role, ...input };
    this.roles.splice(this.roles.indexOf(role), 1, updated);
    return Promise.resolve(updated);
  }

  deleteRole(id: string): Promise<void> {
    const index = this.roles.findIndex((role) => role.id === id);
    if (index !== -1) this.roles.splice(index, 1);
    return Promise.resolve();
  }

  listPermissions(): Promise<{ id: string; key: string; description: string }[]> {
    return Promise.resolve([{ id: "perm_1", key: "documents:read", description: "Read" }]);
  }

  grantPermission(roleId: string, key: string): Promise<RoleRecord> {
    const role = this.roles.find((candidate) => candidate.id === roleId);
    if (role === undefined) return Promise.reject(new Error("not found"));
    role.permissions = [...role.permissions, key];
    return Promise.resolve(role);
  }

  revokePermission(roleId: string, key: string): Promise<RoleRecord> {
    const role = this.roles.find((candidate) => candidate.id === roleId);
    if (role === undefined) return Promise.reject(new Error("not found"));
    role.permissions = role.permissions.filter((permission) => permission !== key);
    return Promise.resolve(role);
  }

  listAssignments(): Promise<RoleAssignment[]> {
    return Promise.resolve([]);
  }

  assignRole(input: Omit<RoleAssignment, "id" | "assignedAt">): Promise<RoleAssignment> {
    return Promise.resolve({ ...input, id: "assignment_1", assignedAt: new Date() });
  }

  revokeAssignment(): Promise<void> {
    return Promise.resolve();
  }

  hasPermission(): Promise<boolean> {
    this.permissionCalls += 1;
    return Promise.resolve(this.permitted);
  }
}

describe("CachedAuthorizationRepository", () => {
  it("caches permission checks and invalidates them synchronously on assignment revocation", async () => {
    const delegate = new ToggleAuthorizationRepository();
    const cached = new CachedAuthorizationRepository(delegate, new InMemoryCachePort());

    await expect(cached.hasPermission("usr_1", "org_1", "roles:read")).resolves.toBe(true);
    await expect(cached.hasPermission("usr_1", "org_1", "roles:read")).resolves.toBe(true);
    expect(delegate.permissionCalls).toBe(1);

    delegate.permitted = false;
    await cached.revokeAssignment("assignment_1");

    await expect(cached.hasPermission("usr_1", "org_1", "roles:read")).resolves.toBe(false);
    expect(delegate.permissionCalls).toBe(2);
  });

  it("invalidates role and permission caches when a role permission changes", async () => {
    const delegate = new ToggleAuthorizationRepository();
    const cached = new CachedAuthorizationRepository(delegate, new InMemoryCachePort());

    await cached.getRole("role_1");
    await cached.listRoles();
    await cached.listPermissions();

    const updated = await cached.grantPermission("role_1", "documents:read");
    expect(updated.permissions).toEqual(["documents:read"]);

    const refreshed = await cached.getRole("role_1");
    expect(refreshed?.permissions).toEqual(["documents:read"]);
  });
});
