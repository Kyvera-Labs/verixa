import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { generateTypes, main, schemaToType } from "./generate-types.js";

const fixture = {
  openapi: "3.1.0",
  info: { title: "Fixture", version: "1" },
  paths: {
    "/widgets/{id}": {
      get: {
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Widget" } },
            },
          },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
      post: {
        requestBody: {
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/WidgetCreate" } },
          },
        },
        responses: { "201": { description: "created" } },
      },
    },
  },
  components: {
    responses: {
      NotFound: {
        description: "missing",
        content: {
          "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } },
        },
      },
    },
    schemas: {
      Widget: {
        type: "object",
        required: ["id", "state"],
        properties: {
          id: { type: "string" },
          state: { type: "string", enum: ["open", "closed"] },
          assigneeId: { type: ["string", "null"] },
          tags: { type: "array", items: { type: "string" } },
        },
      },
      WidgetCreate: {
        type: "object",
        required: ["name"],
        properties: { name: { type: "string" } },
      },
      ErrorResponse: {
        type: "object",
        required: ["error"],
        properties: { error: { type: "string", const: "not_found" } },
      },
    },
  },
};

describe("generateTypes", () => {
  it("emits sorted schema types and operation shapes", () => {
    const output = generateTypes(fixture);
    expect(output).toContain('export type ErrorResponse = {\n  readonly error: "not_found";\n};');
    expect(output).toContain('readonly state: "open" | "closed";');
    expect(output).toContain("readonly assigneeId?: string | null;");
    expect(output).toContain("readonly tags?: string[];");
    expect(output).toContain("readonly getWidgetsId: {");
    expect(output).toContain('readonly "404": ErrorResponse;');
    expect(output).toContain("readonly request: WidgetCreate;");
    // Sorted schema order, independent of fixture insertion order.
    expect(output.indexOf("ErrorResponse")).toBeLessThan(output.indexOf("Widget ="));
    expect(output.indexOf("Widget =")).toBeLessThan(output.indexOf("WidgetCreate"));
  });

  it("is deterministic for the same document", () => {
    expect(generateTypes(fixture)).toBe(generateTypes(structuredClone(fixture)));
  });

  it("changes when the contract changes, which is what the drift check relies on", () => {
    const changed = structuredClone(fixture);
    changed.components.schemas.Widget.properties.state.enum = ["open"];
    expect(generateTypes(changed)).not.toBe(generateTypes(fixture));
  });
});

describe("schemaToType", () => {
  it("maps unknown shapes to unknown, never any", () => {
    expect(schemaToType(undefined)).toBe("unknown");
    expect(schemaToType("string")).toBe("unknown");
    expect(schemaToType({ $ref: "#/components/parameters/X" })).toBe("unknown");
    expect(schemaToType({ $ref: "#/components/schemas/not-valid!" })).toBe("unknown");
    expect(schemaToType({ type: "object", additionalProperties: { type: "integer" } })).toBe(
      "Record<string, number>",
    );
    expect(schemaToType({ type: "object", additionalProperties: false })).toBe(
      "Record<string, never>",
    );
    expect(schemaToType({ type: "object" })).toBe("Record<string, unknown>");
    expect(schemaToType({})).toBe("Record<string, unknown>");
  });

  it("maps scalars, combinators and arrays", () => {
    expect(schemaToType({ type: "integer" })).toBe("number");
    expect(schemaToType({ type: "number" })).toBe("number");
    expect(schemaToType({ type: "boolean" })).toBe("boolean");
    expect(schemaToType({ type: "null" })).toBe("null");
    expect(schemaToType({ enum: [] })).toBe("never");
    expect(schemaToType({ oneOf: [{ type: "string" }, { type: "null" }] })).toBe("string | null");
    expect(schemaToType({ anyOf: [{ type: "boolean" }] })).toBe("boolean");
    expect(
      schemaToType({
        allOf: [{ $ref: "#/components/schemas/A" }, { $ref: "#/components/schemas/B" }],
      }),
    ).toBe("A & B");
    expect(schemaToType({ type: "array", items: { enum: ["a", "b"] } })).toBe('("a" | "b")[]');
    expect(
      schemaToType({
        type: "array",
        items: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      }),
    ).toBe("{\n  readonly id: string;\n}[]");
  });

  it("quotes non-identifier keys and emits index signatures", () => {
    const output = schemaToType({
      type: "object",
      properties: { "x-custom": { type: "string" } },
      additionalProperties: { type: "number" },
    });
    expect(output).toContain('readonly "x-custom"?: string;');
    expect(output).toContain("readonly [key: string]: number;");
  });

  it("breaks a union of object literals onto leading-pipe lines, as Prettier does", () => {
    const tagged = (kind: string) => ({
      type: "object",
      properties: { kind: { const: kind } },
      required: ["kind"],
    });
    const output = schemaToType({
      type: "object",
      properties: { policy: { oneOf: [tagged("a"), tagged("b")] } },
      required: ["policy"],
    });
    expect(output).toBe(
      [
        "{",
        "  readonly policy:",
        "    | {",
        '        readonly kind: "a";',
        "      }",
        "    | {",
        '        readonly kind: "b";',
        "      };",
        "}",
      ].join("\n"),
    );
  });

  it("keeps a single object literal unioned with null on one line", () => {
    const output = schemaToType({
      oneOf: [{ type: "object", properties: { id: { type: "string" } } }, { type: "null" }],
    });
    expect(output).toBe("{\n  readonly id?: string;\n} | null");
  });

  it("starts a top-level union of objects on its own line", () => {
    const output = generateTypes({
      components: {
        schemas: {
          Choice: {
            oneOf: [
              { type: "object", properties: { a: { type: "string" } } },
              { type: "object", properties: { b: { type: "string" } } },
            ],
          },
        },
      },
    });
    expect(output).toContain(
      "export type Choice =\n  | {\n      readonly a?: string;\n    }\n  | {\n      readonly b?: string;\n    };",
    );
  });
});

