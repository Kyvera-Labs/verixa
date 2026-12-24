import { describe, expect, it, vi } from "vitest";

import {
  formatAnnouncementBody,
  parseReleaseNoteSections,
  postAnnouncement,
} from "../../scripts/release/draft-announcement.js";

const calls = vi.hoisted(() => [] as string[][]);

vi.mock("node:child_process", () => ({
  execFile: (
    _file: string,
    args: string[],
    _options: unknown,
    callback: (error: Error | null, result: { stdout: string; stderr: string }) => void,
  ) => {
    calls.push(args);
    const stdout = args.some((arg) => arg.startsWith("query=query"))
      ? JSON.stringify({
          data: {
            repository: {
              id: "R_1",
              discussionCategories: { nodes: [{ id: "C_1", name: "Announcements" }] },
            },
          },
        })
      : JSON.stringify({
          data: { createDiscussion: { discussion: { url: "https://example.test/d/1" } } },
        });
    callback(null, { stdout, stderr: "" });
  },
}));

describe("parseReleaseNoteSections", () => {
  it("extracts breaking changes section", () => {
    const markdown = `
### Breaking Changes
- Removed deprecated API endpoints
- Changed authentication flow
- Modified database schema
    `;
    const sections = parseReleaseNoteSections(markdown);
    expect(sections.breakingChanges).toEqual([
      "Removed deprecated API endpoints",
      "Changed authentication flow",
      "Modified database schema",
    ]);
  });

  it("extracts features section", () => {
    const markdown = `
### Features
- Added GraphQL support
- New rate limiting controls
    `;
    const sections = parseReleaseNoteSections(markdown);
    expect(sections.features).toEqual(["Added GraphQL support", "New rate limiting controls"]);
  });

  it("extracts bug fixes section", () => {
    const markdown = `
### Bug Fixes
- Fixed session revocation race condition
- Corrected role-based access control checks
    `;
    const sections = parseReleaseNoteSections(markdown);
    expect(sections.bugFixes).toEqual([
      "Fixed session revocation race condition",
      "Corrected role-based access control checks",
    ]);
  });

  it("extracts performance section", () => {
    const markdown = `
### Performance
- Optimized database queries for user lookup
- Reduced memory usage in audit log aggregation
    `;
    const sections = parseReleaseNoteSections(markdown);
    expect(sections.performance).toEqual([
      "Optimized database queries for user lookup",
      "Reduced memory usage in audit log aggregation",
    ]);
  });

  it("handles multiple sections in correct order", () => {
    const markdown = `
### Breaking Changes
- Removed v1 API

### Features
- Added GraphQL API

### Bug Fixes
- Fixed auth bug

### Performance
- Faster queries
    `;
    const sections = parseReleaseNoteSections(markdown);
    expect(sections.breakingChanges).toEqual(["Removed v1 API"]);
    expect(sections.features).toEqual(["Added GraphQL API"]);
    expect(sections.bugFixes).toEqual(["Fixed auth bug"]);
    expect(sections.performance).toEqual(["Faster queries"]);
  });

  it("handles alternate header levels (##)", () => {
    const markdown = `
## Breaking Changes
- Change 1

## Features
- Feature 1
    `;
    const sections = parseReleaseNoteSections(markdown);
    expect(sections.breakingChanges).toEqual(["Change 1"]);
    expect(sections.features).toEqual(["Feature 1"]);
  });

  it("handles case-insensitive section names", () => {
    const markdown = `
### BREAKING CHANGES
- Change 1

### breaking changes
- Change 2

### Breaking Changes
- Change 3
    `;
    const sections = parseReleaseNoteSections(markdown);
    // All should be collected under breakingChanges
    expect(sections.breakingChanges).toHaveLength(3);
    expect(sections.breakingChanges).toContain("Change 1");
    expect(sections.breakingChanges).toContain("Change 2");
    expect(sections.breakingChanges).toContain("Change 3");
  });

  it("ignores empty lines and whitespace", () => {
    const markdown = `
### Features

- Feature 1

- Feature 2


    `;
    const sections = parseReleaseNoteSections(markdown);
    expect(sections.features).toEqual(["Feature 1", "Feature 2"]);
  });

  it("handles both dash and asterisk bullets", () => {
    const markdown = `
### Features
- Using dash
* Using asterisk
    `;
    const sections = parseReleaseNoteSections(markdown);
    expect(sections.features).toContain("Using dash");
    expect(sections.features).toContain("Using asterisk");
  });

  it("returns empty arrays when no sections present", () => {
    const markdown = "No changelog here";
    const sections = parseReleaseNoteSections(markdown);
    expect(sections.breakingChanges).toEqual([]);
    expect(sections.features).toEqual([]);
    expect(sections.bugFixes).toEqual([]);
    expect(sections.performance).toEqual([]);
  });

  it("handles real-world semantic-release format", () => {
    const markdown = `
# [2.1.0](https://github.com/example/repo/releases/v2.1.0) (2024-12-19)

### Features

* **api**: add GraphQL support ([#123](https://github.com/example/repo/pull/123)) ([abc1234](https://github.com/example/repo/commit/abc1234))
* **auth**: implement device flow ([#124](https://github.com/example/repo/pull/124)) ([def5678](https://github.com/example/repo/commit/def5678))

### Bug Fixes

* **sessions**: fix revocation race condition ([#125](https://github.com/example/repo/pull/125)) ([ghi9012](https://github.com/example/repo/commit/ghi9012))

### Performance Improvements

* **database**: optimize user queries by 40% ([#126](https://github.com/example/repo/pull/126)) ([jkl3456](https://github.com/example/repo/commit/jkl3456))
    `;
    const sections = parseReleaseNoteSections(markdown);

    expect(sections.features).toHaveLength(2);
    expect(sections.features[0]).toContain("add GraphQL support");
    expect(sections.features[1]).toContain("implement device flow");

    expect(sections.bugFixes).toHaveLength(1);
    expect(sections.bugFixes[0]).toContain("fix revocation race condition");

    expect(sections.performance).toHaveLength(1);
    expect(sections.performance[0]).toContain("optimize user queries");
  });
});

