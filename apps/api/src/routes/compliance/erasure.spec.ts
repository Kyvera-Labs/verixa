import type { ErasureRequestSnapshot, ErasureWorkflowUseCases } from "@verixa/compliance";
import { Result } from "@verixa/shared-kernel";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Container } from "../../composition-root.js";
import { handleApiError } from "../../http/error-response.js";

import { registerErasureRoutes } from "./erasure.js";

const userId = "user-1";
const pendingRequest: ErasureRequestSnapshot = {
  requestId: "erase-1",
  subjectId: userId,
  status: "pending",
  eligibility: { decision: "eligible" },
};

function makeWorkflow(
  currentRequest: ErasureRequestSnapshot = pendingRequest,
  onErase: () => void = () => undefined,
) {
  const requestExecute = vi.fn<ErasureWorkflowUseCases["request"]["execute"]>(({ subjectId }) =>
    Promise.resolve(Result.ok({ ...pendingRequest, subjectId, requestId: "erase-created" })),
  );
  const getRequestExecute = vi.fn<ErasureWorkflowUseCases["getRequest"]["execute"]>(
    ({ requestId }) =>
      Promise.resolve(
        Result.ok(requestId === currentRequest.requestId ? currentRequest : undefined),
      ),
  );
  const eraseUserDataExecute = vi.fn<ErasureWorkflowUseCases["eraseUserData"]["execute"]>(
    ({ requestId }) => {
      onErase();
      return Promise.resolve(Result.ok({ requestId, status: "completed" as const }));
    },
  );
  const overrideAndEraseExecute = vi.fn<ErasureWorkflowUseCases["overrideAndErase"]["execute"]>(
    ({ requestId }) => Promise.resolve(Result.ok({ requestId, status: "completed" as const })),
  );

  return {
    useCases: {
      request: { execute: requestExecute },
      getRequest: { execute: getRequestExecute },
      eraseUserData: { execute: eraseUserDataExecute },
      overrideAndErase: { execute: overrideAndEraseExecute },
    } satisfies ErasureWorkflowUseCases,
    requestExecute,
    getRequestExecute,
    eraseUserDataExecute,
    overrideAndEraseExecute,
  };
}

function makeAuthenticator(
  authenticatedUserId: string,
  onAuthenticate: () => void = () => undefined,
) {
  return vi.fn(() => {
    onAuthenticate();
    return Promise.resolve(Result.ok({ user: { id: authenticatedUserId }, rehashed: false }));
  });
}

function makePermissionChecker(allowed: boolean) {
  return vi.fn(() => Promise.resolve(allowed));
}

function makeAuditRecorder() {
  return vi.fn(() => Promise.resolve(undefined));
}

function makeApp(
  options: {
    readonly workflow?: ReturnType<typeof makeWorkflow>;
    readonly authenticatedUserId?: string;
    readonly overrideAllowed?: boolean;
    readonly onAuthenticate?: () => void;
  } = {},
): {
  readonly app: FastifyInstance;
  readonly workflow: ReturnType<typeof makeWorkflow>;
  readonly authenticate: ReturnType<typeof makeAuthenticator>;
  readonly hasPermission: ReturnType<typeof makePermissionChecker>;
  readonly recordEvent: ReturnType<typeof makeAuditRecorder>;
} {
  const workflow = options.workflow ?? makeWorkflow();
  const authenticate = makeAuthenticator(
    options.authenticatedUserId ?? userId,
    options.onAuthenticate,
  );
  const hasPermission = makePermissionChecker(options.overrideAllowed ?? false);
  const recordEvent = makeAuditRecorder();
  const container = {
    erasure: workflow.useCases,
    credentials: { authenticateWithPassword: { execute: authenticate } },
    authorization: { hasPermission },
    audit: { recordEvent: { execute: recordEvent } },
  } as unknown as Container;

  const app = Fastify({ logger: false });
  app.setErrorHandler(handleApiError);
  app.register((scope) => registerErasureRoutes(scope, container), {
    prefix: "/v1/compliance/erasure",
  });
  return { app, workflow, authenticate, hasPermission, recordEvent };
}

const requesterHeaders = { "x-user-id": userId };
const overrideHeaders = { "x-user-id": "admin-1" };

