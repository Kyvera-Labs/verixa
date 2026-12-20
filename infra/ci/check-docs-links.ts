#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";

/**
 * Docs CI checker (Issue #394 / roadmap 440).
 *
 * Two modes:
 * - `--mode=internal` (default, blocking): validates Markdown style invariants
 *   (balanced code fences, non-empty docs, relative file link targets) across
 *   `docs/` and `README.md`. VitePress's own build checks rendered page links
 *   (`ignoreDeadLinks: false`) and snippet regions (`verixa-snippet-regions`);
 *   this script complements it by checking raw Markdown invariants and
 *   relative repo links (e.g. `../blob/main/...` or `../../packages/...`) before
 *   the VitePress build runs.
 * - `--mode=external` (scheduled, non-blocking): checks external HTTP(S) URLs
 *   and writes a Markdown report for maintainers without blocking PRs on
 *   third-party site flakes.
 */

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const DOCS_DIR = join(REPO_ROOT, "docs");
const IGNORED_EXTERNAL_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "example.com",
  "example.org",
]);

interface InternalIssue {
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

interface ExternalResult {
  readonly url: string;
  readonly status: number | "error";
  readonly ok: boolean;
  readonly detail: string;
  readonly sources: readonly string[];
}

function collectMarkdownFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".vitepress" || entry === "dist") {
      continue;
    }
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectMarkdownFiles(full));
    } else if (entry.endsWith(".md")) {
      results.push(full);
    }
  }
  return results.sort();
}

function stripFencedCodeBlocks(lines: readonly string[]): {
  cleanLines: string[];
  unclosedFenceLine: number | null;
} {
  const cleanLines: string[] = [];
  let inFence = false;
  let fenceStartLine: number | null = null;
  let fenceMarker = "";

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trimStart();
    const match = /^(`{3,}|~{3,})/.exec(trimmed);
    if (match) {
      const marker = match[1] ?? "";
      if (!inFence) {
        inFence = true;
        fenceStartLine = i + 1;
        fenceMarker = marker[0] ?? "`";
        cleanLines.push("");
        continue;
      }
      if (marker[0] === fenceMarker && trimmed.slice(marker.length).trim().length === 0) {
        inFence = false;
        fenceStartLine = null;
        fenceMarker = "";
        cleanLines.push("");
        continue;
      }
    }
    cleanLines.push(inFence ? "" : line);
  }

  return { cleanLines, unclosedFenceLine: inFence ? fenceStartLine : null };
}

function checkInternalDocs(files: readonly string[]): InternalIssue[] {
  const issues: InternalIssue[] = [];
  const linkPattern = /!?\[[^\]]*\]\(([^)\s]+)/g;

  for (const file of files) {
    const relFile = relative(REPO_ROOT, file);
    const content = readFileSync(file, "utf8");
    const lines = content.split(/\r?\n/);

    if (content.trim().length === 0) {
      issues.push({ file: relFile, line: 1, message: "Markdown file is empty" });
      continue;
    }

    const { cleanLines, unclosedFenceLine } = stripFencedCodeBlocks(lines);
    if (unclosedFenceLine !== null) {
      issues.push({
        file: relFile,
        line: unclosedFenceLine,
        message: "Unclosed fenced code block",
      });
    }

    for (let i = 0; i < cleanLines.length; i += 1) {
      const line = cleanLines[i] ?? "";
      // Strip inline code spans before scanning links so example syntax like `[a](b)` in backticks is ignored.
      const withoutInlineCode = line.replace(/`[^`]*`/g, "");
      let match: RegExpExecArray | null;
      linkPattern.lastIndex = 0;
      while ((match = linkPattern.exec(withoutInlineCode)) !== null) {
        const rawTarget = match[1] ?? "";
        if (
          rawTarget.length === 0 ||
          rawTarget.startsWith("#") ||
          rawTarget.startsWith("http://") ||
          rawTarget.startsWith("https://") ||
          rawTarget.startsWith("mailto:") ||
          rawTarget.startsWith("file:")
        ) {
          continue;
        }

        const targetPath = rawTarget.split("#")[0]?.split("?")[0] ?? "";
        if (targetPath.length === 0) {
          continue;
        }

        // VitePress root-relative `/foo/bar` links are validated by `vitepress build` (`ignoreDeadLinks: false`).
        if (targetPath.startsWith("/")) {
          continue;
        }

        const resolved = resolve(dirname(file), targetPath);
        // Only enforce existence for links that stay inside `docs/` (or `.md` links);
        // `docs/.vitepress/config.ts` rewrites links leaving `docs/` to GitHub blob URLs.
        if (!resolved.startsWith(DOCS_DIR) && !targetPath.endsWith(".md")) {
          continue;
        }
        const candidates = [resolved, `${resolved}.md`, join(resolved, "index.md")];
        if (!candidates.some((candidate) => existsSync(candidate))) {
          issues.push({
            file: relFile,
            line: i + 1,
            message: `Broken relative link target: ${rawTarget}`,
          });
        }
      }
    }
  }

  return issues;
}

function collectExternalUrls(files: readonly string[]): Map<string, Set<string>> {
  const urls = new Map<string, Set<string>>();
  const urlPattern = /https?:\/\/[^\s)>"'`]+/g;

  for (const file of files) {
    const relFile = relative(REPO_ROOT, file);
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    const { cleanLines } = stripFencedCodeBlocks(lines);

    for (const line of cleanLines) {
      let match: RegExpExecArray | null;
      urlPattern.lastIndex = 0;
      while ((match = urlPattern.exec(line)) !== null) {
        const raw = (match[0] ?? "").replace(/[.,;:!?]+$/, "");
        try {
          const parsed = new URL(raw);
          if (
            IGNORED_EXTERNAL_HOSTS.has(parsed.hostname) ||
            raw.includes("<") ||
            raw.includes("{")
          ) {
            continue;
          }
          const sources = urls.get(raw) ?? new Set<string>();
          sources.add(relFile);
          urls.set(raw, sources);
        } catch {
          // Ignore malformed template URLs in prose.
        }
      }
    }
  }

  return urls;
}

