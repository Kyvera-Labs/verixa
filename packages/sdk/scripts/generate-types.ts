/**
 * OpenAPI -> TypeScript type generation for the SDK.
 *
 * Why hand-rolled instead of a codegen dependency: the contract surface we
 * need is component schemas plus per-operation request/response shapes, and a
 * small deterministic emitter keeps the generated file reviewable in diffs.
 * The rejected alternative (openapi-typescript) would add a dependency and
 * emit its own idioms; if the contract grows callbacks/webhooks, revisit.
 *
 * Determinism is a requirement, not a nicety: CI fails when the committed
 * output differs from a fresh run, so every map is emitted in sorted key
 * order and formatting is fixed (the output is prettier-clean as emitted).
 */
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export type JsonObject = Record<string, unknown>;

const HTTP_METHODS = ["get", "put", "post", "delete", "patch", "options", "head"] as const;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sortedKeys(object: JsonObject): string[] {
  return Object.keys(object).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function literal(value: unknown): string {
  return JSON.stringify(value) ?? "unknown";
}

function refToType(ref: string): string {
  const name = ref.split("/").at(-1) ?? "";
  // Only component schemas have emitted names; anything else is unresolved.
  return ref.startsWith("#/components/schemas/") && /^[A-Za-z_$][\w$]*$/.test(name)
    ? name
    : "unknown";
}

function combinatorToType(schema: JsonObject, indent: string): string | undefined {
  if ("const" in schema) return literal(schema["const"]);
  if (Array.isArray(schema["enum"])) {
    return schema["enum"].map(literal).join(" | ") || "never";
  }
  for (const combinator of ["oneOf", "anyOf"] as const) {
    const parts = schema[combinator];
    if (Array.isArray(parts) && parts.length > 0) {
      return unionToType(parts, indent);
    }
  }
  const allOf = schema["allOf"];
  if (Array.isArray(allOf) && allOf.length > 0) {
    return allOf.map((part) => schemaToType(part, indent)).join(" & ");
  }
  return undefined;
}

/**
 * Prettier keeps a union on one line while at most one member is an object
 * literal and the rest are `null`. Past that it breaks the union onto
 * leading-pipe lines and indents each object one level further, so the
 * generator does the same to keep its output prettier-clean. The result then
 * starts with a newline, which callers place straight after the `:` or `=`.
 */
function unionToType(parts: unknown[], indent: string): string {
  const inline = parts.map((part) => schemaToType(part, indent));
  const multiline = inline.filter((type) => type.includes("\n")).length;
  const hugs = multiline <= 1 && inline.every((type) => type.includes("\n") || type === "null");
  if (multiline === 0 || hugs) return inline.join(" | ");
  return parts.map((part) => `\n${indent}  | ${schemaToType(part, `${indent}    `)}`).join("");
}

/** A leading space before `type`, unless it is a broken union that starts on its own line. */
function spaced(type: string): string {
  return type.startsWith("\n") ? type : ` ${type}`;
}

function arrayToType(schema: JsonObject, indent: string): string {
  const items = schemaToType(schema["items"], indent);
  const needsParens = !items.startsWith("{") && (items.includes(" | ") || items.includes(" & "));
  return needsParens ? `(${items})[]` : `${items}[]`;
}

function objectToType(schema: JsonObject, indent: string): string {
  const properties = isObject(schema["properties"]) ? schema["properties"] : undefined;
  const additional = schema["additionalProperties"];
  if (properties === undefined || Object.keys(properties).length === 0) {
    if (isObject(additional)) return `Record<string, ${schemaToType(additional, indent)}>`;
    return additional === false ? "Record<string, never>" : "Record<string, unknown>";
  }
  const required = new Set(
    Array.isArray(schema["required"])
      ? schema["required"].filter((entry): entry is string => typeof entry === "string")
      : [],
  );
  const inner = `${indent}  `;
  const lines = sortedKeys(properties).map((name) => {
    const optional = required.has(name) ? "" : "?";
    const key = /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);
    return `${inner}readonly ${key}${optional}:${spaced(schemaToType(properties[name], inner))};`;
  });
  if (isObject(additional)) {
    lines.push(`${inner}readonly [key: string]: ${schemaToType(additional, inner)};`);
  }
  return `{\n${lines.join("\n")}\n${indent}}`;
}

const SCALAR_TYPES: Record<string, string> = {
  string: "string",
  integer: "number",
  number: "number",
  boolean: "boolean",
  null: "null",
};

/** TypeScript type for one JSON Schema node. Unknown shapes become `unknown`, never `any`. */
export function schemaToType(schema: unknown, indent = ""): string {
  if (!isObject(schema)) return "unknown";
  if (typeof schema["$ref"] === "string") return refToType(schema["$ref"]);
  const combined = combinatorToType(schema, indent);
  if (combined !== undefined) return combined;

  const type: unknown = schema["type"];
  if (Array.isArray(type)) {
    // OpenAPI 3.1 nullable form: type: [string, "null"].
    return type
      .map((entry: unknown) =>
        entry === "null" ? "null" : schemaToType({ ...schema, type: entry }, indent),
      )
      .join(" | ");
  }
  if (typeof type === "string" && type in SCALAR_TYPES) return SCALAR_TYPES[type] ?? "unknown";
  if (type === "array") return arrayToType(schema, indent);
  return objectToType(schema, indent);
}

