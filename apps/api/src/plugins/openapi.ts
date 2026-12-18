import type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
  RouteOptions,
} from "fastify";

import { getOpenApiComponents } from "../openapi/zod-registry.js";

type JsonObject = Record<string, unknown>;

export interface OpenApiDocument {
  readonly openapi: "3.1.0";
  readonly info: {
    readonly title: string;
    readonly version: string;
    readonly description: string;
  };
  readonly servers: readonly { readonly url: string; readonly description: string }[];
  readonly tags: readonly { readonly name: string; readonly description: string }[];
  readonly paths: Record<string, Record<string, OpenApiOperation>>;
  readonly components: {
    readonly schemas: Record<string, JsonObject>;
    readonly securitySchemes: Record<string, JsonObject>;
  };
}

interface OpenApiParameter {
  readonly name: string;
  readonly in: "path" | "query" | "header";
  readonly required: boolean;
  readonly schema: JsonObject;
}

interface OpenApiOperation {
  readonly operationId: string;
  readonly tags: readonly string[];
  readonly summary: string;
  readonly security: readonly Record<string, readonly string[]>[];
  readonly parameters?: readonly OpenApiParameter[];
  readonly requestBody?: {
    readonly required: boolean;
    readonly content: {
      readonly "application/json": {
        readonly schema: JsonObject;
      };
    };
  };
  readonly responses: Record<string, JsonObject>;
}

interface CapturedRoute {
  readonly method: string;
  readonly url: string;
  readonly schema: Record<string, unknown> | undefined;
}

const capturedRoutesByApp = new WeakMap<object, CapturedRoute[]>();
const instancesByApp = new WeakMap<object, Set<FastifyInstance>>();

const PUBLIC_ROUTES = new Set<string>([
  "GET /health",
  "GET /health/live",
  "GET /health/ready",
  "GET /health/notifications",
  "GET /version",
  "GET /.well-known/security.txt",
  "POST /csp-report",
  "POST /auth/register",
  "POST /auth/login",
  "POST /auth/refresh",
  "POST /auth/verify-email",
  "POST /auth/request-verification-email",
  "POST /auth/forgot-password",
  "POST /auth/reset-password",
]);

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete"]);

function isExcludedRoute(url: string, method: string): boolean {
  if (!HTTP_METHODS.has(method.toLowerCase())) {
    return true;
  }
  return (
    url === "/openapi.json" ||
    url === "/docs/openapi.json" ||
    url === "/docs" ||
    url.startsWith("/docs/") ||
    url === "/graphql" ||
    url === "/graphiql"
  );
}

function toOpenApiPath(fastifyUrl: string): string {
  return fastifyUrl.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

function extractPathParamNames(fastifyUrl: string): string[] {
  const names: string[] = [];
  const regex = /:([A-Za-z0-9_]+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(fastifyUrl)) !== null) {
    if (match[1] !== undefined) {
      names.push(match[1]);
    }
  }
  return names;
}

function rewriteSchemaRefs(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => rewriteSchemaRefs(item));
  }
  if (node !== null && typeof node === "object") {
    const record = node as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record)) {
      if (key === "$ref" && typeof value === "string" && value.endsWith("#")) {
        result[key] = `#/components/schemas/${value.slice(0, -1)}`;
      } else if (key === "$id") {
        continue;
      } else {
        result[key] = rewriteSchemaRefs(value);
      }
    }
    return result;
  }
  return node;
}

function inferTag(url: string): string {
  if (url.startsWith("/auth")) return "Auth";
  if (url.startsWith("/admin")) return "Admin";
  if (url.startsWith("/verification")) return "Verification";
  if (url.startsWith("/audit")) return "Audit";
  return "System";
}

function inferSecurity(method: string, url: string): readonly Record<string, readonly string[]>[] {
  const key = `${method.toUpperCase()} ${url}`;
  if (PUBLIC_ROUTES.has(key) || url.startsWith("/verification")) {
    return [];
  }
  return [{ bearerAuth: [] }];
}

function buildOperationId(method: string, openApiPath: string): string {
  const cleaned = openApiPath
    .replace(/[{}]/g, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part, index) =>
      index === 0 ? part.toLowerCase() : part.charAt(0).toUpperCase() + part.slice(1),
    )
    .join("");
  return `${method.toLowerCase()}${cleaned.charAt(0).toUpperCase()}${cleaned.slice(1)}`;
}

function buildParameters(
  fastifyUrl: string,
  schema: Record<string, unknown> | undefined,
  components: Record<string, JsonObject>,
): OpenApiParameter[] {
  const params: OpenApiParameter[] = [];
  const pathNames = extractPathParamNames(fastifyUrl);
  const paramsSchema = resolveRefSchema(schema?.["params"], components);
  const pathProps = (paramsSchema?.["properties"] as Record<string, JsonObject> | undefined) ?? {};

  for (const name of pathNames) {
    params.push({
      name,
      in: "path",
      required: true,
      schema: (rewriteSchemaRefs(pathProps[name] ?? { type: "string" }) as JsonObject) ?? {
        type: "string",
      },
    });
  }

  const querySchema = resolveRefSchema(schema?.["querystring"], components);
  const queryProps = (querySchema?.["properties"] as Record<string, JsonObject> | undefined) ?? {};
  const queryRequired = new Set<string>(
    Array.isArray(querySchema?.["required"]) ? (querySchema["required"] as string[]) : [],
  );

  for (const [name, propSchema] of Object.entries(queryProps)) {
    params.push({
      name,
      in: "query",
      required: queryRequired.has(name),
      schema: rewriteSchemaRefs(propSchema) as JsonObject,
    });
  }

  return params;
}

