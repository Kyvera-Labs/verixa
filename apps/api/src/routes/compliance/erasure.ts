import { Result } from "@verixa/shared-kernel";
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyRequest,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from "fastify";
import { z } from "zod";

import type { Container } from "../../composition-root.js";
import { sendApiError, sendDomainError, sendError } from "../../http/error-response.js";
import { registerZodSchema } from "../../openapi/zod-registry.js";

const requestParamsZod = z.object({ requestId: z.string() }).strict();
const confirmationBodyZod = z
  .object({
    email: z.string(),
    password: z.string(),
    confirmed: z.literal(true),
  })
  .strict();
const overrideBodyZod = z.object({ reason: z.string() }).strict();

type RequestParams = z.infer<typeof requestParamsZod>;
type ConfirmationBody = z.infer<typeof confirmationBodyZod>;
type OverrideBody = z.infer<typeof overrideBodyZod>;

const OVERRIDE_PERMISSION = "compliance:erasure:override";

function userIdFrom(request: FastifyRequest): string | undefined {
  const value = request.headers["x-user-id"];
  return Array.isArray(value) ? value[0] : value;
}

function publicRequest(request: {
  readonly requestId: string;
  readonly status: "pending" | "completed";
  readonly eligibility: {
    readonly decision: "eligible" | "deferred" | "denied";
    readonly reason?: string;
    readonly deferredUntil?: string;
  };
}) {
  return {
    requestId: request.requestId,
    status: request.status,
    eligibility: {
      decision: request.eligibility.decision,
      ...(request.eligibility.reason === undefined ? {} : { reason: request.eligibility.reason }),
      ...(request.eligibility.deferredUntil === undefined
        ? {}
        : { deferredUntil: request.eligibility.deferredUntil }),
    },
  };
}

function requireUserId(request: FastifyRequest, reply: Parameters<typeof sendApiError>[0]) {
  const userId = userIdFrom(request);
  if (userId === undefined || userId.length === 0) {
    sendApiError(reply, "AUTHENTICATION_FAILED", "Authentication is required.");
    return undefined;
  }
  return userId;
}

async function findOwnedRequest(
  erasure: NonNullable<Container["erasure"]>,
  requestId: string,
  userId: string,
  reply: Parameters<typeof sendApiError>[0],
) {
  const result = await erasure.getRequest.execute({ requestId });
  if (Result.isErr(result)) {
    sendDomainError(reply, result.error);
    return undefined;
  }
  if (result.value === undefined || result.value.subjectId !== userId) {
    sendApiError(reply, "NOT_FOUND", "Erasure request not found.");
    return undefined;
  }
  return result.value;
}

export function registerErasureRoutes<TLogger extends FastifyBaseLogger>(
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression,
    RawReplyDefaultExpression,
    TLogger
  >,
  container: Container,
): void {
  if (container.erasure === undefined) {
    throw new Error("Erasure routes require the erasure workflow use cases.");
  }
  const erasure = container.erasure;

  const requestParams = registerZodSchema(app, "ErasureRequestParams", requestParamsZod);
  const confirmationBody = registerZodSchema(app, "ErasureConfirmationBody", confirmationBodyZod);
  const overrideBody = registerZodSchema(app, "ErasureOverrideBody", overrideBodyZod);

  app.post("/", { schema: { tags: ["Compliance"] } }, async (request, reply) => {
    const userId = requireUserId(request, reply);
    if (userId === undefined) return;

    try {
      const result = await erasure.request.execute({ subjectId: userId });
      if (Result.isErr(result)) {
        sendDomainError(reply, result.error);
        return;
      }
      return reply.status(201).send(publicRequest(result.value));
    } catch (error) {
      sendError(reply, error);
    }
  });

  app.get<{ Params: RequestParams }>(
    "/:requestId",
    { schema: { params: requestParams, tags: ["Compliance"] } },
    async (request, reply) => {
      const userId = requireUserId(request, reply);
      if (userId === undefined) return;

      try {
        const erasureRequest = await findOwnedRequest(
          erasure,
          request.params.requestId,
          userId,
          reply,
        );
        if (erasureRequest === undefined) return;
        return reply.send(publicRequest(erasureRequest));
      } catch (error) {
        sendError(reply, error);
      }
    },
  );

  app.post<{ Params: RequestParams; Body: ConfirmationBody }>(
    "/:requestId/confirm",
    {
      schema: {
        params: requestParams,
        body: confirmationBody,
        tags: ["Compliance"],
      },
    },
    async (request, reply) => {
      const userId = requireUserId(request, reply);
      if (userId === undefined) return;

      try {
        const erasureRequest = await findOwnedRequest(
          erasure,
          request.params.requestId,
          userId,
          reply,
        );
        if (erasureRequest === undefined) return;
        if (erasureRequest.status !== "pending") {
          sendApiError(reply, "CONFLICT", "Erasure request is no longer pending.");
          return;
        }
        if (erasureRequest.eligibility.decision !== "eligible") {
          sendApiError(reply, "CONFLICT", "Erasure request is not currently eligible.", {
            decision: erasureRequest.eligibility.decision,
            ...(erasureRequest.eligibility.reason === undefined
              ? {}
              : { reason: erasureRequest.eligibility.reason }),
            ...(erasureRequest.eligibility.deferredUntil === undefined
              ? {}
              : { deferredUntil: erasureRequest.eligibility.deferredUntil }),
          });
          return;
        }

        const authentication = await container.credentials.authenticateWithPassword.execute({
          email: request.body.email,
          password: request.body.password,
        });
        if (Result.isErr(authentication)) {
          sendDomainError(reply, authentication.error);
          return;
        }
        if (
          !("user" in authentication.value) ||
          authentication.value.user.id !== userId ||
          authentication.value.status !== undefined
        ) {
          sendApiError(reply, "AUTHENTICATION_FAILED", "Re-authentication failed.");
          return;
        }

        const result = await erasure.eraseUserData.execute({
          requestId: erasureRequest.requestId,
          subjectId: userId,
        });
        if (Result.isErr(result)) {
          sendDomainError(reply, result.error);
          return;
        }
        return reply.send(result.value);
      } catch (error) {
        sendError(reply, error);
      }
    },
  );

  app.post<{ Params: RequestParams; Body: OverrideBody }>(
    "/:requestId/override",
    {
      schema: {
        params: requestParams,
        body: overrideBody,
        tags: ["Compliance"],
      },
    },
    async (request, reply) => {
      const actorId = requireUserId(request, reply);
      if (actorId === undefined) return;

      try {
        if (!(await container.authorization.hasPermission(actorId, null, OVERRIDE_PERMISSION))) {
          sendApiError(reply, "FORBIDDEN", "Permission denied.");
          return;
        }

        const result = await erasure.overrideAndErase.execute({
          requestId: request.params.requestId,
          actorId,
          reason: request.body.reason,
        });
        if (Result.isErr(result)) {
          sendDomainError(reply, result.error);
          return;
        }

        await container.audit.recordEvent.execute({
          action: "erasure.override",
          actorId,
          metadata: { requestId: result.value.requestId },
        });
        return reply.send(result.value);
      } catch (error) {
        sendError(reply, error);
      }
    },
  );
}
