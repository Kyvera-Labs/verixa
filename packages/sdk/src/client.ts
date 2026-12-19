import { errorFromResponse } from "./errors.js";
import type { QueryParams } from "./filters.js";
import { AuditResource } from "./resources/audit.js";
import { IdentityResource, type IdentityResourceOptions } from "./resources/identity.js";
import { RetryPolicy, withRetry, type RetryPolicyOptions } from "./retry-policy.js";
import {
  FetchTransport,
  sendWithInterceptors,
  type Interceptors,
  type Transport,
} from "./transport.js";

/** The minimal surface a resource needs. Kept small so tests can inject a fake. */
export interface RequestClient {
  get<T>(path: string, query?: QueryParams): Promise<T>;
}

export interface VerixaClientOptions {
  readonly baseUrl: string;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Supply a custom fetch implementation (proxies, tests, edge runtimes). */
  readonly fetch?: typeof globalThis.fetch | undefined;
  /** Supply a whole custom transport; takes precedence over `fetch`. */
  readonly transport?: Transport | undefined;
  readonly interceptors?: Interceptors | undefined;
  /** Retry policy for idempotent requests; `false` disables retries. */
  readonly retry?: RetryPolicyOptions | false | undefined;
  readonly identity?: IdentityResourceOptions | undefined;
}

export interface RequestOptions {
  readonly method?: string;
  readonly query?: QueryParams;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly idempotencyKey?: string;
}

/**
 * HTTP core for the resource clients: configurable transport + interceptors,
 * typed errors parsed from the problem-details envelope, and method-aware
 * retries (idempotent requests only, honoring `Retry-After`).
 */
export class VerixaClient implements RequestClient {
  readonly audit: AuditResource;
  readonly identity: IdentityResource;

  readonly #baseUrl: string;
  readonly #headers: Readonly<Record<string, string>>;
  readonly #transport: Transport;
  readonly #interceptors: Interceptors;
  readonly #retry: RetryPolicy | undefined;

  constructor(options: VerixaClientOptions) {
    this.#baseUrl = trimTrailingSlashes(options.baseUrl);
    this.#headers = { Accept: "application/json", ...options.headers };
    this.#transport = options.transport ?? new FetchTransport(options.fetch);
    this.#interceptors = options.interceptors ?? {};
    this.#retry = options.retry === false ? undefined : new RetryPolicy(options.retry);
    this.audit = new AuditResource(this);
    this.identity = new IdentityResource(this, options.identity);
  }

  async get<T>(path: string, query: QueryParams = {}): Promise<T> {
    return this.request<T>(path, { method: "GET", query });
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const method = (options.method ?? "GET").toUpperCase();
    const url = new URL(`${this.#baseUrl}${path.startsWith("/") ? path : `/${path}`}`);
    for (const [name, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(name, value);
    }
    const headers: Record<string, string> = { ...this.#headers, ...options.headers };
    let body: string | undefined;
    if (options.body !== undefined) {
      body = JSON.stringify(options.body);
      headers["Content-Type"] ??= "application/json";
    }
    if (options.idempotencyKey !== undefined) {
      headers["Idempotency-Key"] = options.idempotencyKey;
    }

    const send = async (): Promise<T> => {
      const response = await sendWithInterceptors(this.#transport, this.#interceptors, {
        url: url.toString(),
        method,
        headers,
        ...(body === undefined ? {} : { body }),
      });
      const text = await response.text();
      if (response.status < 200 || response.status >= 300) {
        throw errorFromResponse(response.status, text, response.headers);
      }
      return (text === "" ? undefined : JSON.parse(text)) as T;
    };

    return this.#retry === undefined
      ? send()
      : withRetry(
          this.#retry,
          {
            method,
            ...(options.idempotencyKey === undefined
              ? {}
              : { idempotencyKey: options.idempotencyKey }),
          },
          send,
        );
  }
}

/**
 * Strips trailing slashes with a linear scan. A `/\/+$/` regex is quadratic on
 * long runs of slashes (CodeQL js/polynomial-redos), and baseUrl is caller input.
 */
function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}
