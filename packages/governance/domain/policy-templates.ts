import { Result, ValidationError } from "@verixa/shared-kernel";

import { Policy, type OrganizationId, type Ruleset } from "./policy.js";

/**
 * A built-in starting point for a policy. `version` versions the template
 * itself, independently of any org policy instantiated from it: bumping a
 * template never mutates policies already created from an older version,
 * because instantiation copies the ruleset into a fresh draft.
 */
export interface PolicyTemplate {
  readonly id: string;
  readonly version: number;
  readonly name: string;
  readonly description: string;
  readonly ruleset: Ruleset;
}

export const POLICY_TEMPLATES: readonly PolicyTemplate[] = [
  {
    id: "require-mfa-for-admins",
    version: 1,
    name: "Require MFA for admin role",
    description: "Admins must present a second factor before privileged actions.",
    ruleset: {
      effect: "deny",
      action: "admin:*",
      condition: { "auth.mfaVerified": false },
      reason: "Admin actions require MFA.",
    },
  },
  {
    id: "block-disallowed-regions",
    version: 1,
    name: "Block logins from disallowed regions",
    description: "Deny authentication from regions outside the allow-list.",
    ruleset: {
      effect: "deny",
      action: "auth:login",
      condition: { "request.regionAllowed": false },
      reason: "Login region is not allowed for this organization.",
    },
  },
  {
    id: "require-approval-for-role-grants",
    version: 1,
    name: "Require approval for role grants",
    description: "Granting a role needs a second approver (two-person rule).",
    ruleset: {
      effect: "deny",
      action: "roles:grant",
      condition: { "approval.secondApproverPresent": false },
      reason: "Role grants require a second approver.",
    },
  },
  {
    id: "deny-stale-sessions",
    version: 1,
    name: "Deny stale sessions",
    description: "Sessions older than the configured limit must re-authenticate.",
    ruleset: {
      effect: "deny",
      action: "*",
      condition: { "session.ageHoursExceedsLimit": true },
      reason: "Session is too old; sign in again.",
    },
  },
];

export function listPolicyTemplates(): readonly PolicyTemplate[] {
  return POLICY_TEMPLATES.map((t) => ({ ...t, ruleset: structuredClone(t.ruleset) }));
}

export function getPolicyTemplate(id: string): PolicyTemplate | undefined {
  const found = POLICY_TEMPLATES.find((t) => t.id === id);
  return found === undefined ? undefined : { ...found, ruleset: structuredClone(found.ruleset) };
}

/**
 * Instantiates a template as a new `draft` policy through `Policy.create`,
 * so a template draft passes exactly the validation a hand-authored one does.
 */
export function instantiatePolicyTemplate(params: {
  templateId: string;
  organizationId: OrganizationId;
  name?: string;
}): Result<{ policy: Policy; template: PolicyTemplate }, ValidationError> {
  const template = getPolicyTemplate(params.templateId);
  if (template === undefined) {
    return Result.err(
      new ValidationError(`Unknown policy template "${params.templateId}".`, {
        templateId: ["unknown"],
      }),
    );
  }
  const created = Policy.create({
    organizationId: params.organizationId,
    name: params.name ?? template.name,
    ruleset: structuredClone(template.ruleset),
  });
  if (Result.isErr(created)) return created;
  return Result.ok({ policy: created.value, template });
}