describe("formatAnnouncementBody", () => {
  it("labels a x.0.0 version as a major release", () => {
    const note = {
      version: "v2.0.0",
      date: "2024-12-19",
      releaseUrl: "https://github.com/Kyvera-Labs/verixa/releases/v2.0.0",
      body: `### Breaking Changes\n- Complete API overhaul`,
    };
    const announcement = formatAnnouncementBody(note);

    expect(announcement).toContain("# Verixa 2.0.0: Major release");
    expect(announcement).toContain("is a major release");
    expect(announcement).toContain("## Breaking changes");
  });

  it("labels a x.y.0 version as a feature release", () => {
    const note = {
      version: "v1.3.0",
      date: "2024-12-19",
      releaseUrl: "https://github.com/Kyvera-Labs/verixa/releases/v1.3.0",
      body: `### Features\n- New dashboard\n- GraphQL support`,
    };
    const announcement = formatAnnouncementBody(note);

    expect(announcement).toContain("# Verixa 1.3.0: New features and improvements");
    expect(announcement).toContain("## New features");
    expect(announcement).toContain("New dashboard");
    expect(announcement).toContain("GraphQL support");
  });

  it("labels a x.y.z version as a bug-fix release", () => {
    const note = {
      version: "v1.2.5",
      date: "2024-12-19",
      releaseUrl: "https://github.com/Kyvera-Labs/verixa/releases/v1.2.5",
      body: `### Bug Fixes\n- Fixed auth bug\n- Fixed caching issue`,
    };
    const announcement = formatAnnouncementBody(note);

    expect(announcement).toContain("# Verixa 1.2.5: Bug fixes");
    expect(announcement).toContain("## Bug fixes");
    expect(announcement).toContain("Fixed auth bug");
    expect(announcement).toContain("Fixed caching issue");
  });

  it("includes footer with links and disclaimer", () => {
    const note = {
      version: "v1.1.0",
      date: "2024-12-19",
      releaseUrl: "https://github.com/Kyvera-Labs/verixa/releases/v1.1.0",
      body: "### Features\n- Feature 1",
    };
    const announcement = formatAnnouncementBody(note);

    expect(announcement).toContain("## Learn more");
    expect(announcement).toContain("Full release notes");
    expect(announcement).toContain("CONTRIBUTING.md");
    expect(announcement).toContain("Drafted from the release changelog");
  });

  it("includes version link in announcement header", () => {
    const note = {
      version: "v1.5.0",
      date: "2024-12-19",
      releaseUrl: "https://github.com/Kyvera-Labs/verixa/releases/v1.5.0",
      body: "### Features\n- New feature",
    };
    const announcement = formatAnnouncementBody(note);

    expect(announcement).toContain("1.5.0");
    expect(announcement).toContain(note.releaseUrl);
  });

  it("handles all section types", () => {
    const note = {
      version: "v2.0.0",
      date: "2024-12-19",
      releaseUrl: "https://github.com/Kyvera-Labs/verixa/releases/v2.0.0",
      body: `
### Breaking Changes
- Removed deprecated endpoints

### Features
- Added new API

### Bug Fixes
- Fixed race condition

### Performance
- Optimized queries
      `,
    };
    const announcement = formatAnnouncementBody(note);

    expect(announcement).toContain("## Breaking changes");
    expect(announcement).toContain("Removed deprecated endpoints");
    expect(announcement).toContain("## New features");
    expect(announcement).toContain("Added new API");
    expect(announcement).toContain("## Bug fixes");
    expect(announcement).toContain("Fixed race condition");
    expect(announcement).toContain("## Performance");
    expect(announcement).toContain("Optimized queries");
  });

  it("renders valid markdown with proper structure", () => {
    const note = {
      version: "v1.0.0",
      date: "2024-12-19",
      releaseUrl: "https://github.com/Kyvera-Labs/verixa/releases/v1.0.0",
      body: `### Features\n- Feature 1\n- Feature 2`,
    };
    const announcement = formatAnnouncementBody(note);

    // Check structure
    expect(announcement).toMatch(/^#\s+/); // Starts with header
    expect(announcement).toMatch(/---/); // Contains separators
    expect(announcement).toContain("## "); // Contains subheaders
    expect(announcement).toMatch(/- /); // Contains bullets
  });

  it("strips v prefix from version in display", () => {
    const note = {
      version: "v1.2.3",
      date: "2024-12-19",
      releaseUrl: "https://github.com/Kyvera-Labs/verixa/releases/v1.2.3",
      body: "### Features\n- New feature",
    };
    const announcement = formatAnnouncementBody(note);

    // Should display as "1.2.3", not "v1.2.3" in human text
    const lines = announcement.split("\n");
    const headerLine = lines.find((line) => line.includes("Verixa"));
    expect(headerLine).toContain("Verixa 1.2.3");
  });

  it("includes breaking change warning only when present", () => {
    const noteWithoutBreaking = {
      version: "v1.1.0",
      date: "2024-12-19",
      releaseUrl: "https://github.com/Kyvera-Labs/verixa/releases/v1.1.0",
      body: "### Features\n- New feature",
    };
    const announcement = formatAnnouncementBody(noteWithoutBreaking);

    expect(announcement).not.toContain("review these changes carefully");
  });

  it("includes breaking change warning when present", () => {
    const noteWithBreaking = {
      version: "v2.0.0",
      date: "2024-12-19",
      releaseUrl: "https://github.com/Kyvera-Labs/verixa/releases/v2.0.0",
      body: "### Breaking Changes\n- Major change",
    };
    const announcement = formatAnnouncementBody(noteWithBreaking);

    expect(announcement).toContain("review these changes carefully");
  });
});

describe("announcement safety", () => {
  it("renders no emoji", () => {
    const announcement = formatAnnouncementBody({
      version: "v2.0.0",
      date: "2026-01-01",
      releaseUrl: "https://example.test/r",
      body: "### Breaking Changes\n- a\n### Features\n- b\n### Bug Fixes\n- c\n### Performance\n- d",
    });
    expect(announcement).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("passes release text to GitHub as GraphQL variables, never inside the query", async () => {
    calls.length = 0;
    const title = "Verixa 1.0.0 \"quoted\" $(whoami) 'single'";
    const body = 'line """ with `backticks` and \\ backslash';

    const url = await postAnnouncement("Kyvera-Labs/verixa", title, body);

    expect(url).toBe("https://example.test/d/1");
    const mutation = calls[1] ?? [];
    expect(mutation).toContain(`title=${title}`);
    expect(mutation).toContain(`body=${body}`);
    const query = mutation.find((arg) => arg.startsWith("query=")) ?? "";
    expect(query).toContain("$title: String!");
    expect(query).not.toContain("quoted");
  });
});
