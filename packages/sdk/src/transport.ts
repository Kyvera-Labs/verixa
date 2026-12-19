/**
 * Framework-agnostic transport: native `fetch` by default so the SDK runs in
 * browsers, edge runtimes, and Node without coupling to an HTTP library.
 * Interceptors run in registration order for requests and reverse order for
 * responses (onion model), matching common HTTP-client conventions.
 */
export interface TransportRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface TransportResponse {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export interface Transport {
  send(request: TransportRequest): Promise<TransportResponse>;
}

export type RequestInterceptor = (
  request: TransportRequest,
) => TransportRequest | Promise<TransportRequest>;
export type ResponseInterceptor = (
  response: TransportResponse,
  request: TransportRequest,
) => TransportResponse | Promise<TransportResponse>;

export interface Interceptors {
  readonly request?: readonly RequestInterceptor[];
  readonly response?: readonly ResponseInterceptor[];
}

export class FetchTransport implements Transport {
  readonly #fetch: typeof globalThis.fetch;

  constructor(fetchImpl: typeof globalThis.fetch = globalThis.fetch) {
    this.#fetch = fetchImpl;
  }

  async send(request: TransportRequest): Promise<TransportResponse> {
    const response = await this.#fetch(request.url, {
      method: request.method,
      headers: request.headers,
      ...(request.body === undefined ? {} : { body: request.body }),
    });
    return {
      status: response.status,
      headers: response.headers,
      text: () => response.text(),
    };
  }
}

export async function sendWithInterceptors(
  transport: Transport,
  interceptors: Interceptors,
  request: TransportRequest,
): Promise<TransportResponse> {
  let current = request;
  for (const interceptor of interceptors.request ?? []) {
    current = await interceptor(current);
  }
  let response = await transport.send(current);
  const responseInterceptors = [...(interceptors.response ?? [])].reverse();
  for (const interceptor of responseInterceptors) {
    response = await interceptor(response, current);
  }
  return response;
}
