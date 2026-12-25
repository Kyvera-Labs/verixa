import { randomBytes, timingSafeEqual } from "node:crypto";

import { CSRF_COOKIE_NAME, REFRESH_COOKIE_NAME } from "@verixa/sessions";
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyRequest,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from "fastify";

import { sendApiError } from "../http/error-response.js";

/** Header echoed by browser JavaScript after reading the `verixa_csrf` cookie. */
export const CSRF_HEADER_NAME = "x-csrf-token";

/** HTTP methods considered safe (non-state-changing) under RFC 9110 §9.2.1. */
export const DEFAULT_CSRF_SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

export interface CsrfProtectionOptions {
  /** Cookie whose presence identifies a cookie-authenticated session. */
  readonly sessionCookieName?: string;
  /** Readable double-submit CSRF cookie name. */
  readonly csrfCookieName?: string;
  /** Request header name expected to echo the CSRF cookie value. */
  readonly headerName?: string;
  /** HTTP methods exempt from CSRF verification. */
  readonly safeMethods?: ReadonlySet<string>;
  /** Exact path prefixes or regexes exempt from CSRF verification. */
  readonly exemptPaths?: readonly (string | RegExp)[];
}

/**
 * Generates a 256-bit cryptographically random CSRF token encoded as
 * `base64url` (safe for RFC 6265 cookie values without quoting or escaping).
 */
export function generateCsrfToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Parses an HTTP `Cookie` request header into a name-value record.
 *
 * Splits each pair on the first `=` only so base64-padded values remain intact,
 * and skips malformed pairs without throwing.
 */
export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  // A Map, not an object keyed by the cookie name: the name comes from the client, and a cookie
  // called `__proto__` must not reach the object's prototype.
  const cookies = new Map<string, string>();
  if (cookieHeader === undefined || cookieHeader.trim().length === 0) {
    return {};
  }

  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }

    const name = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();
    if (name.length > 0) {
      cookies.set(name, value);
    }
  }

  return Object.fromEntries(cookies);
}

function isPathExempt(pathname: string, exemptPaths: readonly (string | RegExp)[]): boolean {
  for (const exemption of exemptPaths) {
    if (typeof exemption === "string") {
      if (pathname === exemption || pathname.startsWith(`${exemption}/`)) {
        return true;
      }
    } else if (exemption.test(pathname)) {
      return true;
    }
  }
  return false;
}

function readSingleHeader(request: FastifyRequest, name: string): string | undefined {
  // eslint-disable-next-line security/detect-object-injection -- header name is a constant or a plugin option, not request data
  const raw = request.headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value !== undefined && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * Whether the request uses an explicit credential header (`Authorization` or
 * `X-API-Key`) rather than relying solely on ambient cookies.
 *
 * Browsers never attach `Authorization` or `X-API-Key` automatically to
 * cross-site requests, so bearer-token and API-key clients are not vulnerable
 * to CSRF and are explicitly exempt (see `docs/security/csrf-protection.md`).
 */
function hasExplicitCredentialHeader(request: FastifyRequest): boolean {
  const authorization = readSingleHeader(request, "authorization");
  if (authorization !== undefined) {
    return true;
  }
  return readSingleHeader(request, "x-api-key") !== undefined;
}

function tokensMatch(expected: string, provided: string): boolean {
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Registers double-submit-cookie CSRF protection scoped strictly to
 * cookie-authenticated, state-changing requests.
 *
 * - Safe methods (`GET`, `HEAD`, `OPTIONS`) pass through.
 * - Requests authenticated with `Authorization` (`Bearer` / `ApiKey`) or
 *   `X-API-Key` headers pass through untouched.
 * - Requests without the session cookie pass through (no ambient credential
 *   exists for an attacker to ride on).
 * - Cookie-authenticated state-changing requests must echo the `verixa_csrf`
 *   cookie value in `x-csrf-token`; missing or mismatched tokens fail closed
 *   with HTTP `403` and the standard `FORBIDDEN` error envelope.
 */
export function registerCsrfProtection<TLogger extends FastifyBaseLogger>(
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression,
    RawReplyDefaultExpression,
    TLogger
  >,
  options: CsrfProtectionOptions = {},
): void {
  const sessionCookieName = options.sessionCookieName ?? REFRESH_COOKIE_NAME;
  const csrfCookieName = options.csrfCookieName ?? CSRF_COOKIE_NAME;
  const headerName = (options.headerName ?? CSRF_HEADER_NAME).toLowerCase();
  const safeMethods = options.safeMethods ?? DEFAULT_CSRF_SAFE_METHODS;
  const exemptPaths = options.exemptPaths ?? [];

  app.addHook("onRequest", async (request, reply) => {
    if (safeMethods.has(request.method.toUpperCase())) {
      return;
    }

    const pathname = (request.raw.url ?? request.url).split("?")[0] ?? "/";
    if (isPathExempt(pathname, exemptPaths)) {
      return;
    }

    if (hasExplicitCredentialHeader(request)) {
      return;
    }

    const cookies = parseCookieHeader(readSingleHeader(request, "cookie"));
    // eslint-disable-next-line security/detect-object-injection -- cookie name comes from plugin options, not request data
    if (cookies[sessionCookieName] === undefined) {
      return;
    }

    // eslint-disable-next-line security/detect-object-injection -- cookie name comes from plugin options, not request data
    const cookieToken = cookies[csrfCookieName];
    const headerToken = readSingleHeader(request, headerName);

    if (
      cookieToken === undefined ||
      cookieToken.length === 0 ||
      headerToken === undefined ||
      !tokensMatch(cookieToken, headerToken)
    ) {
      sendApiError(reply, "FORBIDDEN", "Invalid or missing CSRF token.");
      return reply;
    }
  });
}
