import { DEFAULT_CACHE_TTLS_SECONDS, formatCacheKey, type CachePort } from "@verixa/shared-kernel";

import type { RoleRepository } from "../application/ports/role-repository.js";
import { Role, type RoleId } from "../domain/entities/role.js";

import { sha256Hex } from "./cache/authorization-cache-keys.js";
import { deleteExactKeys, type CacheErrorHandler } from "./cache/reference-cache.js";

export interface CachedRoleRepositoryOptions {
  /** Reference data changes rarely, so the default is the one-hour reference-data TTL. */
  readonly ttlSeconds?: number;
  readonly onCacheError?: CacheErrorHandler;
}

interface CachedRoleData {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly isSystemRole: boolean;
  readonly permissions: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

type CachedRoleLookup =
  { readonly found: false } | { readonly found: true; readonly role: CachedRoleData };

const ROLE_NAMESPACE_PATTERN = "cache:authorization:role:*";
const ROLE_NAME_NAMESPACE_PATTERN = "cache:authorization:role:name-*";
const ROLE_LIST_KEY = formatCacheKey("authorization", "role", "all");

function roleIdKey(id: RoleId): string {
  return formatCacheKey("authorization", "role", `id-${sha256Hex(id)}`);
}

function roleNameKey(name: string): string {
  return formatCacheKey("authorization", "role", `name-${sha256Hex(name.trim())}`);
}

function encodeRole(role: Role): CachedRoleData {
  return {
    id: role.id,
    name: role.name,
    ...(role.description !== undefined ? { description: role.description } : {}),
    isSystemRole: role.isSystemRole,
    permissions: [...role.permissions],
    createdAt: role.createdAt.toISOString(),
    updatedAt: role.updatedAt.toISOString(),
  };
}

function decodeRoleData(value: unknown): Role | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const id = record["id"];
  const name = record["name"];
  const description = record["description"];
  const isSystemRole = record["isSystemRole"];
  const rawPermissions = record["permissions"];
  const createdAt = record["createdAt"];
  const updatedAt = record["updatedAt"];

  if (
    typeof id !== "string" ||
    typeof name !== "string" ||
    (description !== undefined && typeof description !== "string") ||
    typeof isSystemRole !== "boolean" ||
    !Array.isArray(rawPermissions) ||
    typeof createdAt !== "string" ||
    typeof updatedAt !== "string"
  ) {
    return undefined;
  }

  const permissions: string[] = [];
  for (const permission of rawPermissions as unknown[]) {
    if (typeof permission !== "string") return undefined;
    permissions.push(permission);
  }

  return Role.reconstitute({
    id: id as RoleId,
    name,
    ...(description !== undefined ? { description } : {}),
    isSystemRole,
    permissions: new Set(permissions),
    createdAt: new Date(createdAt),
    updatedAt: new Date(updatedAt),
  });
}

/** `null` means a cached absence; `undefined` means an unreadable entry that must be reloaded. */
function decodeRoleLookup(value: unknown): Role | null | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  if (candidate["found"] === false) return null;
  if (candidate["found"] !== true) return undefined;
  return decodeRoleData(candidate["role"]);
}

function decodeRoleList(value: unknown): Role[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const roles: Role[] = [];
  for (const entry of value) {
    const role = decodeRoleData(entry);
    if (role === undefined) return undefined;
    roles.push(role);
  }
  return roles;
}

/**
 * Long-TTL cache-aside decorator for role definitions.
 *
 * Reads (`findById`, `findByName`, `findAll`) populate independent entries so a lookup hits the
 * cache after the first load. Roles are encoded as plain data and rebuilt with
 * `Role.reconstitute`, because JSON serialization drops the class prototype and its Set-valued
 * permissions.
 *
 * Writes invalidate the affected id, the old and new name keys, and the list entry synchronously
 * before returning. The previous name is read before a save or delete so a rename cannot leave
 * the previous name resolving to a stale role.
 */
export class CachedRoleRepository implements RoleRepository {
  private readonly ttlSeconds: number;
  private readonly onCacheError: CacheErrorHandler | undefined;
  private readonly knownNamesByRoleId = new Map<RoleId, string>();

  constructor(
    private readonly delegate: RoleRepository,
    private readonly cache: CachePort,
    options: CachedRoleRepositoryOptions = {},
  ) {
    this.ttlSeconds = options.ttlSeconds ?? DEFAULT_CACHE_TTLS_SECONDS.referenceData;
    this.onCacheError = options.onCacheError;
  }

