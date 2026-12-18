import { Result } from "@verixa/shared-kernel";
import type { DomainError, Result as ResultType } from "@verixa/shared-kernel";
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

export const ERASURE_OVERRIDE_PERMISSION = "compliance:erasure:override";

interface ErasureRequestStatusBase {
  readonly requestId: string;
  readonly requestedAt?: Date | string;
  readonly erasedAt?: Date | string | null;
}

export type ErasureRequestStatus =
  | (ErasureRequestStatusBase & {
      readonly status: "deferred";
      readonly reason: string;
      readonly deferredUntil: Date | string;
    })
  | (ErasureRequestStatusBase & {
      readonly status: "denied";
      readonly reason: string;
    })
  | (ErasureRequestStatusBase & {
      readonly status: "pending" | "eligible" | "completed";
      readonly reason?: string | null;
      readonly deferredUntil?: Date | string | null;
    });

export interface ErasureUseCase<TInput, TOutput> {
  execute(input: TInput): Promise<ResultType<TOutput, DomainError>>;
}

export interface ErasureWorkflowUseCases {
  readonly request: ErasureUseCase<{ readonly subjectId: string }, ErasureRequestStatus>;
  readonly getStatus: ErasureUseCase<
    { readonly requestId: string; readonly subjectId: string },
    ErasureRequestStatus
  >;
  readonly erase: ErasureUseCase<
    { readonly requestId: string; readonly subjectId: string },
    ErasureRequestStatus
  >;
  readonly override: ErasureUseCase<
    {
      readonly requestId: string;
      readonly actorId: string;
      readonly organizationId: string;
      readonly decision: "approve" | "deny";
      readonly reason: string;
    },
    ErasureRequestStatus
  >;
}

type RequestIdParams = { readonly requestId: string };
type RequestBody = z.infer<typeof requestBodyZodSchema>;
type ConfirmBody = { readonly email: string; readonly password: string; readonly confirm: true };
type OverrideBody = { readonly decision: "approve" | "deny"; readonly reason: string };

const requestBodyZodSchema = z.object({}).strict();
const requestIdParamsZodSchema = z.object({ requestId: z.string().min(1) }).strict();
const confirmBodyZodSchema = z
  .object({
    email: z.string(),
    password: z.string(),
    confirm: z.literal(true),
  })
  .strict();
const overrideBodyZodSchema = z
  .object({
    decision: z.enum(["approve", "deny"]),
    reason: z.string().min(1).max(1000),
  })
  .strict();

function header(
  request: FastifyRequest,
  name: "x-user-id" | "x-organization-id",
): string | undefined {
  const value =
    name === "x-user-id" ? request.headers["x-user-id"] : request.headers["x-organization-id"];
  return Array.isArray(value) ? value[0] : value;
}

function requireSubjectId(request: FastifyRequest): string | undefined {
  return header(request, "x-user-id");
}

function unavailable(reply: Parameters<typeof sendApiError>[0]): void {
  sendApiError(reply, "NOT_IMPLEMENTED", "Erasure workflow is not enabled.");
}

/**
 * HTTP adapter for the erasure workflow. Eligibility, ownership, and deletion rules stay in the
 * compliance use cases; this layer validates transport shape and maps their results.
 */
export function registerErasureRoutes<TLogger extends FastifyBaseLogger>(
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression,
    RawReplyDefaultExpression,
    TLogger
  >,
  container: Container,
): void {
  const requestBody = registerZodSchema(app, "ErasureRequestBody", requestBodyZodSchema);
  const requestIdParams = registerZodSchema(
    app,
    "ErasureRequestIdParams",
    requestIdParamsZodSchema,
  );
  const confirmBody = registerZodSchema(app, "ConfirmErasureBody", confirmBodyZodSchema);
  const overrideBody = registerZodSchema(app, "OverrideErasureBody", overrideBodyZodSchema);

  app.post<{ Body: RequestBody }>(
    "/requests",
    { schema: { body: requestBody, tags: ["Compliance"] } },
    async (request, reply) => {
      const subjectId = requireSubjectId(request);
      if (subjectId === undefined) {
        sendApiError(reply, "AUTHENTICATION_FAILED", "Authentication is required.");
        return;
      }
      if (container.erasureWorkflow === undefined) {
        unavailable(reply);
        return;
      }

      try {
        const result = await container.erasureWorkflow.request.execute({ subjectId });
        if (Result.isErr(result)) {
          sendDomainError(reply, result.error);
          return;
        }
        return reply.code(202).send(result.value);
      } catch (error) {
        sendError(reply, error);
      }
    },
  );

  app.get<{ Params: RequestIdParams }>(
    "/requests/:requestId",
    { schema: { params: requestIdParams, tags: ["Compliance"] } },
    async (request, reply) => {
      const subjectId = requireSubjectId(request);
      if (subjectId === undefined) {
        sendApiError(reply, "AUTHENTICATION_FAILED", "Authentication is required.");
        return;
      }
      if (container.erasureWorkflow === undefined) {
        unavailable(reply);
        return;
      }

      try {
        const result = await container.erasureWorkflow.getStatus.execute({
          requestId: request.params.requestId,
          subjectId,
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

  app.post<{ Params: RequestIdParams; Body: ConfirmBody }>(
    "/requests/:requestId/confirm",
    { schema: { params: requestIdParams, body: confirmBody, tags: ["Compliance"] } },
    async (request, reply) => {
      if (container.erasureWorkflow === undefined) {
        unavailable(reply);
        return;
      }

      try {
        const authentication = await container.credentials.authenticateWithPassword.execute({
          email: request.body.email,
          password: request.body.password,
        });
        if (Result.isErr(authentication)) {
          sendDomainError(reply, authentication.error);
          return;
        }
        if (authentication.value.status !== undefined) {
          sendApiError(
            reply,
            "AUTHENTICATION_FAILED",
            "Complete password re-authentication before confirming erasure.",
          );
          return;
        }

        const result = await container.erasureWorkflow.erase.execute({
          requestId: request.params.requestId,
          subjectId: authentication.value.user.id,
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

  app.post<{ Params: RequestIdParams; Body: OverrideBody }>(
    "/requests/:requestId/override",
    { schema: { params: requestIdParams, body: overrideBody, tags: ["Compliance"] } },
    async (request, reply) => {
      const actorId = header(request, "x-user-id");
      const organizationId = header(request, "x-organization-id");
      if (actorId === undefined || organizationId === undefined) {
        sendApiError(reply, "FORBIDDEN", "Permission denied.");
        return;
      }
      if (container.erasureWorkflow === undefined) {
        unavailable(reply);
        return;
      }

      try {
        if (
          !(await container.authorization.hasPermission(
            actorId,
            organizationId,
            ERASURE_OVERRIDE_PERMISSION,
          ))
        ) {
          sendApiError(reply, "FORBIDDEN", "Permission denied.");
          return;
        }

        const result = await container.erasureWorkflow.override.execute({
          requestId: request.params.requestId,
          actorId,
          organizationId,
          ...request.body,
        });
        if (Result.isErr(result)) {
          sendDomainError(reply, result.error);
          return;
        }

        await container.audit.recordEvent.execute({
          action: "compliance.erasure.override",
          actorId,
          subjectId: request.params.requestId,
          metadata: {
            decision: request.body.decision,
            reason: request.body.reason,
            organizationId,
          },
        });

        return reply.send(result.value);
      } catch (error) {
        sendError(reply, error);
      }
    },
  );
}
