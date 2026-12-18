import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../app.js";
import type { Container } from "../composition-root.js";

import type { OpenApiDocument } from "./openapi.js";

function collectRefs(node: unknown, refs: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectRefs(item, refs);
    }
    return refs;
  }
  if (node !== null && typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (typeof record["$ref"] === "string") {
      refs.push(record["$ref"]);
    }
    for (const value of Object.values(record)) {
      collectRefs(value, refs);
    }
  }
  return refs;
}

describe("OpenAPI 3.1 specification generation", () => {
  const container = {
    identity: {},
    authorization: {},
    audit: {},
  } as unknown as Container;
  const app = buildApp({ container });

  afterAll(async () => {
    await app.close();
  });

  it("serves a valid OpenAPI 3.1.0 document at /openapi.json covering all bounded contexts", async () => {
    await app.ready();
    const response = await app.inject({ method: "GET", url: "/openapi.json" });
    expect(response.statusCode).toBe(200);

    const doc = response.json<OpenApiDocument>();
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.info.title).toBe("Verixa API");
    expect(doc.info.version).toBeTruthy();
    expect(doc.components.securitySchemes["bearerAuth"]).toMatchObject({
      type: "http",
      scheme: "bearer",
    });

    // Routes from every bounded context appear
    expect(doc.paths["/health"]?.["get"]).toBeDefined();
    expect(doc.paths["/auth/register"]?.["post"]).toBeDefined();
    expect(doc.paths["/auth/login"]?.["post"]).toBeDefined();
    expect(doc.paths["/auth/logout"]?.["post"]).toBeDefined();
    const verificationPath = Object.keys(doc.paths).find((p) => p.startsWith("/verification"));
    expect(verificationPath).toBeDefined();
    expect(Object.keys(doc.paths).some((p) => p.startsWith("/admin/"))).toBe(true);
    expect(Object.keys(doc.paths).some((p) => p.startsWith("/audit/"))).toBe(true);

    // Auth requirements: public routes have empty security, protected routes require bearerAuth
    expect(doc.paths["/health"]?.["get"]?.security).toEqual([]);
    expect(doc.paths["/auth/login"]?.["post"]?.security).toEqual([]);
    expect(doc.paths["/auth/logout"]?.["post"]?.security).toEqual([{ bearerAuth: [] }]);

    // Request/response schemas and $ref resolution
    expect(doc.paths["/auth/login"]?.["post"]?.requestBody).toBeDefined();
    const refs = collectRefs(doc.paths);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref.startsWith("#/components/schemas/")).toBe(true);
      const schemaName = ref.slice("#/components/schemas/".length);
      expect(doc.components.schemas[schemaName]).toBeDefined();
    }

    // Every operation has operationId and at least one response
    for (const pathItem of Object.values(doc.paths)) {
      for (const operation of Object.values(pathItem)) {
        expect(operation.operationId).toBeTruthy();
        expect(Object.keys(operation.responses).length).toBeGreaterThan(0);
      }
    }
  });

  it("matches the committed docs/api/openapi.json without drift", async () => {
    await app.ready();
    const response = await app.inject({ method: "GET", url: "/openapi.json" });
    const generated = response.json<OpenApiDocument>();

    const repoRoot = resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
    const committedPath = resolve(repoRoot, "docs/api/openapi.json");
    // Fixed repository artifact path, not user input.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    const committed = JSON.parse(readFileSync(committedPath, "utf-8")) as OpenApiDocument;

    expect(generated).toEqual(committed);
  });
});