function resolveRefSchema(
  raw: unknown,
  components: Record<string, JsonObject>,
): JsonObject | undefined {
  if (raw === null || typeof raw !== "object") {
    return undefined;
  }
  const obj = raw as JsonObject;
  const ref = obj["$ref"];
  if (typeof ref === "string" && ref.endsWith("#")) {
    return components[ref.slice(0, -1)];
  }
  return obj;
}

function buildResponses(schema: Record<string, unknown> | undefined): Record<string, JsonObject> {
  const rawResponses = schema?.["response"] as Record<string, unknown> | undefined;
  if (rawResponses === undefined || Object.keys(rawResponses).length === 0) {
    return {
      "200": {
        description: "Successful response",
      },
    };
  }

  const responses: Record<string, JsonObject> = {};
  for (const [statusCode, responseSchema] of Object.entries(rawResponses)) {
    responses[statusCode] = {
      description: `HTTP ${statusCode} response`,
      content: {
        "application/json": {
          schema: rewriteSchemaRefs(responseSchema) as JsonObject,
        },
      },
    };
  }
  return responses;
}

/**
 * Generates an OpenAPI 3.1.0 document from the Fastify instance's registered routes
 * and Zod-derived component schemas.
 */
export function buildOpenApiDocument(app: FastifyInstance): OpenApiDocument {
  const routes = capturedRoutesByApp.get(app) ?? [];
  const instances = instancesByApp.get(app) ?? new Set([app]);
  const rawComponents: Record<string, JsonObject> = {};
  for (const instance of instances) {
    Object.assign(
      rawComponents,
      instance.getSchemas() as Record<string, JsonObject>,
      getOpenApiComponents(instance).schemas,
    );
  }

  const componentSchemas: Record<string, JsonObject> = {};
  for (const name of Object.keys(rawComponents).sort()) {
    componentSchemas[name] = rewriteSchemaRefs(rawComponents[name]) as JsonObject;
  }

  const paths: Record<string, Record<string, OpenApiOperation>> = {};
  const sortedRoutes = [...routes].sort((a, b) =>
    `${a.url} ${a.method}`.localeCompare(`${b.url} ${b.method}`),
  );

  for (const route of sortedRoutes) {
    const method = route.method.toLowerCase();
    if (isExcludedRoute(route.url, method)) {
      continue;
    }

    const openApiPath = toOpenApiPath(route.url);
    const parameters = buildParameters(route.url, route.schema, rawComponents);
    const bodySchema = route.schema?.["body"];

    const operation: OpenApiOperation = {
      operationId: buildOperationId(method, openApiPath),
      tags: [inferTag(route.url)],
      summary: `${method.toUpperCase()} ${openApiPath}`,
      security: inferSecurity(method, route.url),
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(bodySchema !== undefined
        ? {
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: rewriteSchemaRefs(bodySchema) as JsonObject,
                },
              },
            },
          }
        : {}),
      responses: buildResponses(route.schema),
    };

    paths[openApiPath] ??= {};
    paths[openApiPath][method] = operation;
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "Verixa API",
      version: "0.1.0",
      description:
        "Open-source authentication, authorization, identity, verification, audit logging, and governance API.",
    },
    servers: [{ url: "http://localhost:3000", description: "Local development server" }],
    tags: [
      { name: "Auth", description: "Authentication and session lifecycle endpoints" },
      { name: "Admin", description: "Administrative RBAC, ABAC, and compliance endpoints" },
      { name: "Verification", description: "Identity verification endpoints" },
      { name: "Audit", description: "Tamper-evident audit log endpoints" },
      { name: "System", description: "Health, version, and security metadata endpoints" },
    ],
    paths,
    components: {
      schemas: componentSchemas,
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },
    },
  };
}

/**
 * Registers route capture hooks and serves the generated OpenAPI 3.1 document at `/openapi.json`.
 */
export function registerOpenApi<TLogger extends FastifyBaseLogger>(
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression,
    RawReplyDefaultExpression,
    TLogger
  >,
): void {
  const host = app as unknown as FastifyInstance;
  const routes: CapturedRoute[] = [];
  const instances = new Set<FastifyInstance>([host]);
  capturedRoutesByApp.set(host, routes);
  instancesByApp.set(host, instances);

  app.addHook("onRegister", (instance) => {
    instances.add(instance as unknown as FastifyInstance);
  });

  app.addHook("onRoute", (route: RouteOptions) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      routes.push({
        method,
        url: route.url,
        schema: route.schema as Record<string, unknown> | undefined,
      });
    }
  });

  app.get("/openapi.json", () => buildOpenApiDocument(host));
}
