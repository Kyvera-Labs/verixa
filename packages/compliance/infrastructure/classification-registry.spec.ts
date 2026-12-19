import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { DataClassification, FieldClassification } from "../domain/data-classification.js";

import {
  ClassificationRegistry,
  ClassificationRegistryError,
  assertClassificationRegistryComplete,
  classificationRegistry,
  collectPrismaScalarFields,
  createDefaultClassificationRegistry,
} from "./classification-registry.js";

function parseSchemaModels(source: string): ReadonlyMap<string, readonly string[]> {
  const models: { name: string; body: string[] }[] = [];
  let current: { name: string; body: string[] } | undefined;

  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (current === undefined) {
      const match = /^model\s+(\w+)\s*\{$/.exec(line);
      if (match?.[1] !== undefined) {
        current = { name: match[1], body: [] };
      }
      continue;
    }
    if (line === "}") {
      models.push(current);
      current = undefined;
      continue;
    }
    current.body.push(line);
  }

  const modelNames = new Set(models.map((model) => model.name));
  const parsed = new Map<string, readonly string[]>();
  for (const model of models) {
    const fields: string[] = [];
    for (const line of model.body) {
      if (line === "" || line.startsWith("//") || line.startsWith("@@")) {
        continue;
      }
      const [field, rawType] = line.split(/\s+/);
      if (field === undefined || rawType === undefined) {
        continue;
      }
      const baseType = rawType.replace(/[^A-Za-z0-9_]/g, "");
      if (!modelNames.has(baseType)) {
        fields.push(field);
      }
    }
    parsed.set(model.name, fields);
  }
  return parsed;
}

const prismaSchemaPath = new URL("../../database/prisma/schema.prisma", import.meta.url);

function classification(
  model: string,
  field: string,
  classificationValue: DataClassification,
  personalData: boolean,
): FieldClassification {
  return {
    model,
    field,
    context: "identity",
    classification: classificationValue,
    personalData,
    ...(personalData ? { subjectScope: "direct" as const } : {}),
  };
}

describe("ClassificationRegistry", () => {
  it("is queryable by model and field", () => {
    expect(classificationRegistry.get("User", "email")).toMatchObject({
      model: "User",
      field: "email",
      context: "identity",
      classification: "restricted",
      personalData: true,
      subjectScope: "direct",
    });
    expect(classificationRegistry.get("User", "riskScore")).toBeUndefined();
    expect(classificationRegistry.get("Invitation", "email")).toMatchObject({
      classification: "restricted",
      personalData: true,
      subjectScope: "self-email",
    });
    expect(classificationRegistry.fieldsForModel("User").map((entry) => entry.field)).toEqual([
      "id",
      "email",
      "displayName",
      "givenName",
      "familyName",
      "status",
      "createdAt",
      "updatedAt",
      "deletedAt",
    ]);
    expect(classificationRegistry.fieldsForModel("UnknownModel")).toEqual([]);
  });

  it("groups models by context and preserves the defined model order", () => {
    expect(classificationRegistry.modelsInContext("identity")).toEqual([
      "User",
      "Organization",
      "OrganizationMembership",
      "Invitation",
    ]);
    expect(classificationRegistry.modelsInContext("verification")).toEqual(["VerificationRequest"]);
    expect(classificationRegistry.modelsInContext("governance")).toEqual(["Policy"]);
    expect(classificationRegistry.models()).toContain("AuditLogEntry");
  });

  it("rejects duplicate model and field entries", () => {
    const entry = classification("User", "id", "restricted", true);
    expect(() => ClassificationRegistry.fromEntries([entry, entry])).toThrow(
      ClassificationRegistryError,
    );
  });

  it("rejects an unknown classification label", () => {
    const entry = {
      ...classification("User", "id", "restricted", true),
      classification: "secret" as DataClassification,
    };
    expect(() => ClassificationRegistry.fromEntries([entry])).toThrow(ClassificationRegistryError);
  });
});

describe("classification completeness", () => {
  it("classifies every scalar column in the Prisma schema", () => {
    const schemaModels = parseSchemaModels(readFileSync(prismaSchemaPath, "utf8"));
    const missing: string[] = [];

    for (const [model, fields] of schemaModels) {
      for (const field of fields) {
        if (classificationRegistry.get(model, field) === undefined) {
          missing.push(`${model}.${field}`);
        }
      }
    }

    expect(missing).toEqual([]);
    expect([...classificationRegistry.models()].sort()).toEqual([...schemaModels.keys()].sort());
  });

  it("matches the generated Prisma scalar field metadata", () => {
    expect(() => assertClassificationRegistryComplete(classificationRegistry)).not.toThrow();
    expect(() => createDefaultClassificationRegistry()).not.toThrow();
  });

  it("reads scalar field enums and ignores unrelated Prisma metadata", () => {
    const fields = collectPrismaScalarFields({
      UserScalarFieldEnum: { id: "id", ignored: 42 },
      EmptyScalarFieldEnum: {},
      NotAnEnum: { value: "value" },
    });
    expect([...fields.entries()]).toEqual([["User", ["id"]]]);
  });

  it("fails fast when Prisma field metadata is unavailable", () => {
    expect(() => collectPrismaScalarFields({})).toThrow(ClassificationRegistryError);
    expect(() => collectPrismaScalarFields(null)).toThrow(ClassificationRegistryError);
  });

  it("fails when a Prisma model has no classification entries", () => {
    const registry = ClassificationRegistry.fromEntries([
      classification("User", "id", "restricted", true),
    ]);
    const expected = new Map<string, readonly string[]>([
      ["User", ["id"]],
      ["RiskAssessment", ["id"]],
    ]);
    expect(() => assertClassificationRegistryComplete(registry, expected)).toThrow(
      /model RiskAssessment has no classification entries/,
    );
  });

  it("fails when a new Prisma column has no classification", () => {
    const registry = ClassificationRegistry.fromEntries([
      classification("User", "id", "restricted", true),
    ]);
    const expected = new Map<string, readonly string[]>([["User", ["id", "riskScore"]]]);
    expect(() => assertClassificationRegistryComplete(registry, expected)).toThrow(
      /model User field riskScore has no classification/,
    );
  });

  it("fails when a classification has no matching Prisma field or model", () => {
    const registry = ClassificationRegistry.fromEntries([
      classification("User", "id", "restricted", true),
      classification("User", "removedField", "internal", false),
      classification("RetiredModel", "id", "internal", false),
    ]);
    const expected = new Map<string, readonly string[]>([["User", ["id"]]]);
    expect(() => assertClassificationRegistryComplete(registry, expected)).toThrow(
      /User\.removedField has no Prisma field[\s\S]*RetiredModel has no Prisma model/,
    );
  });
});
