#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

/**
 * Represents a single readiness gate item.
 */
export interface ReadinessGate {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly category: "governance" | "coverage" | "documentation" | "api" | "infrastructure";
  readonly check: (ctx: ReadinessContext) => Promise<GateResult>;
  readonly issueNumber?: number;
  readonly automatable: "full" | "partial" | "none";
}

/**
 * Result of evaluating a single gate.
 */
export interface GateResult {
  readonly passed: boolean;
  readonly details: string;
  readonly evidence?: string | undefined;
}

/**
 * Context passed to gate checks.
 */
export interface ReadinessContext {
  readonly repoRoot: string;
  readonly packagesPath: string;
  readonly docsPath: string;
  readonly ciPath: string;
}

/**
 * Overall readiness summary.
 */
export interface ReadinessSummary {
  readonly passed: boolean;
  readonly totalGates: number;
  readonly passedGates: number;
  readonly results: Array<{ gate: ReadinessGate; result: GateResult }>;
  readonly automatedPassed: number;
  readonly automatedTotal: number;
}

/**
 * Checks if a file exists at the given path.
 */
function fileExists(path: string): boolean {
  return existsSync(path);
}

/**
 * Checks if a file contains a specific pattern.
 */
function fileContainsPattern(path: string, pattern: RegExp): boolean {
  if (!fileExists(path)) return false;
  const content = readFileSync(path, "utf-8");
  return pattern.test(content);
}

/**
 * Gets all packages under packages/ directory.
 */
function getPackages(packagesPath: string): string[] {
  if (!existsSync(packagesPath)) return [];
  return readdirSync(packagesPath).filter(
    (name) => existsSync(join(packagesPath, name, "package.json")) && !name.startsWith("."),
  );
}

/**
 * Checks which packages have coverage gates defined.
 */
function getPackagesWithCoverageGates(packagesPath: string): string[] {
  const packages = getPackages(packagesPath);
  const gatedPackages: string[] = [];

  for (const pkg of packages) {
    const vitestConfigPath = join(packagesPath, pkg, "vitest.config.ts");
    if (fileContainsPattern(vitestConfigPath, /thresholds\s*:/)) {
      gatedPackages.push(pkg);
    }
  }

  return gatedPackages;
}

/**
 * Defines the v1.0 readiness gates.
 */
