import { DEFAULT_CACHE_TTLS_SECONDS, formatCacheKey, type CachePort } from "@verixa/shared-kernel";

import type { AuthorizationRepository } from "../application/authorization-repository.js";
import type { AuthorizationDecisionCacheInvalidator } from "../application/ports/authorization-decision-cache-invalidator.js";
import type { RoleAssignment, RoleRecord } from "../domain/authorization.js";

import {
  canonicalJson,
  invalidatePermissionNamespace,
  sha256Hex,
} from "./cache/authorization-cache-keys.js";
import { deleteExactKeys, readThrough, type CacheErrorHandler } from "./cache/reference-cache.js";

export interface CachedAuthorizationRepositoryOptions {
  readonly permissionCheckTtlSeconds?: number;
  readonly referenceDataTtlSeconds?: number;
  readonly onCacheError?: CacheErrorHandler;
}

const ROLE_RECORDS_PATTERN = "cache:authorization:role-record:*";
const ROLE_RECORD_LIST_KEY = formatCacheKey("authorization", "role-record", "all");
const PERMISSION_RECORD_LIST_KEY = formatCacheKey("authorization", "permission-record", "all");

function roleRecordKey(id: string): string {
  return formatCacheKey("authorization", "role-record", `id-${sha256Hex(id)}`);
}

function permissionCheckKey(userId: string, organizationId: string | null, key: string): string {
  return formatCacheKey(
    "authorization",
    "permission",
    `check-${sha256Hex(canonicalJson({ userId, organizationId, key }))}`,
  );
}

/**
 * Cache-aside decorator for the admin RBAC repository.
 *
 * It caches permission checks with the short permission-check TTL and role/permission reference
 * reads with the long reference-data TTL. Every write invalidates the affected reference entries
 * and the whole permission-decision namespace before returning, which removes the stale-allow
 * window when an admin grants or revokes access.
 */
export class CachedAuthorizationRepository
  implements AuthorizationRepository, AuthorizationDecisionCacheInvalidator
{
  private readonly permissionCheckTtlSeconds: number;
  private readonly referenceDataTtlSeconds: number;
  private readonly onCacheError: CacheErrorHandler | undefined;

  constructor(
    private readonly delegate: AuthorizationRepository,
    private readonly cache: CachePort,
    options: CachedAuthorizationRepositoryOptions = {},
  ) {
    this.permissionCheckTtlSeconds =
      options.permissionCheckTtlSeconds ?? DEFAULT_CACHE_TTLS_SECONDS.permissionCheck;
    this.referenceDataTtlSeconds =
      options.referenceDataTtlSeconds ?? DEFAULT_CACHE_TTLS_SECONDS.referenceData;
    this.onCacheError = options.onCacheError;
  }

  listRoles(): Promise<RoleRecord[]> {
    return readThrough(
      this.cache,
      ROLE_RECORD_LIST_KEY,
      this.referenceDataTtlSeconds,
      () => this.delegate.listRoles(),
      this.onCacheError,
    ).then((roles) => roles ?? []);
  }

  getRole(id: string): Promise<RoleRecord | undefined> {
    return readThrough(
      this.cache,
      roleRecordKey(id),
      this.referenceDataTtlSeconds,
      () => this.delegate.getRole(id),
      this.onCacheError,
    );
  }

  async createRole(input: Omit<RoleRecord, "id" | "permissions">): Promise<RoleRecord> {
    const role = await this.delegate.createRole(input);
    await deleteExactKeys(
      this.cache,
      [ROLE_RECORD_LIST_KEY, roleRecordKey(role.id)],
      this.onCacheError,
    );
    await this.invalidatePermissionDecisions();
    return role;
  }

  async updateRole(
    id: string,
    input: { name?: string; description?: string },
  ): Promise<RoleRecord> {
    const role = await this.delegate.updateRole(id, input);
    await this.invalidateRoleRecords(id);
    await this.invalidatePermissionDecisions();
    return role;
  }

  async deleteRole(id: string): Promise<void> {
    await this.delegate.deleteRole(id);
    await this.invalidateRoleRecords(id);
    await this.invalidatePermissionDecisions();
  }

  listPermissions(): Promise<{ id: string; key: string; description: string }[]> {
    return readThrough(
      this.cache,
      PERMISSION_RECORD_LIST_KEY,
      this.referenceDataTtlSeconds,
      () => this.delegate.listPermissions(),
      this.onCacheError,
    ).then((permissions) => permissions ?? []);
  }

  async grantPermission(roleId: string, key: string): Promise<RoleRecord> {
    const role = await this.delegate.grantPermission(roleId, key);
    await this.invalidateRoleRecords(roleId);
    await this.invalidatePermissionDecisions();
    return role;
  }

  async revokePermission(roleId: string, key: string): Promise<RoleRecord> {
    const role = await this.delegate.revokePermission(roleId, key);
    await this.invalidateRoleRecords(roleId);
    await this.invalidatePermissionDecisions();
    return role;
  }

  listAssignments(userId: string, organizationId?: string): Promise<RoleAssignment[]> {
    return this.delegate.listAssignments(userId, organizationId);
  }

  async assignRole(input: Omit<RoleAssignment, "id" | "assignedAt">): Promise<RoleAssignment> {
    const assignment = await this.delegate.assignRole(input);
    await this.invalidatePermissionDecisions();
    return assignment;
  }

  async revokeAssignment(id: string): Promise<void> {
    await this.delegate.revokeAssignment(id);
    await this.invalidatePermissionDecisions();
  }

  hasPermission(userId: string, organizationId: string | null, key: string): Promise<boolean> {
    return readThrough(
      this.cache,
      permissionCheckKey(userId, organizationId, key),
      this.permissionCheckTtlSeconds,
      () => this.delegate.hasPermission(userId, organizationId, key),
      this.onCacheError,
    ).then((allowed) => allowed ?? false);
  }

  async invalidatePermissionDecisions(): Promise<void> {
    try {
      await invalidatePermissionNamespace(this.cache);
    } catch (error) {
      this.onCacheError?.("invalidate", error);
      throw error;
    }
  }

  async invalidateReferenceData(): Promise<void> {
    try {
      await this.cache.invalidatePattern(ROLE_RECORDS_PATTERN);
      await this.cache.del(PERMISSION_RECORD_LIST_KEY);
    } catch (error) {
      this.onCacheError?.("invalidate", error);
      throw error;
    }
  }

  private async invalidateRoleRecords(roleId: string): Promise<void> {
    await deleteExactKeys(
      this.cache,
      [roleRecordKey(roleId), ROLE_RECORD_LIST_KEY],
      this.onCacheError,
    );
  }
}
