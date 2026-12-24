/**
 * JSON Schemas for the `/v1/authorization` REST surface.
 *
 * Every schema declares `$id` and `additionalProperties: false` so Fastify's
 * Ajv validator rejects unknown fields (preventing mass assignment) and
 * `apps/api`'s `enforceRegisteredRouteSchemas` guard can verify that routes
 * reference registered components rather than ad-hoc inline objects.
 *
 * Why JSON Schema here instead of Zod: `@verixa/authorization` intentionally
 * keeps its runtime dependency set to `@verixa/shared-kernel` only (see
 * `packages/authorization/package.json`). JSON Schema validates the HTTP
 * shape; domain value objects and use cases enforce the business rules.
 */

export const authorizationRoleParamsSchema = {
  $id: "AuthzRoleParams",
  type: "object",
  required: ["roleId"],
  additionalProperties: false,
  properties: {
    roleId: { type: "string", minLength: 1 },
  },
} as const;

export const authorizationUserParamsSchema = {
  $id: "AuthzUserParams",
  type: "object",
  required: ["userId"],
  additionalProperties: false,
  properties: {
    userId: { type: "string", minLength: 1 },
  },
} as const;

export const authorizationUserRoleParamsSchema = {
  $id: "AuthzUserRoleParams",
  type: "object",
  required: ["userId", "roleId"],
  additionalProperties: false,
  properties: {
    userId: { type: "string", minLength: 1 },
    roleId: { type: "string", minLength: 1 },
  },
} as const;

export const authorizationAssignmentParamsSchema = {
  $id: "AuthzAssignmentParams",
  type: "object",
  required: ["assignmentId"],
  additionalProperties: false,
  properties: {
    assignmentId: { type: "string", minLength: 1 },
  },
} as const;

export const authorizationRolePermissionBodySchema = {
  $id: "AuthzRolePermissionBody",
  type: "object",
  required: ["permission"],
  additionalProperties: false,
  properties: {
    permission: { type: "string", minLength: 1 },
  },
} as const;

export const authorizationAssignRoleBodySchema = {
  $id: "AuthzAssignRoleBody",
  type: "object",
  required: ["roleId"],
  additionalProperties: false,
  properties: {
    roleId: { type: "string", minLength: 1 },
    orgId: { type: ["string", "null"], minLength: 1 },
    expiresAt: { type: "string", format: "date-time" },
  },
} as const;

export const authorizationRevokeUserRoleQuerySchema = {
  $id: "AuthzRevokeUserRoleQuery",
  type: "object",
  additionalProperties: false,
  properties: {
    orgId: { type: "string", minLength: 1 },
  },
} as const;

export const authorizationEvaluateBodySchema = {
  $id: "AuthzEvaluateBody",
  type: "object",
  required: ["subjectId", "action", "resourceType", "resourceId"],
  additionalProperties: false,
  properties: {
    subjectId: { type: "string", minLength: 1 },
    tenantId: { type: "string", minLength: 1 },
    action: { type: "string", minLength: 1 },
    resourceType: { type: "string", minLength: 1 },
    resourceId: { type: "string", minLength: 1 },
    subjectAttributes: { type: "object", additionalProperties: true },
    resourceAttributes: { type: "object", additionalProperties: true },
    environmentAttributes: { type: "object", additionalProperties: true },
  },
} as const;

export const authorizationSimulatePolicyBodySchema = {
  $id: "AuthzSimulatePolicyBody",
  type: "object",
  required: ["policy", "fixtures"],
  additionalProperties: false,
  properties: {
    policy: {
      oneOf: [
        {
          type: "object",
          required: ["kind", "ref"],
          additionalProperties: false,
          properties: {
            kind: { const: "stored" },
            ref: { type: "string", minLength: 1 },
          },
        },
        {
          type: "object",
          required: ["kind", "label", "dsl"],
          additionalProperties: false,
          properties: {
            kind: { const: "draft" },
            label: { type: "string", minLength: 1 },
            dsl: { type: "string", minLength: 1 },
          },
        },
      ],
    },
    fixtures: {
      type: "array",
      items: {
        type: "object",
        required: ["name", "expectedEffect", "context"],
        additionalProperties: false,
        properties: {
          name: { type: "string" },
          expectedEffect: { type: "string", enum: ["PERMIT", "DENY", "NOT_APPLICABLE"] },
          context: {
            type: "object",
            additionalProperties: true,
          },
        },
      },
    },
  },
} as const;

export const AUTHORIZATION_ROUTE_SCHEMAS = [
  authorizationRoleParamsSchema,
  authorizationUserParamsSchema,
  authorizationUserRoleParamsSchema,
  authorizationAssignmentParamsSchema,
  authorizationRolePermissionBodySchema,
  authorizationAssignRoleBodySchema,
  authorizationRevokeUserRoleQuerySchema,
  authorizationEvaluateBodySchema,
  authorizationSimulatePolicyBodySchema,
] as const;

export const authzRoleParamsRef = { $ref: "AuthzRoleParams#" } as const;
export const authzUserParamsRef = { $ref: "AuthzUserParams#" } as const;
export const authzUserRoleParamsRef = { $ref: "AuthzUserRoleParams#" } as const;
export const authzAssignmentParamsRef = { $ref: "AuthzAssignmentParams#" } as const;
export const authzRolePermissionBodyRef = { $ref: "AuthzRolePermissionBody#" } as const;
export const authzAssignRoleBodyRef = { $ref: "AuthzAssignRoleBody#" } as const;
export const authzRevokeUserRoleQueryRef = { $ref: "AuthzRevokeUserRoleQuery#" } as const;
export const authzEvaluateBodyRef = { $ref: "AuthzEvaluateBody#" } as const;
export const authzSimulatePolicyBodyRef = { $ref: "AuthzSimulatePolicyBody#" } as const;
