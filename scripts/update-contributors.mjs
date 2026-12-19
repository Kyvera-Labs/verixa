#!/usr/bin/env node
/**
 * Contributor recognition: keeps the README contributors table in sync with
 * `.all-contributorsrc`.
 *
 * Why a local script instead of the all-contributors GitHub App: the app
 * needs installation permissions on the org and writes on its own schedule;
 * this runs in our own workflow with a token we scope, and the same command
 * works locally for a dry run. The data file stays all-contributors-shaped
 * (`contributors[]` with `login`, `name`, `contributions[]`) so adopting the
 * upstream tooling later is a migration, not a rewrite.
 *
 * Contribution types are deliberately not just "code": docs, review, design,
 * triage and testing are the work that keeps a project alive and the least
 * visible in commit counts, so they are first-class entries here.
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Recognised contribution types and the label suffix that grants each. */
export const CONTRIBUTION_TYPES = {
  code: "Code",
  doc: "Documentation",
  review: "Review",
  design: "Design",
  ideas: "Ideas",
  infra: "Infrastructure",
  test: "Tests",
  bug: "Bug reports",
  question: "Answering questions",
  translation: "Translation",
};

export const TABLE_START = "<!-- ALL-CONTRIBUTORS-LIST:START -->";
export const TABLE_END = "<!-- ALL-CONTRIBUTORS-LIST:END -->";

/** Types granted by `recognition:<type>` labels; unknown labels are ignored. */
export function typesFromLabels(labels) {
  const types = [];
  for (const label of labels) {
    const name = typeof label === "string" ? label : label?.name;
    if (typeof name !== "string" || !name.startsWith("recognition:")) continue;
    const type = name.slice("recognition:".length);
    if (type in CONTRIBUTION_TYPES && !types.includes(type)) types.push(type);
  }
  return types.sort();
}

/**
 * Adds `login` with `types`, or merges types into the existing entry.
 * Returns a new config; contributors stay sorted by login so diffs are stable.
 */
export function addContributor(config, login, types) {
  const contributors = [...(config.contributors ?? [])];
  const existing = contributors.find((entry) => entry.login === login);
  if (existing) {
    existing.contributions = [...new Set([...(existing.contributions ?? []), ...types])].sort();
  } else {
    contributors.push({ login, name: login, contributions: [...new Set(types)].sort() });
  }
  contributors.sort((a, b) => (a.login < b.login ? -1 : a.login > b.login ? 1 : 0));
  return { ...config, contributors };
}

/** Markdown table body between the README markers. */
export function renderTable(config) {
  const contributors = config.contributors ?? [];
  if (contributors.length === 0) {
    return "_No contributors recognised yet. See CONTRIBUTING.md for how recognition works._";
  }
  const rows = contributors.map((entry) => {
    const kinds = (entry.contributions ?? [])
      .map((type) => CONTRIBUTION_TYPES[type] ?? type)
      .join(", ");
    return `| [@${entry.login}](https://github.com/${entry.login}) | ${kinds} |`;
  });
  return ["| Contributor | Contributions |", "| --- | --- |", ...rows].join("\n");
}

/** Replaces the marked table in `readme`; throws if the markers are missing. */
export function updateReadme(readme, config) {
  const start = readme.indexOf(TABLE_START);
  const end = readme.indexOf(TABLE_END);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`README is missing the ${TABLE_START} / ${TABLE_END} markers`);
  }
  return `${readme.slice(0, start + TABLE_START.length)}\n\n${renderTable(config)}\n\n${readme.slice(end)}`;
}

async function main(argv) {
  const args = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith("--")) args.set(argv[i].slice(2), argv[++i] ?? "");
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const configPath = resolve(root, ".all-contributorsrc");
  const readmePath = resolve(root, "README.md");
  let config = JSON.parse(await readFile(configPath, "utf8"));

  const login = args.get("login");
  const labels = (args.get("labels") ?? "").split(",").filter(Boolean);
  if (login) {
    const types = typesFromLabels(labels);
    if (types.length === 0) {
      console.log(`No recognition:* labels for ${login}; nothing to update.`);
      return 0;
    }
    config = addContributor(config, login, types);
    await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
  }
  await writeFile(readmePath, updateReadme(await readFile(readmePath, "utf8"), config));
  console.log("Contributors table updated.");
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