async function probeUrl(url: string, sources: readonly string[]): Promise<ExternalResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    let response = await fetch(url, {
      method: "HEAD",
      redirect: "follow",
      signal: controller.signal,
    });
    if (response.status === 405 || response.status === 403) {
      response = await fetch(url, { method: "GET", redirect: "follow", signal: controller.signal });
    }
    return {
      url,
      status: response.status,
      ok: response.ok,
      detail: response.statusText || String(response.status),
      sources,
    };
  } catch (error) {
    return {
      url,
      status: "error",
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
      sources,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function runExternalCheck(
  files: readonly string[],
  reportPath: string | undefined,
): Promise<void> {
  const urlMap = collectExternalUrls(files);
  const entries = [...urlMap.entries()].sort(([a], [b]) => a.localeCompare(b));
  const results: ExternalResult[] = [];
  const concurrency = 6;

  for (let i = 0; i < entries.length; i += concurrency) {
    const batch = entries.slice(i, i + concurrency);
    const batchResults = await Promise.all(
      batch.map(([url, sources]) => probeUrl(url, [...sources].sort())),
    );
    results.push(...batchResults);
  }

  const broken = results.filter((r) => !r.ok);
  const lines = [
    "# External Documentation Link Check Report",
    "",
    `- Checked URLs: ${String(results.length)}`,
    `- Healthy: ${String(results.length - broken.length)}`,
    `- Broken / unreachable: ${String(broken.length)}`,
    "",
  ];

  if (broken.length > 0) {
    lines.push(
      "## Broken or unreachable links",
      "",
      "| URL | Status | Detail | Referenced in |",
      "| --- | --- | --- | --- |",
    );
    for (const item of broken) {
      lines.push(
        `| ${item.url} | ${String(item.status)} | ${item.detail} | ${item.sources.join(", ")} |`,
      );
    }
    lines.push("");
  }

  const report = `${lines.join("\n")}\n`;
  if (reportPath) {
    writeFileSync(reportPath, report, "utf8");
  }
  console.log(report);
  if (broken.length > 0) {
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const modeArg = args.find((a) => a.startsWith("--mode="))?.slice("--mode=".length) ?? "internal";
  const reportIndex = args.indexOf("--report");
  const reportPath = reportIndex >= 0 ? args[reportIndex + 1] : undefined;

  const files = [...collectMarkdownFiles(DOCS_DIR), join(REPO_ROOT, "README.md")].filter((f) =>
    existsSync(f),
  );

  if (modeArg === "external") {
    await runExternalCheck(files, reportPath);
    return;
  }

  const issues = checkInternalDocs(files);
  if (issues.length > 0) {
    for (const issue of issues) {
      console.error(`${issue.file}:${String(issue.line)}: ${issue.message}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(`Checked ${String(files.length)} Markdown files: no internal link or fence errors.`);
}

main().catch((error: unknown) => {
  console.error("Docs link check failed:", error);
  process.exitCode = 1;
});