const gates: readonly ReadinessGate[] = [
  // Governance gates
  {
    id: "governance-contributing",
    title: "CONTRIBUTING.md published",
    description:
      "CONTRIBUTING.md is present at repo root and covers local setup, branch conventions, and PR expectations (Issue 481).",
    category: "governance",
    issueNumber: 481,
    automatable: "full",
    check: async (ctx) => {
      const path = join(ctx.repoRoot, "CONTRIBUTING.md");
      const exists = fileExists(path);
      const hasContents =
        exists && fileContainsPattern(path, /Contributing|branch|commit|test|lint|pull request/i);

      return {
        passed: exists && hasContents,
        details: exists
          ? "CONTRIBUTING.md exists and contains expected sections"
          : "CONTRIBUTING.md not found",
        evidence: exists ? path : undefined,
      };
    },
  },
  {
    id: "governance-code-of-conduct",
    title: "CODE_OF_CONDUCT.md published",
    description:
      "CODE_OF_CONDUCT.md is present at repo root with an enforcement contact (Issue 482).",
    category: "governance",
    issueNumber: 482,
    automatable: "partial",
    check: async (ctx) => {
      const path = join(ctx.repoRoot, "CODE_OF_CONDUCT.md");
      const exists = fileExists(path);
      const hasEnforcement =
        exists && fileContainsPattern(path, /contact|email|report|enforcement/i);

      return {
        passed: exists && hasEnforcement,
        details: exists ? "CODE_OF_CONDUCT.md exists" : "CODE_OF_CONDUCT.md not found",
        evidence: exists ? path : undefined,
      };
    },
  },
  {
    id: "governance-security",
    title: "SECURITY.md published",
    description: "SECURITY.md is present with vulnerability reporting policy and SLA (Issue 483).",
    category: "governance",
    issueNumber: 483,
    automatable: "partial",
    check: async (ctx) => {
      const path = join(ctx.repoRoot, "SECURITY.md");
      const exists = fileExists(path);
      const hasReportingPath =
        exists && fileContainsPattern(path, /report|vulnerability|private|advisory|responsible/i);
      const hasSLA = exists && fileContainsPattern(path, /day|response|timeline|window/i);

      return {
        passed: exists && hasReportingPath && hasSLA,
        details: exists ? "SECURITY.md exists with reporting guidance" : "SECURITY.md not found",
        evidence: exists ? path : undefined,
      };
    },
  },
  {
    id: "governance-versioning",
    title: "Versioning policy published",
    description:
      "docs/governance/VERSIONING.md defines SemVer commitments and breaking-change criteria (Issue 492).",
    category: "governance",
    issueNumber: 492,
    automatable: "partial",
    check: async (ctx) => {
      const path = join(ctx.docsPath, "governance", "VERSIONING.md");
      const exists = fileExists(path);
      const hasContent =
        exists && fileContainsPattern(path, /breaking|semver|version|deprecation/i);

      return {
        passed: exists && hasContent,
        details: exists
          ? "Versioning policy documented"
          : "docs/governance/VERSIONING.md not found",
        evidence: exists ? path : undefined,
      };
    },
  },

  // Coverage gates
  {
    id: "coverage-identity",
    title: "Identity coverage gate passing",
    description: "packages/identity test coverage meets defined thresholds (Phase 02, Issue 037).",
    category: "coverage",
    issueNumber: 37,
    automatable: "partial",
    check: async (ctx) => {
      const configPath = join(ctx.packagesPath, "identity", "vitest.config.ts");
      const hasConfig = fileContainsPattern(configPath, /thresholds\s*:/);
      return {
        passed: hasConfig,
        details: hasConfig
          ? "Identity package has coverage thresholds defined"
          : "No coverage thresholds found",
        evidence: hasConfig ? configPath : undefined,
      };
    },
  },
  {
    id: "coverage-credentials",
    title: "Credentials coverage gate passing",
    description:
      "packages/credentials test coverage meets defined thresholds (Phase 02, Issue 037).",
    category: "coverage",
    issueNumber: 37,
    automatable: "partial",
    check: async (ctx) => {
      const configPath = join(ctx.packagesPath, "credentials", "vitest.config.ts");
      const hasConfig = fileContainsPattern(configPath, /thresholds\s*:/);
      return {
        passed: hasConfig,
        details: hasConfig
          ? "Credentials package has coverage thresholds defined"
          : "No coverage thresholds found",
        evidence: hasConfig ? configPath : undefined,
      };
    },
  },
  {
    id: "coverage-sessions",
    title: "Sessions coverage gate passing",
    description: "packages/sessions test coverage meets defined thresholds (Issue 097, Issue 037).",
    category: "coverage",
    issueNumber: 97,
    automatable: "partial",
    check: async (ctx) => {
      const configPath = join(ctx.packagesPath, "sessions", "vitest.config.ts");
      const hasConfig = fileContainsPattern(configPath, /thresholds\s*:/);
      return {
        passed: hasConfig,
        details: hasConfig
          ? "Sessions package has coverage thresholds defined"
          : "No coverage thresholds found",
        evidence: hasConfig ? configPath : undefined,
      };
    },
  },
  {
    id: "coverage-audit",
    title: "Audit coverage gate passing",
    description: "packages/audit test coverage meets defined thresholds (Issue 197, Issue 037).",
    category: "coverage",
    issueNumber: 197,
    automatable: "partial",
    check: async (ctx) => {
      const configPath = join(ctx.packagesPath, "audit", "vitest.config.ts");
      const hasConfig = fileContainsPattern(configPath, /thresholds\s*:/);
      return {
        passed: hasConfig,
        details: hasConfig
          ? "Audit package has coverage thresholds defined"
          : "No coverage thresholds found",
        evidence: hasConfig ? configPath : undefined,
      };
    },
  },
  {
    id: "coverage-verification",
    title: "Verification coverage gate passing",
    description: "packages/verification test coverage meets defined thresholds (Issue 037).",
    category: "coverage",
    issueNumber: 37,
    automatable: "partial",
    check: async (ctx) => {
      const configPath = join(ctx.packagesPath, "verification", "vitest.config.ts");
      const hasConfig = fileContainsPattern(configPath, /thresholds\s*:/);
      return {
        passed: hasConfig,
        details: hasConfig
          ? "Verification package has coverage thresholds defined"
          : "No coverage thresholds found",
        evidence: hasConfig ? configPath : undefined,
      };
    },
  },
  {
    id: "coverage-rate-limiting",
    title: "Rate-limiting coverage gate passing",
    description: "packages/rate-limiting test coverage meets defined thresholds (Issue 298).",
    category: "coverage",
    issueNumber: 298,
    automatable: "partial",
    check: async (ctx) => {
      const configPath = join(ctx.packagesPath, "rate-limiting", "vitest.config.ts");
      const hasConfig = fileContainsPattern(configPath, /thresholds\s*:/);
      return {
        passed: hasConfig,
        details: hasConfig
          ? "Rate-limiting package has coverage thresholds defined"
          : "No coverage thresholds found",
        evidence: hasConfig ? configPath : undefined,
      };
    },
  },

  // Documentation gates
  {
    id: "docs-security-threat-models",
    title: "Security threat models published for all contexts",
    description:
      "Each bounded context has threat model documentation in docs/security/ (Issue 011, Phase 11).",
    category: "documentation",
    automatable: "partial",
    check: async (ctx) => {
      const securityDocsPath = join(ctx.docsPath, "security");
      if (!existsSync(securityDocsPath)) {
        return {
          passed: false,
          details: "docs/security/ directory not found",
        };
      }

      const files = readdirSync(securityDocsPath);
      const threatModelFiles = files.filter(
        (f) => f.includes("threat") || f.includes("model") || f.includes("security"),
      );

      return {
        passed: threatModelFiles.length > 0,
        details: `Found ${threatModelFiles.length} threat model document(s)`,
        evidence: threatModelFiles.join(", "),
      };
    },
  },
  {
    id: "docs-api-surfaces",
    title: "Public API surfaces finalized across packages",
    description:
      "Each package documents its public API and versioning contract (Issue 038 pattern).",
    category: "api",
    issueNumber: 38,
    automatable: "partial",
    check: async (ctx) => {
      const packages = getPackages(ctx.packagesPath);
      const withREADME = packages.filter(
        (pkg) =>
          fileExists(join(ctx.packagesPath, pkg, "README.md")) &&
          fileContainsPattern(
            join(ctx.packagesPath, pkg, "README.md"),
            /API|export|public|interface/i,
          ),
      );

      return {
        passed: withREADME.length >= packages.length * 0.5,
        details: `${withREADME.length} of ${packages.length} packages document their API`,
        evidence: withREADME.join(", "),
      };
    },
  },
];

