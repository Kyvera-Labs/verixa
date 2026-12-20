export interface OpenApiParameter {
  readonly name: string;
  readonly in: "query" | "path" | "header" | "cookie";
  readonly required?: boolean;
  readonly description?: string;
  readonly schema?: Readonly<Record<string, unknown>>;
}

export interface OpenApiOperation {
  readonly tags?: readonly string[];
  readonly summary?: string;
  readonly description?: string;
  readonly parameters?: readonly OpenApiParameter[];
  readonly requestBody?: {
    readonly content?: {
      readonly "application/json"?: {
        readonly schema?: Readonly<Record<string, unknown>>;
        readonly example?: unknown;
      };
    };
  };
}

export interface OpenApiDocument {
  readonly info: {
    readonly title: string;
    readonly version: string;
    readonly description?: string;
  };
  readonly servers?: readonly { readonly url: string; readonly description?: string }[];
  readonly paths?: Readonly<Record<string, Readonly<Record<string, OpenApiOperation>>>>;
}

export interface PostmanVariable {
  readonly key: string;
  readonly value: string;
  readonly type?: string;
}

export interface PostmanHeader {
  readonly key: string;
  readonly value: string;
}

export interface PostmanUrl {
  readonly raw: string;
  readonly host: readonly string[];
  readonly path: readonly string[];
  readonly query?: readonly { readonly key: string; readonly value: string }[];
  readonly variable?: readonly { readonly key: string; readonly value: string }[];
}

export interface PostmanRequestItem {
  readonly name: string;
  readonly request: {
    readonly method: string;
    readonly header: readonly PostmanHeader[];
    readonly url: PostmanUrl;
    readonly body?: {
      readonly mode: "raw";
      readonly raw: string;
      readonly options: { readonly raw: { readonly language: "json" } };
    };
    readonly description?: string;
  };
}

export interface PostmanFolderItem {
  readonly name: string;
  readonly item: readonly PostmanRequestItem[];
}

export interface PostmanCollection {
  readonly info: {
    readonly name: string;
    readonly description?: string;
    readonly schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json";
  };
  readonly auth: {
    readonly type: "bearer";
    readonly bearer: readonly [
      { readonly key: "token"; readonly value: "{{bearerToken}}"; readonly type: "string" },
    ];
  };
  readonly variable: readonly PostmanVariable[];
  readonly item: readonly PostmanFolderItem[];
}

export interface PostmanEnvironment {
  readonly name: string;
  readonly values: readonly {
    readonly key: string;
    readonly value: string;
    readonly enabled: true;
    readonly type: "default" | "secret";
  }[];
}

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);

function buildUrl(pathTemplate: string, parameters: readonly OpenApiParameter[] = []): PostmanUrl {
  const pathVariables: { key: string; value: string }[] = [];
  const rawSegments = pathTemplate.split("/").filter((segment) => segment.length > 0);
  const pathSegments = rawSegments.map((segment) => {
    if (segment.startsWith("{") && segment.endsWith("}")) {
      const name = segment.slice(1, -1);
      pathVariables.push({ key: name, value: `<${name}>` });
      return `:${name}`;
    }
    return segment;
  });

  const queryParams = parameters
    .filter((param) => param.in === "query")
    .map((param) => ({ key: param.name, value: "" }));

  const normalizedPath = pathSegments.length > 0 ? `/${pathSegments.join("/")}` : "";
  const url: PostmanUrl = {
    raw: `{{baseUrl}}${normalizedPath}`,
    host: ["{{baseUrl}}"],
    path: pathSegments,
    ...(queryParams.length > 0 ? { query: queryParams } : {}),
    ...(pathVariables.length > 0 ? { variable: pathVariables } : {}),
  };

  return url;
}

/**
 * Converts an OpenAPI 3.x document into a Postman Collection v2.1.0 JSON object
 * with pre-configured `{{baseUrl}}` and `{{bearerToken}}` variables.
 */
export function convertOpenApiToPostman(spec: OpenApiDocument): PostmanCollection {
  const folders = new Map<string, PostmanRequestItem[]>();
  const defaultBaseUrl = spec.servers?.[0]?.url ?? "http://localhost:3000";

  for (const [pathTemplate, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const [method, operation] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.has(method.toLowerCase())) {
        continue;
      }

      const tag = operation.tags?.[0] ?? "Default";
      const jsonContent = operation.requestBody?.content?.["application/json"];
      const headers: PostmanHeader[] = jsonContent
        ? [{ key: "Content-Type", value: "application/json" }]
        : [];

      const requestItem: PostmanRequestItem = {
        name: operation.summary ?? `${method.toUpperCase()} ${pathTemplate}`,
        request: {
          method: method.toUpperCase(),
          header: headers,
          url: buildUrl(pathTemplate, operation.parameters),
          ...(jsonContent
            ? {
                body: {
                  mode: "raw" as const,
                  raw: JSON.stringify(jsonContent.example ?? {}, null, 2),
                  options: { raw: { language: "json" as const } },
                },
              }
            : {}),
          ...(operation.description !== undefined ? { description: operation.description } : {}),
        },
      };

      const existing = folders.get(tag) ?? [];
      existing.push(requestItem);
      folders.set(tag, existing);
    }
  }

  return {
    info: {
      name: spec.info.title,
      ...(spec.info.description !== undefined ? { description: spec.info.description } : {}),
      schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    auth: {
      type: "bearer",
      bearer: [{ key: "token", value: "{{bearerToken}}", type: "string" }],
    },
    variable: [
      { key: "baseUrl", value: defaultBaseUrl, type: "string" },
      { key: "bearerToken", value: "", type: "string" },
    ],
    item: [...folders.entries()].map(([name, item]) => ({ name, item })),
  };
}

/**
 * Creates a Postman environment template pre-populated with `baseUrl` and `bearerToken`.
 */
export function createPostmanEnvironment(name: string, baseUrl: string): PostmanEnvironment {
  return {
    name,
    values: [
      { key: "baseUrl", value: baseUrl, enabled: true, type: "default" },
      { key: "bearerToken", value: "", enabled: true, type: "secret" },
    ],
  };
}