function operationName(method: string, path: string): string {
  const parts = path
    .split("/")
    .filter(Boolean)
    .map((segment) =>
      segment
        .replace(/[{}]/g, "")
        .split(/[-_]/)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(""),
    );
  return `${method}${parts.join("")}`;
}

function jsonSchemaOf(container: unknown): unknown {
  if (!isObject(container)) return undefined;
  const content = container["content"];
  if (!isObject(content)) return undefined;
  const json = content["application/json"];
  return isObject(json) ? json["schema"] : undefined;
}

function responseLines(operation: JsonObject, responses: JsonObject): string[] {
  const operationResponses = isObject(operation["responses"]) ? operation["responses"] : {};
  return sortedKeys(operationResponses).map((status) => {
    let response = operationResponses[status];
    if (isObject(response) && typeof response["$ref"] === "string") {
      response = responses[response["$ref"].split("/").at(-1) ?? ""];
    }
    const schema = jsonSchemaOf(response);
    const type = schema === undefined ? "unknown" : schemaToType(schema, "      ");
    return `      readonly ${JSON.stringify(status)}: ${type};`;
  });
}

function operationLines(
  method: string,
  path: string,
  operation: JsonObject,
  responses: JsonObject,
): string[] {
  const name =
    typeof operation["operationId"] === "string"
      ? operation["operationId"]
      : operationName(method, path);
  const requestSchema = jsonSchemaOf(operation["requestBody"]);
  const lines = [
    `  readonly ${name}: {`,
    `    readonly method: ${JSON.stringify(method.toUpperCase())};`,
    `    readonly path: ${JSON.stringify(path)};`,
  ];
  if (requestSchema !== undefined) {
    lines.push(`    readonly request: ${schemaToType(requestSchema, "    ")};`);
  }
  lines.push("    readonly responses: {", ...responseLines(operation, responses), "    };", "  };");
  return lines;
}

/** Emits the full generated module for a parsed OpenAPI document. Pure and deterministic. */
export function generateTypes(document: JsonObject): string {
  const components = isObject(document["components"]) ? document["components"] : {};
  const schemas = isObject(components["schemas"]) ? components["schemas"] : {};
  const paths = isObject(document["paths"]) ? document["paths"] : {};
  const responses = isObject(components["responses"]) ? components["responses"] : {};

  const out: string[] = [
    "/**",
    " * Generated by packages/sdk/scripts/generate-types.ts from the OpenAPI",
    " * contract. Do not edit by hand: CI regenerates this file and fails on",
    " * any difference. Run `pnpm --filter @verixa/sdk generate:types`.",
    " */",
    "",
  ];

  for (const name of sortedKeys(schemas)) {
    out.push(`export type ${name} =${spaced(schemaToType(schemas[name]))};`, "");
  }

  out.push("/** Per-operation request/response shapes, keyed by derived operation name. */");
  out.push("export interface ApiOperations {");
  for (const path of sortedKeys(paths)) {
    const pathItem = paths[path];
    if (!isObject(pathItem)) continue;
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (isObject(operation)) out.push(...operationLines(method, path, operation, responses));
    }
  }
  out.push("}", "");
  return out.join("\n");
}

async function loadDocument(input: string): Promise<JsonObject> {
  const text = /^https?:\/\//.test(input)
    ? await (await fetch(input)).text()
    : // eslint-disable-next-line security/detect-non-literal-fs-filename -- operator-supplied CLI path, same trust as argv
      await readFile(input, "utf8");
  if (input.endsWith(".json") || text.trimStart().startsWith("{")) {
    return JSON.parse(text) as JsonObject;
  }
  // YAML is a root-workspace devDependency; resolve it from there rather than
  // adding a second copy to the SDK, whose published surface stays dep-free.
  const require = createRequire(import.meta.url);
  const yamlPath = require.resolve("yaml", {
    paths: [resolve(dirname(fileURLToPath(import.meta.url)), "../../..")],
  });
  const yaml = (await import(pathToFileURL(yamlPath).href)) as {
    parse: (source: string) => unknown;
  };
  return yaml.parse(text) as JsonObject;
}

/** CLI entry: `--input`/`--output` paths or URL, `--check` for drift detection. */
export async function main(argv: string[]): Promise<number> {
  const args = new Map<string, string>();
  let check = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--check") check = true;
    else if (arg.startsWith("--")) args.set(arg.slice(2), argv[++i] ?? "");
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const input = args.get("input") ?? resolve(here, "../../../apps/api/openapi/openapi.yaml");
  const output = args.get("output") ?? resolve(here, "../src/generated/api-types.ts");
  const generated = generateTypes(await loadDocument(input));
  if (check) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- operator-supplied CLI path
    const committed = await readFile(output, "utf8").catch(() => "");
    if (committed !== generated) {
      console.error(
        `Generated types are stale: ${output} differs from ${input}. ` +
          "Run `pnpm --filter @verixa/sdk generate:types` and commit the result.",
      );
      return 1;
    }
    console.log("Generated SDK types match the OpenAPI contract.");
    return 0;
  }
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- operator-supplied CLI path
  await writeFile(output, generated);
  console.log(`Wrote ${output} from ${input}.`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