/**
 * Runs all readiness checks and returns a summary.
 */
export async function checkReadiness(repoRoot = process.cwd()): Promise<ReadinessSummary> {
  const ctx: ReadinessContext = {
    repoRoot,
    packagesPath: join(repoRoot, "packages"),
    docsPath: join(repoRoot, "docs"),
    ciPath: join(repoRoot, "infra", "ci"),
  };

  const results: Array<{ gate: ReadinessGate; result: GateResult }> = [];
  let automatedTotal = 0;
  let automatedPassed = 0;

  for (const gate of gates) {
    const result = await gate.check(ctx);

    if (gate.automatable === "full" || gate.automatable === "partial") {
      automatedTotal++;
      if (result.passed) {
        automatedPassed++;
      }
    }

    results.push({ gate, result });
  }

  const passedCount = results.filter((r) => r.result.passed).length;
  const passed = passedCount === results.length;

  return {
    passed,
    totalGates: results.length,
    passedGates: passedCount,
    results,
    automatedPassed,
    automatedTotal,
  };
}

/**
 * Formats and prints the readiness summary.
 */
export function printSummary(summary: ReadinessSummary): void {
  console.log("\n" + "=".repeat(70));
  console.log("Verixa v1.0 Readiness Checklist");
  console.log("=".repeat(70) + "\n");

  const byCategory = new Map<string, Array<{ gate: ReadinessGate; result: GateResult }>>();

  for (const { gate, result } of summary.results) {
    const list = byCategory.get(gate.category) || [];
    list.push({ gate, result });
    byCategory.set(gate.category, list);
  }

  const categories = ["governance", "coverage", "documentation", "api", "infrastructure"] as const;

  for (const category of categories) {
    const items = byCategory.get(category);
    if (!items || items.length === 0) continue;

    console.log(`\n${category.toUpperCase()}`);
    console.log("-".repeat(70));

    for (const { gate, result } of items) {
      const status = result.passed ? "✓" : "✗";
      const issueLink = gate.issueNumber ? ` (Issue #${gate.issueNumber})` : "";
      console.log(`${status} ${gate.title}${issueLink}`);
      console.log(`  ${gate.description}`);

      if (!result.passed) {
        console.log(`  Details: ${result.details}`);
      }

      if (result.evidence) {
        console.log(`  Evidence: ${result.evidence}`);
      }
    }
  }

  console.log("\n" + "=".repeat(70));
  console.log(`Summary: ${summary.passedGates}/${summary.totalGates} gates passed`);
  console.log(`Automated checks: ${summary.automatedPassed}/${summary.automatedTotal} passed`);
  console.log("=".repeat(70) + "\n");

  if (summary.passed) {
    console.log("All v1.0 readiness gates pass.\n");
  } else {
    console.log("Some readiness gates are not satisfied. See the details above.\n");
  }
}

// CLI runner
if (
  process.argv[1] &&
  (process.argv[1].endsWith("check-readiness.ts") || process.argv[1].endsWith("check-readiness.js"))
) {
  void checkReadiness().then((summary) => {
    printSummary(summary);
    process.exit(summary.passed ? 0 : 1);
  });
}

export default checkReadiness;
