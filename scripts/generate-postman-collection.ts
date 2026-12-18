import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";

import {
  convertOpenApiToPostman,
  createPostmanEnvironment,
  type OpenApiDocument,
} from "../packages/sdk/src/postman.js";

const rootDir = path.resolve(import.meta.dirname, "..");
const openApiPath = path.join(rootDir, "apps", "api", "openapi", "openapi.yaml");
const outputDir = path.join(rootDir, "docs", "api");

const rawYaml = readFileSync(openApiPath, "utf8");
const spec = parse(rawYaml) as OpenApiDocument;

const collection = convertOpenApiToPostman(spec);
const localEnv = createPostmanEnvironment("Verixa Local", "http://localhost:3000");
const stagingEnv = createPostmanEnvironment("Verixa Staging", "https://api.example.com");

mkdirSync(outputDir, { recursive: true });
writeFileSync(
  path.join(outputDir, "verixa.postman_collection.json"),
  `${JSON.stringify(collection, null, 2)}\n`,
  "utf8",
);
writeFileSync(
  path.join(outputDir, "verixa.local.postman_environment.json"),
  `${JSON.stringify(localEnv, null, 2)}\n`,
  "utf8",
);
writeFileSync(
  path.join(outputDir, "verixa.staging.postman_environment.json"),
  `${JSON.stringify(stagingEnv, null, 2)}\n`,
  "utf8",
);
