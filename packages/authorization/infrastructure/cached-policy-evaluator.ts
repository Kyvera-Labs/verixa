import { DEFAULT_CACHE_TTLS_SECONDS, type CachePort } from "@verixa/shared-kernel";

import type { AuthorizationDecisionCacheInvalidator } from "../application/ports/authorization-decision-cache-invalidator.js";
import type { AuthorizationEvaluator } from "../application/ports/authorization-evaluator.js";
import type { AuthorizationRequest } from "../domain/attribute-context.js";
import type { AuthorizationDecision } from "../domain/authorization-decision.js";

import {
  invalidatePermissionNamespace,
  permissionDecisionCacheKey,
} from "./cache/authorization-cache-keys.js";

export type CachedPolicyEvaluatorOperation = "get" | "set" | "invalidate";

export interface CachedPolicyEvaluatorOptions {
  /** Bounds cache lifetime; explicit invalidation remains the correctness mechanism. */
  readonly ttlSeconds?: number;
  /** Observes cache outages without changing the fail-closed authorization outcome. */
  readonly onCacheError?: (operation: CachedPolicyEvaluatorOperation, error: unknown) => void;
}

/**
 * Cache-aside decorator for complete RBAC/ABAC authorization decisions.
 *
 * The cache sits above both layers rather than between them: a repeated check reuses the composed
 * answer instead of re-running the RBAC lookup and every applicable policy. The key covers the
 * entire request, including the subject, resource and environment attribute bags, so attributes a
 * policy conditions on cannot collide.
 *
 * - Reads degrade to direct evaluation on cache failure; a failed read is a miss, never a decision.
 * - Writes are best effort, so a cache outage never fails an authorization request.
 * - Explicit invalidation propagates failures: a mutation must not report success while a stale
 *   `PERMIT` may still be served. The short TTL is a second bound, not the primary safeguard.
 */
export class CachedPolicyEvaluator
  implements AuthorizationEvaluator, AuthorizationDecisionCacheInvalidator
{
  private readonly ttlSeconds: number;
  private readonly onCacheError: CachedPolicyEvaluatorOptions["onCacheError"];

  constructor(
    private readonly delegate: AuthorizationEvaluator,
    private readonly cache: CachePort,
    options: CachedPolicyEvaluatorOptions = {},
  ) {
    this.ttlSeconds = options.ttlSeconds ?? DEFAULT_CACHE_TTLS_SECONDS.permissionCheck;
    this.onCacheError = options.onCacheError;
  }

  async authorize(request: AuthorizationRequest): Promise<AuthorizationDecision> {
    const key = this.cacheKeyFor(request);
    if (key === undefined) {
      return this.delegate.authorize(request);
    }

    let cached: AuthorizationDecision | null = null;
    try {
      const value = await this.cache.get<unknown>(key);
      if (isAuthorizationDecision(value)) {
        cached = value;
      }
    } catch (error) {
      this.report("get", error);
    }

    if (cached !== null) {
      return cached;
    }

    const decision = await this.delegate.authorize(request);

    // A fail-closed decision comes from an unavailable dependency, not from the policy set.
    // Caching it would keep denying after the dependency recovers and hide the recovery.
    if (decision.source !== "fail-closed") {
      try {
        await this.cache.set(key, decision, this.ttlSeconds);
      } catch (error) {
        this.report("set", error);
      }
    }

    return decision;
  }

  /** Drops every cached RBAC/ABAC decision; called synchronously by mutation use cases. */
  async invalidatePermissionDecisions(): Promise<void> {
    try {
      await invalidatePermissionNamespace(this.cache);
    } catch (error) {
      this.report("invalidate", error);
      throw error;
    }
  }

  async invalidateAll(): Promise<void> {
    await this.invalidatePermissionDecisions();
  }

  /** Drops one exact request while leaving unrelated decisions warm. */
  async invalidateRequest(request: AuthorizationRequest): Promise<void> {
    const key = this.cacheKeyFor(request);
    if (key === undefined) return;
    try {
      await this.cache.del(key);
    } catch (error) {
      this.report("invalidate", error);
      throw error;
    }
  }

  private cacheKeyFor(request: AuthorizationRequest): string | undefined {
    try {
      return permissionDecisionCacheKey(request);
    } catch {
      // An attribute bag that cannot be canonicalized (for example a cyclic object) bypasses the
      // cache and still receives a real evaluation.
      return undefined;
    }
  }

  private report(operation: CachedPolicyEvaluatorOperation, error: unknown): void {
    this.onCacheError?.(operation, error);
  }
}

function isAuthorizationDecision(value: unknown): value is AuthorizationDecision {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    (candidate["effect"] === "PERMIT" || candidate["effect"] === "DENY") &&
    (candidate["source"] === "rbac" ||
      candidate["source"] === "abac" ||
      candidate["source"] === "composition" ||
      candidate["source"] === "fail-closed") &&
    typeof candidate["reason"] === "string" &&
    Array.isArray(candidate["matchedPolicyIds"]) &&
    candidate["matchedPolicyIds"].every((id) => typeof id === "string")
  );
}
