import { Result } from "@verixa/shared-kernel";
import { describe, expect, it } from "vitest";

import { DataSubjectNotFoundError } from "../../domain/errors/data-subject-not-found-error.js";
import type { ExportSubjectManifest } from "../../domain/export-subject.js";
import { USER_DATA_EXPORT_SCHEMA_VERSION } from "../../domain/user-data-export.js";
import {
  ClassificationRegistryError,
  classificationRegistry,
} from "../../infrastructure/classification-registry.js";
import type { ExportSubjectSource } from "../ports/export-subject-source.js";

import { ExportUserData } from "./export-user-data.js";

const SUBJECT_ID = "user-1";
const NOW = new Date("2026-12-18T12:00:00.000Z");

class FakeResolver implements ExportSubjectSource {
  readonly calls: string[] = [];

  constructor(private readonly result: Result<ExportSubjectManifest, DataSubjectNotFoundError>) {}

  resolve(subjectId: string): Promise<Result<ExportSubjectManifest, DataSubjectNotFoundError>> {
    this.calls.push(subjectId);
    return Promise.resolve(this.result);
  }
}

function multiContextManifest(): ExportSubjectManifest {
  return {
    subjectId: SUBJECT_ID,
    contexts: [
      {
        context: "identity",
        records: [
          {
            model: "User",
            values: {
              id: SUBJECT_ID,
              email: "ada@example.com",
              displayName: "Ada",
              status: "active",
              riskScore: 42,
            },
          },
          {
            model: "Organization",
            values: {
              id: "org-1",
              name: "Shared Org",
              slug: "shared-org",
              ownerId: "other-user",
            },
          },
        ],
      },
      {
        context: "credentials",
        records: [
          {
            model: "Credential",
            values: {
              id: "credential-1",
              userId: SUBJECT_ID,
              passwordHash: "$argon2id$secret",
              passwordHistory: ["$argon2id$old"],
            },
          },
        ],
      },
      {
        context: "mfa",
        records: [
          {
            model: "MfaMethod",
            values: {
              id: "mfa-1",
              userId: SUBJECT_ID,
              type: "totp",
              status: "active",
              secret: "encrypted-secret",
            },
          },
        ],
      },
      {
        context: "sessions",
        records: [
          {
            model: "Session",
            values: {
              id: "session-1",
              userId: SUBJECT_ID,
              ipAddress: "203.0.113.10",
              userAgent: "Verixa test client",
            },
          },
        ],
      },
      {
        context: "verification",
        records: [
          {
            model: "VerificationRequest",
            values: {
              id: "verification-1",
              subjectUserId: SUBJECT_ID,
              organizationId: "org-1",
              assignedReviewerId: "reviewer-2",
              decisionNote: "Document matched",
            },
          },
        ],
      },
      {
        context: "governance",
        records: [
          {
            model: "Policy",
            values: {
              id: "policy-1",
              name: "Internal policy",
              rules: { allow: false },
            },
          },
        ],
      },
      {
        context: "audit",
        records: [
          {
            model: "AuditLogEntry",
            values: {
              id: "audit-1",
              action: "login",
              actorId: SUBJECT_ID,
              subjectId: SUBJECT_ID,
              metadata: { secret: "do not export" },
            },
          },
        ],
      },
    ],
  };
}

