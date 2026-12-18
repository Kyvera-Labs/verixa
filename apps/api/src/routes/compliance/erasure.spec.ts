import { InMemoryAuditLogRepository, RecordAuditEvent } from "@verixa/audit";
import { Result } from "@verixa/shared-kernel";
import Fastify, { type FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Container } from "../../composition-root.js";
import { handleApiError } from "../../http/error-response.js";

import {
  ERASURE_OVERRIDE_PERMISSION,
  registerErasureRoutes,
  type ErasureRequestStatus,
  type ErasureWorkflowUseCases,
} from "./erasure.js";

const pending: ErasureRequestStatus = {
  requestId: "erase-1",
  status: "pending",
  requestedAt: "2026-12-18T16:00:00.000Z",
};

const deferred: ErasureRequestStatus = {
  ...pending,
  status: "deferred",
  reason: "An active legal hold prevents immediate erasure.",
  deferredUntil: "2027-01-01T00:00:00.000Z",
};

const denied: ErasureRequestStatus = {
  requestId: "erase-denied",
  status: "denied",
  reason: "Applicable retention law requires these records to be preserved.",
};

function makeWorkflow(): {
  workflow: ErasureWorkflowUseCases;
  erase: ReturnType<typeof vi.fn>;
  override: ReturnType<typeof vi.fn>;
} {
  const erase = vi.fn((input: { readonly requestId: string; readonly subjectId: string }) =>
    Promise.resolve(
      Result.ok<ErasureRequestStatus>({
        requestId: input.requestId,
        status: "completed",
        erasedAt: "2026-12-18T16:00:01.000Z",
      }),
    ),
  );
  const override = vi.fn(
    (input: {
      readonly requestId: string;
      readonly actorId: string;
      readonly organizationId: string;
      readonly decision: "approve" | "deny";
      readonly reason: string;
    }) =>
      Promise.resolve(
        Result.ok<ErasureRequestStatus>({
          requestId: input.requestId,
          status: "eligible",
        } satisfies ErasureRequestStatus),
      ),
  );
  const workflow: ErasureWorkflowUseCases = {
    request: { execute: () => Promise.resolve(Result.ok(pending)) },
    getStatus: {
      execute: (input) =>
        Promise.resolve(Result.ok(input.requestId === denied.requestId ? denied : deferred)),
    },
    erase: { execute: erase },
    override: { execute: override },
  };
  return { workflow, erase, override };
}

