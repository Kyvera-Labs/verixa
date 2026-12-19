/**
 * Synchronous invalidation hook for cached permission decisions.
 *
 * Mutating role, assignment and policy use cases must await this hook after the durable write and
 * before returning. A stale cached `PERMIT` after a revocation is a security bug, so the contract
 * deliberately has no fire-and-forget variant.
 */
export interface AuthorizationDecisionCacheInvalidator {
  invalidatePermissionDecisions(): Promise<void>;
}
