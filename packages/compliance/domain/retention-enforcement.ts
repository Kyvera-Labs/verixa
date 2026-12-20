/**
 * Vocabulary shared by the retention enforcement job and the retention policy
 * model (Issue 469). The values mirror `RetentionPolicy.postExpiryAction` and
 * `RetentionPolicy.triggerEvent` so a validated `RetentionPolicySet` can satisfy
 * the job's policy catalog port without a translation layer.
 *
 * Runtime guards exist because a policy reconstituted from configuration or
 * storage is data, not a type-checked value. The job refuses an unrecognized
 * action or trigger instead of guessing what an expired record should become.
 */
export const RETENTION_ENFORCEMENT_ACTIONS = [
  "anonymize",
  "hard-delete",
  "flag-for-review",
] as const;

export type RetentionEnforcementAction = (typeof RETENTION_ENFORCEMENT_ACTIONS)[number];

export const RETENTION_ENFORCEMENT_TRIGGERS = [
  "account-closure",
  "last-activity",
  "creation",
  "explicit-request",
] as const;

export type RetentionEnforcementTrigger = (typeof RETENTION_ENFORCEMENT_TRIGGERS)[number];

export function isRetentionEnforcementAction(value: unknown): value is RetentionEnforcementAction {
  return RETENTION_ENFORCEMENT_ACTIONS.some((action) => action === value);
}

export function isRetentionEnforcementTrigger(
  value: unknown,
): value is RetentionEnforcementTrigger {
  return RETENTION_ENFORCEMENT_TRIGGERS.some((trigger) => trigger === value);
}