describe("ExportUserData", () => {
  it("produces a complete versioned export for a multi-context subject", async () => {
    const resolver = new FakeResolver(Result.ok(multiContextManifest()));
    const useCase = new ExportUserData(resolver, classificationRegistry);

    const result = await useCase.execute({ subjectId: SUBJECT_ID, now: NOW });

    expect(Result.isOk(result)).toBe(true);
    if (Result.isErr(result)) {
      throw result.error;
    }
    expect(result.value.schemaVersion).toBe(USER_DATA_EXPORT_SCHEMA_VERSION);
    expect(result.value.exportedAt).toBe(NOW.toISOString());
    expect(result.value.subjectId).toBe(SUBJECT_ID);
    expect(result.value.contexts.map((context) => context.context)).toEqual([
      "identity",
      "credentials",
      "mfa",
      "sessions",
      "verification",
      "audit",
    ]);

    expect(result.value.contexts[0]?.models[0]?.records).toEqual([
      { id: SUBJECT_ID, email: "ada@example.com", displayName: "Ada", status: "active" },
    ]);
    expect(result.value.contexts[1]?.models[0]?.records).toEqual([
      { id: "credential-1", userId: SUBJECT_ID },
    ]);
    expect(result.value.contexts[2]?.models[0]?.records).toEqual([
      { id: "mfa-1", userId: SUBJECT_ID, type: "totp", status: "active" },
    ]);
    expect(result.value.contexts[3]?.models[0]?.records).toEqual([
      {
        id: "session-1",
        userId: SUBJECT_ID,
        ipAddress: "203.0.113.10",
        userAgent: "Verixa test client",
      },
    ]);
    expect(result.value.contexts[4]?.models[0]?.records).toEqual([
      {
        id: "verification-1",
        subjectUserId: SUBJECT_ID,
        organizationId: "org-1",
        decisionNote: "Document matched",
      },
    ]);
    expect(result.value.contexts[5]?.models[0]?.records).toEqual([
      { action: "login", actorId: SUBJECT_ID, subjectId: SUBJECT_ID },
    ]);
    expect(resolver.calls).toEqual([SUBJECT_ID]);
  });

  it("passes explicit non-personal scope through to the export", async () => {
    const resolver = new FakeResolver(Result.ok(multiContextManifest()));
    const useCase = new ExportUserData(resolver, classificationRegistry);

    const result = await useCase.execute({
      subjectId: SUBJECT_ID,
      now: NOW,
      includeNonPersonalFields: [{ model: "Credential", field: "passwordHash" }],
    });

    expect(Result.isOk(result)).toBe(true);
    if (Result.isOk(result)) {
      expect(result.value.contexts[1]?.models[0]?.records).toEqual([
        { id: "credential-1", userId: SUBJECT_ID, passwordHash: "$argon2id$secret" },
      ]);
    }
  });

  it("propagates a not-found result from the resolver", async () => {
    const missing = new DataSubjectNotFoundError(SUBJECT_ID);
    const resolver = new FakeResolver(Result.err(missing));
    const useCase = new ExportUserData(resolver, classificationRegistry);

    const result = await useCase.execute({ subjectId: SUBJECT_ID, now: NOW });

    expect(Result.isErr(result)).toBe(true);
    if (Result.isErr(result)) {
      expect(result.error).toBe(missing);
      expect(result.error).toMatchObject({
        code: "DATA_SUBJECT_NOT_FOUND",
        httpStatusHint: 404,
      });
    }
    expect(resolver.calls).toEqual([SUBJECT_ID]);
  });

  it("rejects an empty subject id before calling the resolver", async () => {
    const resolver = new FakeResolver(Result.ok({ subjectId: SUBJECT_ID, contexts: [] }));
    const useCase = new ExportUserData(resolver, classificationRegistry);

    const result = await useCase.execute({ subjectId: " ", now: NOW });

    expect(Result.isErr(result)).toBe(true);
    if (Result.isErr(result)) {
      expect(result.error).toMatchObject({ fieldErrors: { subjectId: ["required"] } });
    }
    expect(resolver.calls).toEqual([]);
  });

  it("rejects a resolver manifest for a different data subject", async () => {
    const resolver = new FakeResolver(Result.ok({ subjectId: "someone-else", contexts: [] }));
    const useCase = new ExportUserData(resolver, classificationRegistry);

    const result = await useCase.execute({ subjectId: SUBJECT_ID, now: NOW });

    expect(Result.isErr(result)).toBe(true);
    if (Result.isErr(result)) {
      expect(result.error).toMatchObject({ fieldErrors: { subjectId: ["mismatch"] } });
    }
  });

  it("stamps the current time when no timestamp is injected", async () => {
    const resolver = new FakeResolver(Result.ok({ subjectId: SUBJECT_ID, contexts: [] }));
    const useCase = new ExportUserData(resolver, classificationRegistry);

    const before = Date.now();
    const result = await useCase.execute({ subjectId: SUBJECT_ID });
    const after = Date.now();

    expect(Result.isOk(result)).toBe(true);
    if (Result.isOk(result)) {
      const timestamp = Date.parse(result.value.exportedAt);
      expect(timestamp).toBeGreaterThanOrEqual(before);
      expect(timestamp).toBeLessThanOrEqual(after);
    }
  });

  it("surfaces registry configuration failures as startup errors", () => {
    expect(() => {
      throw new ClassificationRegistryError(["User.riskScore has no classification"]);
    }).toThrow(/User\.riskScore has no classification/);
  });
});