describe("erasure routes", () => {
  let app: FastifyInstance;
  let erase: ReturnType<typeof vi.fn>;
  let override: ReturnType<typeof vi.fn>;
  let authorize: ReturnType<typeof vi.fn>;
  let auditLog: InMemoryAuditLogRepository;
  let authenticationOrder: string[];
  let reauthRequiresMfa: boolean;

  beforeEach(async () => {
    const fakes = makeWorkflow();
    erase = fakes.erase;
    override = fakes.override;
    authorize = vi.fn(() => Promise.resolve(true));
    auditLog = new InMemoryAuditLogRepository();
    authenticationOrder = [];
    reauthRequiresMfa = false;

    const container = {
      erasureWorkflow: fakes.workflow,
      credentials: {
        authenticateWithPassword: {
          execute: vi.fn(() => {
            authenticationOrder.push("reauthenticate");
            if (reauthRequiresMfa) {
              return Promise.resolve(
                Result.ok({
                  status: "mfa_challenge" as const,
                  userId: "subject-1",
                  methods: [],
                }),
              );
            }
            return Promise.resolve(
              Result.ok({
                user: { id: "subject-1" },
                rehashed: false,
              }),
            );
          }),
        },
      },
      authorization: { hasPermission: authorize },
      audit: { recordEvent: new RecordAuditEvent(auditLog) },
    } as unknown as Container;

    app = Fastify({ logger: false });
    app.setErrorHandler(handleApiError);
    app.register((scope) => registerErasureRoutes(scope, container), {
      prefix: "/compliance/erasure",
    });
    await app.ready();
  });

  it("requests erasure, exposes eligibility reasons, and re-authenticates before confirmation", async () => {
    const requested = await app.inject({
      method: "POST",
      url: "/compliance/erasure/requests",
      headers: { "x-user-id": "subject-1" },
      payload: {},
    });
    expect(requested.statusCode).toBe(202);
    expect(requested.json()).toMatchObject({ requestId: "erase-1", status: "pending" });

    const status = await app.inject({
      method: "GET",
      url: "/compliance/erasure/requests/erase-1",
      headers: { "x-user-id": "subject-1" },
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({
      status: "deferred",
      reason: "An active legal hold prevents immediate erasure.",
      deferredUntil: "2027-01-01T00:00:00.000Z",
    });

    const deniedStatus = await app.inject({
      method: "GET",
      url: "/compliance/erasure/requests/erase-denied",
      headers: { "x-user-id": "subject-1" },
    });
    expect(deniedStatus.statusCode).toBe(200);
    expect(deniedStatus.json()).toMatchObject({
      status: "denied",
      reason: "Applicable retention law requires these records to be preserved.",
    });

    const confirmed = await app.inject({
      method: "POST",
      url: "/compliance/erasure/requests/erase-1/confirm",
      payload: { email: "subject@example.com", password: "correct-horse", confirm: true },
    });
    expect(confirmed.statusCode, JSON.stringify(confirmed.json())).toBe(200);
    expect(confirmed.json()).toMatchObject({ status: "completed" });
    expect(authenticationOrder).toEqual(["reauthenticate"]);
    expect(erase).toHaveBeenCalledWith({ requestId: "erase-1", subjectId: "subject-1" });
  });

  it("requires explicit confirmation and successful re-authentication before erasing", async () => {
    const invalidConfirmation = await app.inject({
      method: "POST",
      url: "/compliance/erasure/requests/erase-1/confirm",
      payload: { email: "subject@example.com", password: "correct-horse", confirm: false },
    });
    expect(invalidConfirmation.statusCode).toBe(400);
    expect(erase).not.toHaveBeenCalled();

    reauthRequiresMfa = true;
    const incompleteAuthentication = await app.inject({
      method: "POST",
      url: "/compliance/erasure/requests/erase-1/confirm",
      payload: { email: "subject@example.com", password: "correct-horse", confirm: true },
    });
    expect(incompleteAuthentication.statusCode).toBe(401);
    expect(erase).not.toHaveBeenCalled();
  });

  it("requires the elevated permission and audits a successful admin override", async () => {
    authorize.mockResolvedValueOnce(false);
    const denied = await app.inject({
      method: "POST",
      url: "/compliance/erasure/requests/erase-1/override",
      headers: { "x-user-id": "admin-1", "x-organization-id": "org-1" },
      payload: { decision: "approve", reason: "Governance exemption review completed." },
    });
    expect(denied.statusCode).toBe(403);
    expect(override).not.toHaveBeenCalled();
    expect(await auditLog.findLatest()).toBeUndefined();

    const allowed = await app.inject({
      method: "POST",
      url: "/compliance/erasure/requests/erase-1/override",
      headers: { "x-user-id": "admin-1", "x-organization-id": "org-1" },
      payload: { decision: "approve", reason: "Governance exemption review completed." },
    });
    expect(allowed.statusCode, JSON.stringify(allowed.json())).toBe(200);
    expect(authorize).toHaveBeenCalledWith("admin-1", "org-1", ERASURE_OVERRIDE_PERMISSION);
    expect(override).toHaveBeenCalledWith({
      requestId: "erase-1",
      actorId: "admin-1",
      organizationId: "org-1",
      decision: "approve",
      reason: "Governance exemption review completed.",
    });
    expect(await auditLog.findLatest()).toMatchObject({
      action: "compliance.erasure.override",
      actorId: "admin-1",
      subjectId: "erase-1",
      metadata: {
        decision: "approve",
        reason: "Governance exemption review completed.",
        organizationId: "org-1",
      },
    });
  });
});