describe("erasure request routes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = makeApp().app;
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it("submits a request, exposes eligibility, then re-authenticates immediately before erasure", async () => {
    const calls: string[] = [];
    const workflow = makeWorkflow(pendingRequest, () => calls.push("erase"));
    const built = makeApp({
      workflow,
      onAuthenticate: () => calls.push("reauthenticate"),
    });
    await built.app.ready();

    const submitted = await built.app.inject({
      method: "POST",
      url: "/v1/compliance/erasure",
      headers: requesterHeaders,
    });
    expect(submitted.statusCode).toBe(201);
    expect(
      submitted.json<{ requestId: string; eligibility: { decision: string } }>(),
    ).toMatchObject({
      requestId: "erase-created",
      eligibility: { decision: "eligible" },
    });

    const status = await built.app.inject({
      method: "GET",
      url: "/v1/compliance/erasure/erase-1",
      headers: requesterHeaders,
    });
    expect(status.statusCode).toBe(200);
    expect(status.json<{ requestId: string; eligibility: { decision: string } }>()).toMatchObject({
      requestId: "erase-1",
      eligibility: { decision: "eligible" },
    });

    const confirmed = await built.app.inject({
      method: "POST",
      url: "/v1/compliance/erasure/erase-1/confirm",
      headers: requesterHeaders,
      payload: { email: "owner@example.com", password: "correct horse", confirmed: true },
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json<{ requestId: string; status: string }>()).toEqual({
      requestId: "erase-1",
      status: "completed",
    });
    expect(calls).toEqual(["reauthenticate", "erase"]);
    expect(built.authenticate).toHaveBeenCalledWith({
      email: "owner@example.com",
      password: "correct horse",
    });
    expect(workflow.eraseUserDataExecute).toHaveBeenCalledWith({
      requestId: "erase-1",
      subjectId: userId,
    });
    await built.app.close();
  });

  it.each([
    ["denied", "Erasure is prohibited by an active legal hold."],
    ["deferred", "A mandatory retention period is still active."],
  ] as const)("returns the %s reason and refuses confirmation", async (decision, reason) => {
    const blocked = makeWorkflow({
      ...pendingRequest,
      eligibility: { decision, reason },
    });
    const built = makeApp({ workflow: blocked });
    await built.app.ready();

    const status = await built.app.inject({
      method: "GET",
      url: "/v1/compliance/erasure/erase-1",
      headers: requesterHeaders,
    });
    expect(
      status.json<{ eligibility: { decision: string; reason: string } }>().eligibility,
    ).toMatchObject({ decision, reason });

    const confirmed = await built.app.inject({
      method: "POST",
      url: "/v1/compliance/erasure/erase-1/confirm",
      headers: requesterHeaders,
      payload: { email: "owner@example.com", password: "correct horse", confirmed: true },
    });
    expect(confirmed.statusCode).toBe(409);
    expect(
      confirmed.json<{ error: { details: { decision: string; reason: string } } }>().error.details,
    ).toMatchObject({ decision, reason });
    expect(blocked.eraseUserDataExecute).not.toHaveBeenCalled();
    expect(built.authenticate).not.toHaveBeenCalled();
    await built.app.close();
  });

  it("rejects confirmation if re-authentication belongs to a different account", async () => {
    const built = makeApp({ authenticatedUserId: "other-user" });
    await built.app.ready();

    const response = await built.app.inject({
      method: "POST",
      url: "/v1/compliance/erasure/erase-1/confirm",
      headers: requesterHeaders,
      payload: { email: "other@example.com", password: "correct horse", confirmed: true },
    });
    expect(response.statusCode).toBe(401);
    expect(built.workflow.eraseUserDataExecute).not.toHaveBeenCalled();
    await built.app.close();
  });

  it("requires an explicit true confirmation", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/compliance/erasure/erase-1/confirm",
      headers: requesterHeaders,
      payload: { email: "owner@example.com", password: "correct horse", confirmed: false },
    });
    expect(response.statusCode).toBe(400);
  });

  it("requires global override permission and audits successful overrides without the reason", async () => {
    const denied = makeApp();
    await denied.app.ready();
    const forbidden = await denied.app.inject({
      method: "POST",
      url: "/v1/compliance/erasure/erase-1/override",
      headers: overrideHeaders,
      payload: { reason: "Governance exception approved." },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(denied.workflow.overrideAndEraseExecute).not.toHaveBeenCalled();
    expect(denied.recordEvent).not.toHaveBeenCalled();
    await denied.app.close();

    const allowed = makeApp({ overrideAllowed: true });
    await allowed.app.ready();
    const response = await allowed.app.inject({
      method: "POST",
      url: "/v1/compliance/erasure/erase-1/override",
      headers: overrideHeaders,
      payload: { reason: "Governance exception approved." },
    });
    expect(response.statusCode).toBe(200);
    expect(allowed.hasPermission).toHaveBeenCalledWith(
      "admin-1",
      null,
      "compliance:erasure:override",
    );
    expect(allowed.workflow.overrideAndEraseExecute).toHaveBeenCalledWith({
      requestId: "erase-1",
      actorId: "admin-1",
      reason: "Governance exception approved.",
    });
    expect(allowed.recordEvent).toHaveBeenCalledWith({
      action: "erasure.override",
      actorId: "admin-1",
      metadata: { requestId: "erase-1" },
    });
    await allowed.app.close();
  });

  it("does not reveal a request to another user", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/v1/compliance/erasure/erase-1",
      headers: { "x-user-id": "other-user" },
    });
    expect(response.statusCode).toBe(404);
  });
});
