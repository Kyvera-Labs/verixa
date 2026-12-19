import { Result, ValidationError } from "@verixa/shared-kernel";

import type { ClassificationLookup } from "../../domain/data-classification.js";
import type { DataSubjectNotFoundError } from "../../domain/errors/data-subject-not-found-error.js";
import {
  buildUserDataExport,
  type ExportFieldReference,
  type UserDataExport,
} from "../../domain/user-data-export.js";
import type { ExportSubjectSource } from "../ports/export-subject-source.js";

export interface ExportUserDataCommand {
  readonly subjectId: string;
  /** Injected timestamp for deterministic exports; defaults to the current time. */
  readonly now?: Date;
  /** Non-personal fields (for example an internal risk score) explicitly put in scope. */
  readonly includeNonPersonalFields?: readonly ExportFieldReference[];
}

export type ExportUserDataError = ValidationError | DataSubjectNotFoundError;

/**
 * Orchestrates a GDPR Article 15/20 access and portability export. The resolver
 * supplies the subject's rows without side effects, and the domain builder
 * applies the classification registry so this use case never decides which
 * fields are personal data on its own.
 */
export class ExportUserData {
  constructor(
    private readonly resolver: ExportSubjectSource,
    private readonly classifications: ClassificationLookup,
  ) {}

  async execute(
    command: ExportUserDataCommand,
  ): Promise<Result<UserDataExport, ExportUserDataError>> {
    if (command.subjectId.trim().length === 0) {
      return Result.err(
        new ValidationError("A data subject id is required.", { subjectId: ["required"] }),
      );
    }

    const manifestResult = await this.resolver.resolve(command.subjectId);
    if (Result.isErr(manifestResult)) {
      return manifestResult;
    }
    if (manifestResult.value.subjectId !== command.subjectId) {
      return Result.err(
        new ValidationError("The resolver returned a manifest for a different data subject.", {
          subjectId: ["mismatch"],
        }),
      );
    }

    return buildUserDataExport({
      manifest: manifestResult.value,
      classifications: this.classifications,
      exportedAt: command.now ?? new Date(),
      ...(command.includeNonPersonalFields === undefined
        ? {}
        : { includeNonPersonalFields: command.includeNonPersonalFields }),
    });
  }
}
