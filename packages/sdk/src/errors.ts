/**
 * Typed SDK errors parsed from the API's problem-details envelope
 * (`{ error: { code, message } }`, RFC 9457 fields also accepted).
 * Consumers branch on the class, not on status codes or message text.
 */
export interface ProblemDetails {
  readonly code?: string;
  readonly message?: string;
  readonly title?: string;
  readonly detail?: string;
  readonly type?: string;
}

export class VerixaApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly problem: ProblemDetails | undefined;

  constructor(status: number, problem: ProblemDetails | undefined, fallbackBody = "") {
    const message =
      problem?.message ?? problem?.detail ?? problem?.title ?? fallbackBody.slice(0, 500);
    super(`Verixa API request failed with ${String(status)}${message ? `: ${message}` : ""}`);
    this.name = new.target.name;
    this.status = status;
    this.code = problem?.code ?? `HTTP_${String(status)}`;
    this.problem = problem;
  }
}

export class ValidationError extends VerixaApiError {}
export class AuthError extends VerixaApiError {}
export class ForbiddenError extends VerixaApiError {}
export class NotFoundError extends VerixaApiError {}
export class ConflictError extends VerixaApiError {}
export class RateLimitError extends VerixaApiError {
  /** Seconds from `Retry-After`, when the server sent one. */
  readonly retryAfterSeconds: number | undefined;
  constructor(
    status: number,
    problem: ProblemDetails | undefined,
    fallbackBody = "",
    retryAfterSeconds?: number,
  ) {
    super(status, problem, fallbackBody);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
export class ServerError extends VerixaApiError {}

export function parseRetryAfter(header: string | null, now = new Date()): number | undefined {
  if (header === null || header.trim() === "") return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const date = Date.parse(header);
  if (!Number.isNaN(date)) return Math.max(0, Math.ceil((date - now.getTime()) / 1000));
  return undefined;
}

export function errorFromResponse(
  status: number,
  bodyText: string,
  headers: { get(name: string): string | null },
): VerixaApiError {
  let problem: ProblemDetails | undefined;
  try {
    const parsed = JSON.parse(bodyText) as { error?: ProblemDetails } & ProblemDetails;
    problem = parsed.error ?? parsed;
  } catch {
    problem = undefined;
  }
  switch (status) {
    case 400:
    case 422:
      return new ValidationError(status, problem, bodyText);
    case 401:
      return new AuthError(status, problem, bodyText);
    case 403:
      return new ForbiddenError(status, problem, bodyText);
    case 404:
      return new NotFoundError(status, problem, bodyText);
    case 409:
      return new ConflictError(status, problem, bodyText);
    case 429:
      return new RateLimitError(
        status,
        problem,
        bodyText,
        parseRetryAfter(headers.get("retry-after")),
      );
    default:
      return status >= 500
        ? new ServerError(status, problem, bodyText)
        : new VerixaApiError(status, problem, bodyText);
  }
}
