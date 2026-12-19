import { createId, Result } from "@verixa/shared-kernel";
import {
  VerificationRequest,
  VerificationType,
  type VerificationOrganizationId,
  type VerificationSubjectId,
  type VerificationTypeValue,
} from "@verixa/verification";

export interface BuildVerificationRequestOverrides {
  readonly subjectUserId?: VerificationSubjectId;
  readonly organizationId?: VerificationOrganizationId;
  readonly type?: VerificationTypeValue;
}

/**
 * Builds a domain-valid `VerificationRequest` aggregate via `VerificationType.create`
 * and `VerificationRequest.request`.
 */
export function buildVerificationRequest(
  overrides: BuildVerificationRequestOverrides = {},
): VerificationRequest {
  const typeResult = VerificationType.create(overrides.type ?? "identity-document");
  if (Result.isErr(typeResult)) {
    throw new Error(`Invalid fixture verification type: ${typeResult.error.message}`);
  }

  return VerificationRequest.request({
    subjectUserId: overrides.subjectUserId ?? createId<"VerificationSubjectId">(),
    organizationId: overrides.organizationId ?? createId<"VerificationOrganizationId">(),
    type: typeResult.value,
  });
}
