import { InMemoryCachePort } from "@verixa/shared-kernel";
import { describe, expect, it } from "vitest";

import { Permission } from "../domain/value-objects/permission.js";

import { CachedPermissionRepository } from "./cached-permission-repository.js";
import { InMemoryPermissionRepository } from "./fakes/in-memory-permission-repository.js";

describe("CachedPermissionRepository", () => {
  it("caches permission catalog reads and invalidates on save", async () => {
    const inner = new InMemoryPermissionRepository();
    const cached = new CachedPermissionRepository(inner, new InMemoryCachePort());
    const permission = Permission.from("documents:read");
    await inner.save(permission);

    await expect(cached.findByKey("documents:read")).resolves.toEqual(permission);
    await expect(cached.findByKey("documents:read")).resolves.toEqual(permission);
    await expect(cached.findAll()).resolves.toEqual([permission]);

    const next = Permission.from("documents:write");
    await cached.save(next);

    await expect(cached.findByKey("documents:write")).resolves.toBe(next);
    await expect(cached.findAll()).resolves.toEqual([permission, next]);
  });

  it("serves repeated catalog reads without hitting the delegate again", async () => {
    const inner = new InMemoryPermissionRepository();
    await inner.save(Permission.from("documents:read"));
    let calls = 0;
    const delegate = {
      save: (permission: Permission) => inner.save(permission),
      findByKey: (key: string) => {
        calls += 1;
        return inner.findByKey(key);
      },
      findAll: () => inner.findAll(),
    };
    const cached = new CachedPermissionRepository(delegate, new InMemoryCachePort());

    await cached.findByKey("documents:read");
    await cached.findByKey("documents:read");

    expect(calls).toBe(1);
  });
});
