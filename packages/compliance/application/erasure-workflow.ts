import type { DomainError, Result } from "@verixa/shared-kernel";

export type ErasureEligibilityDecision = "eligible" | "deferred" | "denied";

export interface ErasureEligibilityStatus {
  readonly decision: ErasureEligibilityDecision;
  readonly reason?: string;
  readonly deferredUntil?: string;
}

export interface ErasureRequestSnapshot {
  readonly requestId: string;
  readonly subjectId: string;
  readonly status: "pending" | "completed";
  readonly eligibility: ErasureEligibilityStatus;
}

export interface ErasureExecutionResult {
  readonly requestId: string;
  readonly status: "completed";
}

/** Transport-facing use-case seam for the erasure request and confirmation workflow. */
export interface ErasureWorkflowUseCases {
  readonly request: {
    readonly execute: (command: {
      readonly subjectId: string;
    }) => Promise<Result<ErasureRequestSnapshot, DomainError>>;
  };
  readonly getRequest: {
    readonly execute: (command: {
      readonly requestId: string;
    }) => Promise<Result<ErasureRequestSnapshot | undefined, DomainError>>;
  };
  readonly eraseUserData: {
    readonly execute: (command: {
      readonly requestId: string;
      readonly subjectId: string;
    }) => Promise<Result<ErasureExecutionResult, DomainError>>;
  };
  readonly overrideAndErase: {
    readonly execute: (command: {
      readonly requestId: string;
      readonly actorId: string;
      readonly reason: string;
    }) => Promise<Result<ErasureExecutionResult, DomainError>>;
  };
}
