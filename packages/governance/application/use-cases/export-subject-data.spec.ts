import { describe, expect, it, vi } from "vitest";

import type { SubjectDataSource } from "../ports/subject-data-source.js";

import { ComplianceExportService } from "./export-subject-data.js";

function source(
  context: string,
  records: readonly Record<string, unknown>[],
  erase?: SubjectDataSource["erase"],
): SubjectDataSource {
  return {
    context,
    collect: () => Promise.resolve(records),
    ...(erase === undefined ? {} : { erase }),
  };
}

describe("ComplianceExportService", () => {
  it("aggregates across contexts, renders CSV, and audits generation", async () => {
    const record = vi.fn(() => Promise.resolve());
    const service = new ComplianceExportService({
      audit: { record },
      sources: [
        source("identity", [{ id: "usr_1", email: "a@example.com" }]),
        source("sessions", [{ id: "ses_1", note: 'said "hi", twice' }]),
        source("audit", [{ id: "evt_1", action: "login" }]),
      ],
    });

    const result = await service.exportSubjectData({
      organizationId: "org_a",
      subjectId: "usr_1",
      actorId: "officer",
      now: new Date("2026-12-18T00:00:00Z"),
    });

    expect(Object.keys(result.sections)).toEqual(["identity", "sessions", "audit"]);
    expect(result.sections["identity"]?.[0]?.["email"]).toBe("a@example.com");
    const csv = service.renderCsv(result);
    expect(csv.split("\n")[0]).toBe("context,action,email,id,note");
    expect(csv).toContain('"said ""hi"", twice"');
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "export_generated",
        actorId: "officer",
        contexts: ["identity", "sessions", "audit"],
      }),
    );
  });

  it("erasure routes through context hooks and retains append-only contexts", async () => {
    const record = vi.fn(() => Promise.resolve());
    const eraseIdentity = vi.fn(() => Promise.resolve({ affected: 1 }));
    const service = new ComplianceExportService({
      audit: { record },
      sources: [
        source("identity", [], eraseIdentity),
        source("sessions", [], () => Promise.resolve({ affected: 3 })),
        source("audit", []),
      ],
    });

    const outcomes = await service.eraseSubjectData({
      organizationId: "org_a",
      subjectId: "usr_1",
      actorId: "officer",
    });

    expect(eraseIdentity).toHaveBeenCalledWith({
      organizationId: "org_a",
      subjectId: "usr_1",
    });
    expect(outcomes).toEqual([
      { context: "identity", status: "erased", affected: 1 },
      { context: "sessions", status: "erased", affected: 3 },
      { context: "audit", status: "retained", affected: 0 },
    ]);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ action: "erasure_completed" }));
  });

  it("renders empty, null, numeric, boolean and nested CSV values", async () => {
    const record = vi.fn(() => Promise.resolve());
    const service = new ComplianceExportService({
      audit: { record },
      sources: [
        source("identity", [
          { id: "usr_1", age: 42, active: true, note: null, meta: { tier: "pro" } },
          { id: "usr_1", extra: "line\nbreak" },
        ]),
        source("empty", []),
      ],
    });
    const result = await service.exportSubjectData({
      organizationId: "org_a",
      subjectId: "usr_1",
      actorId: "officer",
    });
    const csv = service.renderCsv(result);
    expect(csv).toContain("42");
    expect(csv).toContain("true");
    expect(csv).toContain('"{""tier"":""pro""}"');
    expect(csv).toContain('"line\nbreak"');
    expect(result.generatedAt).toBeDefined();
  });

  it("handles no sources for export and erasure", async () => {
    const record = vi.fn(() => Promise.resolve());
    const service = new ComplianceExportService({ audit: { record }, sources: [] });
    const result = await service.exportSubjectData({
      organizationId: "org_a",
      subjectId: "usr_1",
      actorId: "officer",
      now: new Date("2026-12-18T00:00:00Z"),
    });
    expect(result.sections).toEqual({});
    expect(service.renderCsv(result)).toBe("context\n");
    await expect(
      service.eraseSubjectData({
        organizationId: "org_a",
        subjectId: "usr_1",
        actorId: "officer",
        now: new Date("2026-12-18T00:00:00Z"),
      }),
    ).resolves.toEqual([]);
  });
});
