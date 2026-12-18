import { InMemoryCachePort } from "@verixa/shared-kernel";
import { describe, expect, it } from "vitest";

import type { RoleRepository } from "../application/ports/role-repository.js";
import { Role, type RoleId } from "../domain/entities/role.js";

import { CachedRoleRepository } from "./cached-role-repository.js";
import { InMemoryRoleRepository } from "./fakes/in-memory-role-repository.js";

class CountingRoleRepository implements RoleRepository {
  readonly calls = { findById: 0, findByName: 0, findAll: 0, save: 0, delete: 0 };

  constructor(private readonly inner: InMemoryRoleRepository) {}

  findById(id: RoleId) {
    this.calls.findById += 1;
    return this.inner.findById(id);
  }

  findByName(name: string) {
    this.calls.findByName += 1;
    return this.inner.findByName(name);
  }

  findAll() {
    this.calls.findAll += 1;
    return this.inner.findAll();
  }

  save(role: Role) {
    this.calls.save += 1;
    return this.inner.save(role);
  }

  delete(id: RoleId) {
    this.calls.delete += 1;
    return this.inner.delete(id);
  }
}

async function fixture(): Promise<{
  role: Role;
  delegate: CountingRoleRepository;
  cached: CachedRoleRepository;
}> {
  const inner = new InMemoryRoleRepository();
  const created = Role.create({ name: "viewer", permissions: ["documents:read"] });
  if (created.kind === "err") throw created.error;
  await inner.save(created.value);
  const delegate = new CountingRoleRepository(inner);
  const cached = new CachedRoleRepository(delegate, new InMemoryCachePort());
  return { role: created.value, delegate, cached };
}

describe("CachedRoleRepository", () => {
  it("populates the cache on first read and serves repeated lookups from cache", async () => {
    const { role, delegate, cached } = await fixture();

    await expect(cached.findById(role.id)).resolves.toEqual(role);
    await expect(cached.findById(role.id)).resolves.toEqual(role);
    await expect(cached.findByName("viewer")).resolves.toEqual(role);
    await expect(cached.findByName("viewer")).resolves.toEqual(role);
    await expect(cached.findAll()).resolves.toEqual([role]);
    await expect(cached.findAll()).resolves.toEqual([role]);

    expect(delegate.calls.findById).toBe(1);
    expect(delegate.calls.findByName).toBe(1);
    expect(delegate.calls.findAll).toBe(1);
  });

  it("invalidates the affected entries synchronously when a role is updated", async () => {
    const { role, delegate, cached } = await fixture();
    await cached.findById(role.id);
    await cached.findByName("viewer");
    await cached.findAll();

    role.grant("documents:write");
    await cached.save(role);

    const updated = await cached.findById(role.id);
    expect(updated?.hasPermission("documents:write")).toBe(true);
    expect(delegate.calls.findById).toBe(3);
  });

  it("invalidates the old name key when a role is renamed", async () => {
    const { role, cached } = await fixture();
    await cached.findByName("viewer");

    role.rename("reviewer");
    await cached.save(role);

    await expect(cached.findByName("viewer")).resolves.toBeUndefined();
    await expect(cached.findByName("reviewer")).resolves.toEqual(role);
  });

  it("invalidates cached entries when a role is deleted", async () => {
    const { role, cached } = await fixture();
    await cached.findById(role.id);
    await cached.findByName("viewer");
    await cached.findAll();

    await cached.delete(role.id);

    await expect(cached.findById(role.id)).resolves.toBeUndefined();
    await expect(cached.findByName("viewer")).resolves.toBeUndefined();
    await expect(cached.findAll()).resolves.toEqual([]);
  });
});
