import type { Result } from "@verixa/shared-kernel";

import type { DataSubjectNotFoundError } from "../../domain/errors/data-subject-not-found-error.js";
import type { ExportSubjectManifest } from "../../domain/export-subject.js";

/**
 * Read-only traversal port implemented by the cross-context data subject
 * resolver. Keeping this as a port lets the export use case be built and tested
 * before the concrete database traversal lands.
 */
export interface ExportSubjectSource {
  resolve(subjectId: string): Promise<Result<ExportSubjectManifest, DataSubjectNotFoundError>>;
}