describe("generateTypes edge cases", () => {
  it("handles an empty document and operationId names", () => {
    expect(generateTypes({})).toContain("export interface ApiOperations {\n}");
    const output = generateTypes({
      paths: {
        "/things": {
          get: { operationId: "listThings", responses: {} },
          summary: "ignored non-operation",
        },
        "/broken": "not an object",
      },
    });
    expect(output).toContain("readonly listThings: {");
    expect(output).not.toContain("broken");
  });
});

describe("main", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("writes generated types from a JSON input and passes its own drift check", async () => {
    const dir = await mkdtemp(join(tmpdir(), "verixa-typegen-"));
    const input = join(dir, "openapi.json");
    const output = join(dir, "api-types.ts");
    await writeFile(input, JSON.stringify(fixture));
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    await expect(main(["--input", input, "--output", output])).resolves.toBe(0);
    expect(await readFile(output, "utf8")).toBe(generateTypes(fixture));
    await expect(main(["--input", input, "--output", output, "--check"])).resolves.toBe(0);
  });

  it("fails the drift check when the committed output is stale or missing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "verixa-typegen-"));
    const input = join(dir, "openapi.json");
    const output = join(dir, "api-types.ts");
    await writeFile(input, JSON.stringify(fixture));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(main(["--check", "--input", input, "--output", output])).resolves.toBe(1);
    await writeFile(output, "// stale\n");
    await expect(main(["--check", "--input", input, "--output", output])).resolves.toBe(1);
  });

  it("loads YAML input and URL input", async () => {
    const dir = await mkdtemp(join(tmpdir(), "verixa-typegen-"));
    const yamlInput = join(dir, "openapi.yaml");
    const yamlOutput = join(dir, "yaml-types.ts");
    await writeFile(
      yamlInput,
      "openapi: 3.1.0\npaths: {}\ncomponents:\n  schemas:\n    Thing:\n      type: object\n      properties:\n        id:\n          type: string\n",
    );
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    await expect(main(["--input", yamlInput, "--output", yamlOutput])).resolves.toBe(0);
    expect(await readFile(yamlOutput, "utf8")).toContain("export type Thing = {");

    const urlOutput = join(dir, "url-types.ts");
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve({ text: () => Promise.resolve(JSON.stringify(fixture)) })),
    );
    await expect(
      main(["--input", "https://example.test/openapi.json", "--output", urlOutput]),
    ).resolves.toBe(0);
    expect(await readFile(urlOutput, "utf8")).toBe(generateTypes(fixture));
  });
});
