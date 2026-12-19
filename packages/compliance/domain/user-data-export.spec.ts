import { Result } from "@verixa/shared-kernel";
import { describe, expect, it } from "vitest";

import { classificationRegistry } from "../infrastructure/classification-registry.js";

import type { ExportSubjectManifest } from "./export-subject.js";
import {
  USER_DATA_EXPORT_SCHEMA,
  USER_DATA_EXPORT_SCHEMA_VERSION,
  buildUserDataExport,
  serializeUserDataExport,
  type UserDataExport,
} from "./user-data-export.js";

const SUBJECT_ID = "user-1";
const EXPORTED_AT = new Date("2026-12-18T12:00:00.000Z");

function exportOf(manifest: ExportSubjectManifest): UserDataExport {
  const result = buildUserDataExport({
    manifest,
    classifications: classificationRegistry,
    exportedAt: EXPORTED_AT,
  });
  expect(Result.isOk(result)).toBe(true);
  if (Result.isErr(result)) {
    throw result.error;
  }
  return result.value;
}

describe("buildUserDataExport", () => {
  it("includes personal fields across contexts and excludes non-personal system fields", () => {
    const exported = exportOf({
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
                status: "active",
                internalRiskScore: 99,
              },
            },
            {
              model: "Organization",
              values: {
                id: "org-shared",
                name: "Shared Org",
                slug: "shared-org",
                ownerId: "other-user",
              },
            },
            {
              model: "Organization",
              values: { id: "org-owned", name: "Owned Org", ownerId: SUBJECT_ID },
            },
            {
              model: "OrganizationMembership",
              values: {
                id: "m1",
                userId: SUBJECT_ID,
                organizationId: "org-1",
                status: "active",
                joinedAt: new Date("2026-01-01T00:00:00.000Z"),
              },
            },
            {
              model: "OrganizationMembership",
              values: { id: "m2", userId: "other-user", organizationId: "org-1" },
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
          context: "audit",
          records: [
            {
              model: "AuditLogEntry",
              values: {
                id: "audit-1",
                sequence: 1,
                action: "login",
                actorId: "other-user",
                subjectId: SUBJECT_ID,
                metadata: { secret: "do not export" },
              },
            },
            {
              model: "AuditLogEntry",
              values: {
                id: "audit-2",
                sequence: 2,
                action: "view",
                actorId: "other-user",
                subjectId: "other-subject",
                metadata: {},
              },
            },
            {
              model: "AuditLogEntry",
              values: {
                id: "audit-3",
                sequence: 3,
                action: "read",
                actorId: SUBJECT_ID,
                subjectId: null,
                metadata: {},
              },
            },
            {
              model: "AuditLogEntry",
              values: {
                id: "audit-4",
                sequence: 4,
                action: "read",
                actorId: "other-user",
                subjectId: null,
                metadata: {},
              },
            },
            {
              model: "AuditLogEntry",
              values: {
                id: "audit-5",
                sequence: 5,
                action: "update",
                actorId: SUBJECT_ID,
                subjectId: "other-subject",
                metadata: {},
              },
            },
          ],
        },
      ],
    });

    expect(exported.schema).toBe(USER_DATA_EXPORT_SCHEMA);
    expect(exported.schemaVersion).toBe(USER_DATA_EXPORT_SCHEMA_VERSION);
    expect(exported.exportedAt).toBe(EXPORTED_AT.toISOString());
    expect(exported.subjectId).toBe(SUBJECT_ID);
    expect(exported.contexts.map((context) => context.context)).toEqual([
      "identity",
      "credentials",
      "verification",
      "audit",
    ]);

    const identity = exported.contexts[0];
    expect(identity?.models.map((model) => model.model)).toEqual([
      "User",
      "Organization",
      "OrganizationMembership",
    ]);
    expect(identity?.models[0]?.records).toEqual([
      { id: SUBJECT_ID, email: "ada@example.com", status: "active" },
    ]);
    expect(identity?.models[1]?.records).toEqual([{ ownerId: SUBJECT_ID }]);
    expect(identity?.models[2]?.records).toEqual([
      {
        id: "m1",
        userId: SUBJECT_ID,
        organizationId: "org-1",
        status: "active",
        joinedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ]);

    expect(exported.contexts[1]?.models[0]?.records).toEqual([
      { id: "credential-1", userId: SUBJECT_ID },
    ]);
    expect(exported.contexts[2]?.models[0]?.records).toEqual([
      {
        id: "verification-1",
        subjectUserId: SUBJECT_ID,
        organizationId: "org-1",
        decisionNote: "Document matched",
      },
    ]);
    expect(exported.contexts[3]?.models[0]?.records).toEqual([
      { action: "login", subjectId: SUBJECT_ID },
      { action: "read", actorId: SUBJECT_ID },
      { action: "update", actorId: SUBJECT_ID },
    ]);
  });

  it("keeps shared invitation fields scoped to the matching participant", () => {
    const exported = exportOf({
      subjectId: SUBJECT_ID,
      contexts: [
        {
          context: "identity",
          records: [
            {
              model: "User",
              values: { id: SUBJECT_ID, email: "ada@example.com" },
            },
            {
              model: "Invitation",
              values: {
                id: "invitation-for-subject",
                organizationId: "org-1",
                invitedByUserId: "owner-1",
                email: "ADA@example.com",
                tokenHash: "secret-token-hash",
                status: "pending",
                createdAt: new Date("2026-01-01T00:00:00.000Z"),
                expiresAt: new Date("2026-01-08T00:00:00.000Z"),
                acceptedAt: null,
              },
            },
            {
              model: "Invitation",
              values: {
                id: "invitation-by-subject",
                organizationId: "org-1",
                invitedByUserId: SUBJECT_ID,
                email: "grace@example.com",
                tokenHash: "another-token-hash",
                status: "pending",
                createdAt: new Date("2026-01-02T00:00:00.000Z"),
                expiresAt: new Date("2026-01-09T00:00:00.000Z"),
                acceptedAt: null,
              },
            },
            {
              model: "Invitation",
              values: {
                id: "unrelated-invitation",
                organizationId: "org-1",
                invitedByUserId: "owner-2",
                email: "other@example.com",
                status: "pending",
              },
            },
          ],
        },
      ],
    });

    // The subject's own User record is exported too; it is what supplies the
    // email the invitation is matched on.
    expect(exported.contexts[0]?.models.map((model) => model.model)).toEqual([
      "User",
      "Invitation",
    ]);
    const invitations = exported.contexts[0]?.models.find((model) => model.model === "Invitation");
    expect(invitations?.records).toEqual([
      {
        id: "invitation-for-subject",
        organizationId: "org-1",
        email: "ADA@example.com",
        status: "pending",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        expiresAt: new Date("2026-01-08T00:00:00.000Z"),
        acceptedAt: null,
      },
      {
        id: "invitation-by-subject",
        organizationId: "org-1",
        invitedByUserId: SUBJECT_ID,
        status: "pending",
        createdAt: new Date("2026-01-02T00:00:00.000Z"),
        expiresAt: new Date("2026-01-09T00:00:00.000Z"),
        acceptedAt: null,
      },
    ]);
  });

  it("includes non-personal fields only when explicitly put in scope", () => {
    const manifest: ExportSubjectManifest = {
      subjectId: SUBJECT_ID,
      contexts: [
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
      ],
    };

    const defaultResult = buildUserDataExport({
      manifest,
      classifications: classificationRegistry,
      exportedAt: EXPORTED_AT,
    });
    expect(Result.isOk(defaultResult)).toBe(true);
    if (Result.isOk(defaultResult)) {
      expect(defaultResult.value.contexts[0]?.models[0]?.records).toEqual([
        { id: "credential-1", userId: SUBJECT_ID },
      ]);
    }

    const scopedResult = buildUserDataExport({
      manifest,
      classifications: classificationRegistry,
      exportedAt: EXPORTED_AT,
      includeNonPersonalFields: [
        { model: "Credential", field: "passwordHash" },
        { model: "Credential", field: "passwordHistory" },
      ],
    });
    expect(Result.isOk(scopedResult)).toBe(true);
    if (Result.isOk(scopedResult)) {
      expect(scopedResult.value.contexts[0]?.models[0]?.records).toEqual([
        {
          id: "credential-1",
          userId: SUBJECT_ID,
          passwordHash: "$argon2id$secret",
          passwordHistory: ["$argon2id$old"],
        },
      ]);
    }
  });

  it("rejects an explicit scope that names an unclassified field", () => {
    const result = buildUserDataExport({
      manifest: { subjectId: SUBJECT_ID, contexts: [] },
      classifications: classificationRegistry,
      exportedAt: EXPORTED_AT,
      includeNonPersonalFields: [{ model: "User", field: "riskScore" }],
    });

    expect(Result.isErr(result)).toBe(true);
    if (Result.isErr(result)) {
      expect(result.error.fieldErrors).toEqual({
        includeNonPersonalFields: ["User.riskScore is not classified"],
      });
    }
  });

  it("rejects an empty subject id and an invalid export timestamp", () => {
    const emptySubject = buildUserDataExport({
      manifest: { subjectId: "   ", contexts: [] },
      classifications: classificationRegistry,
      exportedAt: EXPORTED_AT,
    });
    expect(Result.isErr(emptySubject)).toBe(true);
    if (Result.isErr(emptySubject)) {
      expect(emptySubject.error.fieldErrors).toEqual({ subjectId: ["required"] });
    }

    const invalidDate = buildUserDataExport({
      manifest: { subjectId: SUBJECT_ID, contexts: [] },
      classifications: classificationRegistry,
      exportedAt: new Date("not-a-date"),
    });
    expect(Result.isErr(invalidDate)).toBe(true);
    if (Result.isErr(invalidDate)) {
      expect(invalidDate.error.fieldErrors).toEqual({ exportedAt: ["invalid_date"] });
    }
  });

  it("omits records with no exportable values", () => {
    const exported = exportOf({
      subjectId: SUBJECT_ID,
      contexts: [
        {
          context: "identity",
          records: [
            { model: "Organization", values: { ownerId: "other-user", name: "Shared" } },
            { model: "Organization", values: { ownerId: undefined } },
            { model: "UnknownModel", values: { secret: "ignored" } },
          ],
        },
      ],
    });

    expect(exported.contexts).toEqual([]);
  });

  it("serializes the versioned export as JSON", () => {
    const exported = exportOf({
      subjectId: SUBJECT_ID,
      contexts: [
        {
          context: "identity",
          records: [{ model: "User", values: { id: SUBJECT_ID, email: "ada@example.com" } }],
        },
      ],
    });

    const parsed = JSON.parse(serializeUserDataExport(exported)) as unknown;
    expect(parsed).toEqual(exported);
    expect(parsed).toMatchObject({ schemaVersion: "1.0", subjectId: SUBJECT_ID });
  });
});
