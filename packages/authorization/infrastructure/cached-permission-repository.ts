import {
  DEFAULT_CACHE_TTLS_SECONDS,
  formatCacheKey,
  Result,
  type CachePort,
} from "@verixa/shared-kernel";

import type { PermissionRepository } from "../application/ports/permission-repository.js";
import { Permission } from "../domain/value-objects/permission.js";

import { sha256Hex } from "./cache/authorization-cache-keys.js";
import { deleteExactKeys, type CacheErrorHandler } from "./cache/reference-cache.js";

export interface CachedPermissionRepositoryOptions {
  readonly ttlSeconds?: number;
  readonly onCacheError?: CacheErrorHandler;
}

const PERMISSION_LIST_KEY = formatCacheKey("authorization", "permission-catalog", "all");

function permissionKey(key: string): string {
  return formatCacheKey(
    "authorization",
    "permission-catalog",
    `key-${sha256Hex(key.trim().toLowerCase())}`,
  );
}

/**
 * Long-TTL cache-aside decorator for the permission catalog.
 *
 * The cache stores canonical permission strings and rebuilds `Permission` instances on read, so
 * callers keep the value object's matching methods instead of receiving a plain JSON object.
 */
export class CachedPermissionRepository implements PermissionRepository {
  private readonly ttlSeconds: number;
  private readonly onCacheError: CacheErrorHandler | undefined;

  constructor(
    private readonly delegate: PermissionRepository,
    private readonly cache: CachePort,
    options: CachedPermissionRepositoryOptions = {},
  ) {
    this.ttlSeconds = options.ttlSeconds ?? DEFAULT_CACHE_TTLS_SECONDS.referenceData;
    this.onCacheError = options.onCacheError;
  }

  async findByKey(key: string): Promise<Permission | undefined> {
    const cacheKey = permissionKey(key);
    try {
      const cached = await this.cache.get<unknown>(cacheKey);
      if (typeof cached === "object" && cached !== null) {
        const candidate = cached as Record<string, unknown>;
        if (candidate["found"] === false) return undefined;
        if (candidate["found"] === true && typeof candidate["value"] === "string") {
          const result = Permission.create(candidate["value"]);
          if (Result.isOk(result)) return result.value;
        }
      }
    } catch (error) {
      this.onCacheError?.("get", error);
    }

    const permission = await this.delegate.findByKey(key);
    try {
      await this.cache.set(
        cacheKey,
        permission === undefined ? { found: false } : { found: true, value: permission.value },
        this.ttlSeconds,
      );
    } catch (error) {
      this.onCacheError?.("set", error);
    }
    return permission;
  }

  async findAll(): Promise<Permission[]> {
    try {
      const cached = await this.cache.get<unknown>(PERMISSION_LIST_KEY);
      const decoded = decodePermissionList(cached);
      if (decoded !== undefined) return decoded;
    } catch (error) {
      this.onCacheError?.("get", error);
    }

    const permissions = await this.delegate.findAll();
    try {
      await this.cache.set(
        PERMISSION_LIST_KEY,
        permissions.map((permission) => permission.value),
        this.ttlSeconds,
      );
    } catch (error) {
      this.onCacheError?.("set", error);
    }
    return permissions;
  }

  async save(permission: Permission): Promise<void> {
    await this.delegate.save(permission);
    await deleteExactKeys(
      this.cache,
      [permissionKey(permission.key), PERMISSION_LIST_KEY],
      this.onCacheError,
    );
  }
}

function decodePermissionList(value: unknown): Permission[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const permissions: Permission[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return undefined;
    const result = Permission.create(entry);
    if (!Result.isOk(result)) return undefined;
    permissions.push(result.value);
  }
  return permissions;
}
