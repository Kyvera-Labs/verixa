import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { GetComplianceDashboard } from "@verixa/compliance";

import { buildApp } from "../app.js";
import type { Container } from "../composition-root.js";

async function main(): Promise<void> {
  const container = {
    identity: {},
    authorization: {},
    audit: {},
    // Route modules mounted only when their use case exists must be supplied here to be documented.
    complianceDashboard: new GetComplianceDashboard({}),
  } as unknown as Container;

  const app = buildApp({ container });
  await app.ready();

  const res = await app.inject({ method: "GET", url: "/openapi.json" });
  const repoRoot = resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
  const outPath = resolve(repoRoot, "docs/api/openapi.json");
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repository output path, not user input
  writeFileSync(outPath, JSON.stringify(res.json(), null, 2) + "\n", "utf8");

  await app.close();
}

void main();
