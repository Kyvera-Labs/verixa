import { createHash } from "node:crypto";

import { formatCacheKey, type CachePort } from "@verixa/shared-kernel";

import type { AuthorizationRequest } from "../../domain/attribute-context.js";

/** Every cached permission decision and direct permission check lives under this namespace. */
export const AUTHORIZATION_PERMISSION_CACHE_PATTERN = "cache:authorization:permission:*";

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Deterministic JSON for request fingerprinting: object key order cannot change the cache key. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "bigint") {
    return JSON.stringify(value.toString());
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const entries = Object.entries(record)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
    return `{${entries.join(",")}}`;
  }
  return "null";
}

/**
 * Fingerprints the whole authorization question, including every attribute bag. Hashing only the
 * identifiers would let two requests that differ in a policy-relevant attribute collide into one
 * decision.
 */
export function permissionDecisionCacheKey(request: AuthorizationRequest): string {
  const fingerprint = sha256Hex(
    canonicalJson({
      subject: request.subject,
      action: request.action,
      resource: request.resource,
      context: request.context ?? {},
    }),
  );
  return formatCacheKey("authorization", "permission", `decision-${fingerprint}`);
}

export async function invalidatePermissionNamespace(cache: CachePort): Promise<void> {
  await cache.invalidatePattern(AUTHORIZATION_PERMISSION_CACHE_PATTERN);
}
