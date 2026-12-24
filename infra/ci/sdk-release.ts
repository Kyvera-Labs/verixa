#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Helpers for the SDK publishing pipeline (.github/workflows/publish-sdk.yml).
 *
 * Kept as plain functions so the rules that decide whether a release may go
 * out are unit-tested (tests/ci/sdk-release.spec.ts) instead of living as
 * untestable shell in a workflow file.
 */

/**
 * Stable semver only, with a dedicated `sdk-v` prefix. The repository already
 * uses `vX.Y.Z` tags for the platform release (release.yml, semantic-release),
 * and the SDK versions independently of the platform, so sharing a tag
 * namespace would make one release trigger the other's pipeline. Pre-release
 * tags are deliberately not matched: publishing one would need a non-`latest`
 * dist-tag, and a half-handled pre-release is worse than none.
 */
export const SDK_TAG_PATTERN = /^sdk-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function versionFromTag(tag: string): string {
  const match = SDK_TAG_PATTERN.exec(tag);
  if (match === null) {
    throw new Error(`"${tag}" is not an SDK release tag (expected sdk-vMAJOR.MINOR.PATCH).`);
  }
  return `${match[1] ?? ""}.${match[2] ?? ""}.${match[3] ?? ""}`;
}

/**
 * The tag and package.json must agree. The tag is what a human decided to
 * release; package.json is what npm will actually publish. If they differ,
 * the registry would carry a version nobody tagged.
 */
export function assertTagMatchesPackage(tag: string, packageJson: string): string {
  const version = versionFromTag(tag);
  const manifest = JSON.parse(packageJson) as { version?: unknown; private?: unknown };
  if (manifest.private === true) {
    throw new Error("packages/sdk/package.json is marked private; npm would refuse to publish it.");
  }
  if (manifest.version !== version) {
    throw new Error(
      `Tag ${tag} does not match packages/sdk/package.json version ${String(manifest.version)}. ` +
        "Bump the version in a merged pull request, then tag that commit.",
    );
  }
  return version;
}

export interface ParsedCommit {
  readonly hash: string;
  readonly type: string;
  readonly scope: string | undefined;
  readonly description: string;
  readonly breaking: boolean;
}

/** Returns undefined for a subject that is not a Conventional Commit; those are left out of the changelog. */
export function parseCommit(hash: string, subject: string, body = ""): ParsedCommit | undefined {
  // Parsed by hand: a nested-optional regex over commit text trips the repo's
  // unsafe-regex lint rule, and this is simple enough not to need one.
  const trimmed = subject.trim();
  const separator = trimmed.indexOf(": ");
  if (separator <= 0) return undefined;
  const description = trimmed.slice(separator + 2).trim();
  let prefix = trimmed.slice(0, separator);
  const bang = prefix.endsWith("!");
  if (bang) prefix = prefix.slice(0, -1);
  let scope: string | undefined;
  const open = prefix.indexOf("(");
  if (open !== -1) {
    if (!prefix.endsWith(")")) return undefined;
    const inner = prefix.slice(open + 1, -1);
    scope = inner === "" ? undefined : inner;
    prefix = prefix.slice(0, open);
  }
  if (description === "" || !/^[a-z]+$/.test(prefix)) return undefined;
  return {
    hash,
    type: prefix,
    scope,
    description,
    breaking: bang || /^BREAKING[ -]CHANGE:/m.test(body),
  };
}

/**
 * Only types that change what a consumer receives get a section. `docs`,
 * `test`, `ci`, `chore`, `style` and `build` are omitted, matching
 * `.releaserc.json`, which also cuts no platform release for them.
 */
const SECTIONS: ReadonlyArray<readonly [type: string, heading: string]> = [
  ["feat", "Features"],
  ["fix", "Bug Fixes"],
  ["perf", "Performance Improvements"],
  ["revert", "Reverts"],
];

