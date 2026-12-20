import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildApp } from "../app.js";
import type { Container } from "../composition-root.js";

async function main(): Promise<void> {
  const container = {
    identity: {},
    authorization: {},
    audit: {},
  } as unknown as Container;

  const app = buildApp({ container });
  await app.ready();

  const res = await app.inject({ method: "GET", url: "/openapi.json" });
  const repoRoot = resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
  const outPath = resolve(repoRoot, "docs/api/openapi.json");
  // Fixed repository output path, not user input.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  writeFileSync(outPath, JSON.stringify(res.json(), null, 2) + "\n", "utf8");

  await app.close();
}

void main();
