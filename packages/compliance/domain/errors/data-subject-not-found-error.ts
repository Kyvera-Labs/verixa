import { DomainError } from "@verixa/shared-kernel";

/** No identity record exists for the requested data subject id. */
export class DataSubjectNotFoundError extends DomainError {
  readonly code = "DATA_SUBJECT_NOT_FOUND";
  readonly httpStatusHint = 404;

  constructor(subjectId: string) {
    super(`No data subject found for id "${subjectId}".`);
  }
}