export function renderChangelogSection(
  version: string,
  date: string,
  commits: readonly ParsedCommit[],
): string {
  const lines = [`## ${version} (${date})`, ""];
  const breaking = commits.filter((commit) => commit.breaking);
  if (breaking.length > 0) {
    lines.push("### BREAKING CHANGES", "", ...breaking.map(formatEntry), "");
  }
  let any = breaking.length > 0;
  for (const [type, heading] of SECTIONS) {
    const entries = commits.filter((commit) => commit.type === type);
    if (entries.length === 0) continue;
    any = true;
    lines.push(`### ${heading}`, "", ...entries.map(formatEntry), "");
  }
  if (!any) lines.push("No user-facing changes.", "");
  return lines.join("\n");
}

function formatEntry(commit: ParsedCommit): string {
  const scope = commit.scope === undefined ? "" : `**${commit.scope}:** `;
  return `- ${scope}${commit.description} (${commit.hash.slice(0, 7)})`;
}

/** Inserts a new section below the changelog's title block, newest first. */
export function prependSection(changelog: string, section: string): string {
  const marker = "<!-- releases -->";
  if (changelog.includes(marker)) {
    return changelog.replace(marker, `${marker}\n\n${section.trimEnd()}`);
  }
  return `${changelog.trimEnd()}\n\n${section.trimEnd()}\n`;
}

const RECORD = "\u001e";
const FIELD = "\u001f";

function git(args: readonly string[]): string {
  return execFileSync("git", [...args], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

/** Commits that touched packages/sdk between the previous SDK tag (exclusive) and `tag`. */
export function readSdkCommits(previousTag: string | undefined, tag: string): ParsedCommit[] {
  const range = previousTag === undefined ? tag : `${previousTag}..${tag}`;
  const raw = git(["log", range, `--format=%H${FIELD}%s${FIELD}%b${RECORD}`, "--", "packages/sdk"]);
  return raw
    .split(RECORD)
    .map((record) => record.trim())
    .filter((record) => record !== "")
    .flatMap((record) => {
      const [hash = "", subject = "", body = ""] = record.split(FIELD);
      const parsed = parseCommit(hash, subject, body);
      return parsed === undefined ? [] : [parsed];
    });
}

/** The newest earlier SDK tag by version order, so a re-tag of an old version cannot pick a later one. */
export function previousSdkTag(tag: string, allTags: readonly string[]): string | undefined {
  const current = versionFromTag(tag).split(".").map(Number);
  const earlier = allTags
    .filter((candidate) => SDK_TAG_PATTERN.test(candidate) && candidate !== tag)
    .map((candidate) => ({ candidate, parts: versionFromTag(candidate).split(".").map(Number) }))
    .filter(({ parts }) => compareVersions(parts, current) < 0)
    .sort((a, b) => compareVersions(b.parts, a.parts));
  return earlier[0]?.candidate;
}

function compareVersions(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function main(argv: readonly string[]): number {
  const [command, tag, ...rest] = argv;
  const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const manifestPath = resolve(root, "packages/sdk/package.json");
  const changelogPath = resolve(root, "packages/sdk/CHANGELOG.md");
  if (tag === undefined) {
    console.error("Usage: sdk-release.ts <check-tag|changelog> <sdk-vX.Y.Z> [--notes <file>]");
    return 2;
  }
  try {
    const version = assertTagMatchesPackage(tag, readFileSync(manifestPath, "utf8"));
    if (command === "check-tag") {
      console.log(`Tag ${tag} matches packages/sdk/package.json (${version}).`);
      return 0;
    }
    if (command === "changelog") {
      const previous = previousSdkTag(tag, git(["tag", "--list", "sdk-v*"]).split("\n"));
      const commits = readSdkCommits(previous, tag);
      const date = git(["log", "-1", "--format=%cs", tag]).trim();
      const section = renderChangelogSection(version, date, commits);
      writeFileSync(changelogPath, prependSection(readFileSync(changelogPath, "utf8"), section));
      const notesIndex = rest.indexOf("--notes");
      const notesFile = notesIndex === -1 ? undefined : rest[notesIndex + 1];
      if (notesFile !== undefined) writeFileSync(notesFile, section);
      console.log(`Wrote changelog section for ${version} from ${commits.length} commit(s).`);
      return 0;
    }
    console.error(`Unknown command "${String(command)}".`);
    return 2;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
