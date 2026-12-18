import type { AuthorizationRequest } from "../../domain/attribute-context.js";
import type { AuthorizationDecision } from "../../domain/authorization-decision.js";

/**
 * The complete RBAC+ABAC evaluation seam. `AuthorizationService` is the production implementation;
 * infrastructure decorators such as {@link import("../../infrastructure/cached-policy-evaluator.js").CachedPolicyEvaluator}
 * implement the same port so caching stays outside the application layer.
 */
export interface AuthorizationEvaluator {
  authorize(request: AuthorizationRequest): Promise<AuthorizationDecision>;
}
