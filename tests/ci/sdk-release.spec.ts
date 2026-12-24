import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  assertTagMatchesPackage,
  parseCommit,
  previousSdkTag,
  prependSection,
  readSdkCommits,
  renderChangelogSection,
  versionFromTag,
} from "../../infra/ci/sdk-release.js";

const manifest = (version: string, extra: object = {}): string =>
  JSON.stringify({ name: "@verixa/sdk", version, ...extra });

describe("SDK release tag rules", () => {
  it("extracts the version from a stable sdk tag", () => {
    expect(versionFromTag("sdk-v1.2.3")).toBe("1.2.3");
  });

  it.each(["v1.2.3", "sdk-v1.2", "sdk-v1.2.3-rc.1", "sdk-v01.2.3", "sdk-v1.2.3 ", "x-sdk-v1.2.3"])(
    "rejects %j, so a stray tag cannot start a publish",
    (tag) => {
      expect(() => versionFromTag(tag)).toThrow(/not an SDK release tag/);
    },
  );

  it("accepts a tag that matches package.json", () => {
    expect(assertTagMatchesPackage("sdk-v0.2.0", manifest("0.2.0"))).toBe("0.2.0");
  });

  it("blocks a tag that disagrees with package.json", () => {
    expect(() => assertTagMatchesPackage("sdk-v0.3.0", manifest("0.2.0"))).toThrow(
      /does not match/,
    );
  });

  it("blocks publishing while the package is still private", () => {
    expect(() =>
      assertTagMatchesPackage("sdk-v0.2.0", manifest("0.2.0", { private: true })),
    ).toThrow(/private/);
  });
});

describe("SDK changelog generation", () => {
  it("parses conventional headers and detects breaking changes", () => {
    expect(parseCommit("abcdef123", "feat(sdk): add roles")).toMatchObject({
      type: "feat",
      scope: "sdk",
      breaking: false,
    });
    expect(parseCommit("a", "fix!: drop old route")?.breaking).toBe(true);
    expect(parseCommit("a", "fix: x", "BREAKING CHANGE: gone")?.breaking).toBe(true);
    expect(parseCommit("a", "Merge pull request #1 from x/y")).toBeUndefined();
  });

  it("groups user-facing types and omits chores, docs and tests", () => {
    const commits = [
      parseCommit("1111111aaa", "feat(sdk): add roles resource"),
      parseCommit("2222222bbb", "fix: encode path segments"),
      parseCommit("3333333ccc", "docs: reword guide"),
      parseCommit("4444444ddd", "chore: bump dev dependency"),
      parseCommit("5555555eee", "feat!: rename client option"),
    ].flatMap((commit) => (commit === undefined ? [] : [commit]));

    const section = renderChangelogSection("0.2.0", "2026-12-23", commits);

    expect(section).toContain("## 0.2.0 (2026-12-23)");
    expect(section).toContain("### BREAKING CHANGES");
    expect(section).toContain("- rename client option (5555555)");
    expect(section).toContain("### Features");
    expect(section).toContain("- **sdk:** add roles resource (1111111)");
    expect(section).toContain("### Bug Fixes");
    expect(section).not.toContain("reword guide");
    expect(section).not.toContain("bump dev dependency");
  });

  it("states when a release has no user-facing commits", () => {
    expect(renderChangelogSection("0.2.1", "2026-12-24", [])).toContain("No user-facing changes.");
  });

  it("prepends newest first below the marker", () => {
    const base = "# Changelog\n\n<!-- releases -->\n\n## 0.1.0 (2026-01-01)\n";
    const result = prependSection(base, "## 0.2.0 (2026-02-01)\n");
    expect(result.indexOf("0.2.0")).toBeLessThan(result.indexOf("0.1.0"));
  });

  it("picks the closest earlier tag by version, not by creation order", () => {
    const tags = ["sdk-v0.9.0", "sdk-v0.10.0", "sdk-v1.0.0", "v3.0.0", "sdk-v0.2.0"];
    expect(previousSdkTag("sdk-v1.0.0", tags)).toBe("sdk-v0.10.0");
    expect(previousSdkTag("sdk-v0.2.0", tags)).toBeUndefined();
  });
});

describe("readSdkCommits against a real git history", () => {
  it("includes only commits that touched packages/sdk between two tags", () => {
    const dir = mkdtempSync(join(tmpdir(), "sdk-release-"));
    const git = (...args: string[]): string =>
      execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    try {
      git("init", "-q");
      git("config", "user.email", "ci@example.com");
      git("config", "user.name", "ci");
      git("config", "commit.gpgsign", "false");
      mkdirSync(join(dir, "packages/sdk"), { recursive: true });
      mkdirSync(join(dir, "apps"), { recursive: true });
      const commit = (file: string, message: string): void => {
        writeFileSync(join(dir, file), `${message}\n${Math.random()}`);
        git("add", ".");
        git("commit", "-q", "-m", message);
      };
      commit("packages/sdk/a.txt", "feat(sdk): first");
      git("tag", "sdk-v0.1.0");
      commit("apps/unrelated.txt", "feat: unrelated to the sdk");
      commit("packages/sdk/b.txt", "fix(sdk): second");
      git("tag", "sdk-v0.2.0");

      const original = process.cwd();
      process.chdir(dir);
      try {
        const commits = readSdkCommits("sdk-v0.1.0", "sdk-v0.2.0");
        expect(commits.map((c) => c.description)).toEqual(["second"]);
      } finally {
        process.chdir(original);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("publish-sdk workflow wiring", () => {
  const workflow = readFileSync(
    join(import.meta.dirname, "..", "..", ".github", "workflows", "publish-sdk.yml"),
    "utf8",
  );
  const publishJob = workflow.slice(workflow.indexOf("\n  publish:"));

  it("only publishes after the verify job, and only on a tag push", () => {
    expect(publishJob).toContain("needs: verify");
    expect(publishJob).toContain("if: github.event_name == 'push'");
  });

  it("publishes with provenance and the id-token permission it needs", () => {
    expect(publishJob).toContain("--provenance");
    expect(publishJob).toContain("id-token: write");
  });

  it("gates the publish on the SDK coverage thresholds", () => {
    expect(workflow).toContain("pnpm --filter @verixa/sdk test:coverage");
  });

  it("never gives the pull-request dry run a publish credential", () => {
    const verifyJob = workflow.slice(0, workflow.indexOf("\n  publish:"));
    expect(verifyJob).not.toContain("NPM_TOKEN");
    expect(verifyJob).toContain("--dry-run");
  });

  it("keeps the SDK publishable", () => {
    const manifest = JSON.parse(
      readFileSync(
        join(import.meta.dirname, "..", "..", "packages", "sdk", "package.json"),
        "utf8",
      ),
    ) as { private?: boolean; publishConfig?: { access?: string; provenance?: boolean } };
    expect(manifest.private).toBeUndefined();
    expect(manifest.publishConfig).toEqual({ access: "public", provenance: true });
  });
});
