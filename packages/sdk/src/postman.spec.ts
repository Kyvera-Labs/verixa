import { describe, expect, it } from "vitest";

import {
  convertOpenApiToPostman,
  createPostmanEnvironment,
  type OpenApiDocument,
} from "./postman.js";

describe("convertOpenApiToPostman", () => {
  const fixtureSpec: OpenApiDocument = {
    info: {
      title: "Verixa API",
      version: "0.1.0",
      description: "Fixture OpenAPI spec",
    },
    servers: [{ url: "http://localhost:3000" }],
    paths: {
      "/v1/users/{userId}": {
        get: {
          tags: ["Identity"],
          summary: "Get user by ID",
          parameters: [
            { name: "userId", in: "path", required: true },
            { name: "include", in: "query", required: false },
          ],
        },
      },
      "/v1/sessions": {
        post: {
          tags: ["Sessions"],
          summary: "Create session",
          requestBody: {
            content: {
              "application/json": {
                example: { email: "user@example.com" },
              },
            },
          },
        },
      },
    },
  };

  it("produces a valid Postman v2.1.0 collection with bearer auth and grouped folders", () => {
    const collection = convertOpenApiToPostman(fixtureSpec);

    expect(collection.info.name).toBe("Verixa API");
    expect(collection.info.schema).toBe(
      "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    );
    expect(collection.auth).toEqual({
      type: "bearer",
      bearer: [{ key: "token", value: "{{bearerToken}}", type: "string" }],
    });
    expect(collection.variable).toEqual([
      { key: "baseUrl", value: "http://localhost:3000", type: "string" },
      { key: "bearerToken", value: "", type: "string" },
    ]);

    expect(collection.item).toHaveLength(2);
    const identityFolder = collection.item.find((folder) => folder.name === "Identity");
    expect(identityFolder?.item[0]?.request.url).toEqual({
      raw: "{{baseUrl}}/v1/users/:userId",
      host: ["{{baseUrl}}"],
      path: ["v1", "users", ":userId"],
      query: [{ key: "include", value: "" }],
      variable: [{ key: "userId", value: "<userId>" }],
    });

    const sessionsFolder = collection.item.find((folder) => folder.name === "Sessions");
    expect(sessionsFolder?.item[0]?.request.method).toBe("POST");
    expect(sessionsFolder?.item[0]?.request.header).toEqual([
      { key: "Content-Type", value: "application/json" },
    ]);
    expect(sessionsFolder?.item[0]?.request.body?.raw).toContain("user@example.com");
  });

  it("creates local and staging environment templates", () => {
    const localEnv = createPostmanEnvironment("Verixa Local", "http://localhost:3000");
    expect(localEnv.name).toBe("Verixa Local");
    expect(localEnv.values).toEqual([
      { key: "baseUrl", value: "http://localhost:3000", enabled: true, type: "default" },
      { key: "bearerToken", value: "", enabled: true, type: "secret" },
    ]);
  });
});