  findById(id: RoleId): Promise<Role | undefined> {
    return this.readLookup(roleIdKey(id), () => this.delegate.findById(id)).then((role) =>
      this.remember(role),
    );
  }

  findByName(name: string): Promise<Role | undefined> {
    return this.readLookup(roleNameKey(name), () => this.delegate.findByName(name)).then((role) =>
      this.remember(role),
    );
  }

  async findAll(): Promise<Role[]> {
    try {
      const cached = decodeRoleList(await this.cache.get<unknown>(ROLE_LIST_KEY));
      if (cached !== undefined) {
        for (const role of cached) this.remember(role);
        return cached;
      }
    } catch (error) {
      this.onCacheError?.("get", error);
    }

    const roles = await this.delegate.findAll();
    try {
      await this.cache.set(
        ROLE_LIST_KEY,
        roles.map((role) => encodeRole(role)),
        this.ttlSeconds,
      );
    } catch (error) {
      this.onCacheError?.("set", error);
    }
    for (const role of roles) this.remember(role);
    return roles;
  }

  async save(role: Role): Promise<void> {
    const knownName = this.knownNamesByRoleId.get(role.id);
    const previous = await this.delegate.findById(role.id);
    await this.delegate.save(role);

    const keys = [roleIdKey(role.id), roleNameKey(role.name), ROLE_LIST_KEY];
    if (knownName !== undefined && knownName !== role.name) {
      keys.push(roleNameKey(knownName));
    }
    if (previous !== undefined && previous.name !== role.name) {
      keys.push(roleNameKey(previous.name));
    }
    await deleteExactKeys(this.cache, keys, this.onCacheError);

    const renamed =
      (knownName !== undefined && knownName !== role.name) ||
      (previous !== undefined && previous.name !== role.name);
    if (renamed) {
      // Another node may hold the old name; renaming is rare, so clear the name keys.
      await this.invalidatePattern(ROLE_NAME_NAMESPACE_PATTERN);
    }
    this.knownNamesByRoleId.set(role.id, role.name);
  }

  async delete(id: RoleId): Promise<void> {
    const knownName = this.knownNamesByRoleId.get(id);
    const existing = await this.delegate.findById(id);
    await this.delegate.delete(id);

    const keys = [roleIdKey(id), ROLE_LIST_KEY];
    if (knownName !== undefined) {
      keys.push(roleNameKey(knownName));
    }
    if (existing !== undefined) {
      keys.push(roleNameKey(existing.name));
    }
    await deleteExactKeys(this.cache, keys, this.onCacheError);
    await this.invalidatePattern(ROLE_NAME_NAMESPACE_PATTERN);
    this.knownNamesByRoleId.delete(id);
  }

  /** Explicit invalidation hook for an admin mutation that already knows the affected role. */
  async invalidateRole(roleId: RoleId, name?: string): Promise<void> {
    const keys = [roleIdKey(roleId), ROLE_LIST_KEY];
    if (name !== undefined) {
      keys.push(roleNameKey(name));
    }
    await deleteExactKeys(this.cache, keys, this.onCacheError);
  }

  async invalidateAll(): Promise<void> {
    await this.invalidatePattern(ROLE_NAMESPACE_PATTERN);
  }

  private async readLookup(key: string, load: () => Promise<Role | undefined>) {
    try {
      const decoded = decodeRoleLookup(await this.cache.get<unknown>(key));
      if (decoded === null) return undefined;
      if (decoded !== undefined) return decoded;
    } catch (error) {
      this.onCacheError?.("get", error);
    }

    const role = await load();
    try {
      const entry: CachedRoleLookup =
        role === undefined ? { found: false } : { found: true, role: encodeRole(role) };
      await this.cache.set(key, entry, this.ttlSeconds);
    } catch (error) {
      this.onCacheError?.("set", error);
    }
    return role;
  }

  private async invalidatePattern(pattern: string): Promise<void> {
    try {
      await this.cache.invalidatePattern(pattern);
    } catch (error) {
      this.onCacheError?.("invalidate", error);
      throw error;
    }
  }

  private remember(role: Role | undefined): Role | undefined {
    if (role !== undefined) {
      this.knownNamesByRoleId.set(role.id, role.name);
    }
    return role;
  }
}
