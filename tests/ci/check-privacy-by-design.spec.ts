import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  REGISTRY_PATH,
  SCHEMA_PATH,
  findUnclassifiedAdditions,
  formatFindings,
  parsePrismaScalarFields,
  parseRegistryFields,
} from "../../infra/ci/check-privacy-by-design.js";

const REPO_ROOT = resolve(__dirname, "../..");
const FIXTURES = resolve(__dirname, "fixtures/privacy-by-design");
const fixture = (name: string): string => readFileSync(resolve(FIXTURES, name), "utf-8");

describe("Privacy-by-design PR gate", () => {
  describe("fixture PR diff", () => {
    it("flags a new Prisma field with no classification entry (positive case)", () => {
      const findings = findUnclassifiedAdditions({
        baseSchema: fixture("base.prisma"),
        headSchema: fixture("head-unclassified.prisma"),
        registrySource: fixture("registry.ts.txt"),
      });

      expect(findings).toEqual([{ model: "Account", field: "phoneNumber", newModel: false }]);
      expect(formatFindings(findings)).toContain("Account.phoneNumber");
    });

    it("passes when the new field is classified in the registry (negative case)", () => {
      const findings = findUnclassifiedAdditions({
        baseSchema: fixture("base.prisma"),
        headSchema: fixture("head-classified.prisma"),
        registrySource: fixture("registry-classified.ts.txt"),
      });

      expect(findings).toEqual([]);
      expect(formatFindings(findings)).toMatch(/passed/);
    });

    it("passes when nothing changed, even if the base already lacks entries", () => {
      const findings = findUnclassifiedAdditions({
        baseSchema: fixture("head-unclassified.prisma"),
        headSchema: fixture("head-unclassified.prisma"),
        registrySource: fixture("registry.ts.txt"),
      });
      expect(findings).toEqual([]);
    });

    it("ignores relation fields, attributes, comments and removed fields", () => {
      const head = parsePrismaScalarFields(fixture("head-unclassified.prisma"));
      expect([...head.get("Account")!].sort()).toEqual([
        "createdAt",
        "email",
        "id",
        "phoneNumber",
        "status",
      ]);
      expect(head.get("Profile")).toEqual(new Set(["id", "accountId"]));

      const removed = findUnclassifiedAdditions({
        baseSchema: fixture("head-unclassified.prisma"),
        headSchema: fixture("base.prisma"),
        registrySource: fixture("registry.ts.txt"),
      });
      expect(removed).toEqual([]);
    });

    it("flags every field of a new model and marks the model as new", () => {
      const headSchema = `${fixture("base.prisma")}\nmodel Consent {\n  id String @id\n  subject String\n}\n`;
      const findings = findUnclassifiedAdditions({
        baseSchema: fixture("base.prisma"),
        headSchema,
        registrySource: fixture("registry.ts.txt"),
      });

      expect(findings).toEqual([
        { model: "Consent", field: "id", newModel: true },
        { model: "Consent", field: "subject", newModel: true },
      ]);
    });

    it("treats a schema that did not exist at the base as all additions", () => {
      const findings = findUnclassifiedAdditions({
        baseSchema: "",
        headSchema: fixture("base.prisma"),
        registrySource: "",
      });
      expect(findings.length).toBeGreaterThan(0);
    });
  });

  describe("against the real repository", () => {
    it("parses the real schema and registry so that every current field is classified", () => {
      // Guards the parsers themselves: if either regex drifts from the real file formats, this
      // reports fields as unclassified instead of the gate silently passing everything.
      const schema = readFileSync(resolve(REPO_ROOT, SCHEMA_PATH), "utf-8");
      const registry = readFileSync(resolve(REPO_ROOT, REGISTRY_PATH), "utf-8");

      expect(parsePrismaScalarFields(schema).size).toBeGreaterThan(5);
      expect(parseRegistryFields(registry).size).toBeGreaterThan(5);
      expect(
        findUnclassifiedAdditions({ baseSchema: "", headSchema: schema, registrySource: registry }),
      ).toEqual([]);
    });
  });
});
