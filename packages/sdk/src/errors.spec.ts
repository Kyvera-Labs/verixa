import { describe, expect, it } from "vitest";

import {
  AuthError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitError,
  ServerError,
  ValidationError,
  VerixaApiError,
  errorFromResponse,
  parseRetryAfter,
} from "./errors.js";

const headers = (retryAfter?: string) => ({
  get: (name: string) => (name === "retry-after" ? (retryAfter ?? null) : null),
});
const body = JSON.stringify({ error: { code: "SOME_CODE", message: "it broke" } });

describe("errorFromResponse", () => {
  it.each([
    [400, ValidationError],
    [422, ValidationError],
    [401, AuthError],
    [403, ForbiddenError],
    [404, NotFoundError],
    [409, ConflictError],
    [429, RateLimitError],
    [500, ServerError],
    [503, ServerError],
    [418, VerixaApiError],
  ])("maps %i to its error class", (status, klass) => {
    const error = errorFromResponse(status, body, headers());
    expect(error).toBeInstanceOf(klass);
    expect(error.status).toBe(status);
    expect(error.code).toBe("SOME_CODE");
    expect(error.message).toContain("it broke");
  });

  it("parses Retry-After seconds and HTTP dates", () => {
    const limited = errorFromResponse(429, body, headers("7")) as RateLimitError;
    expect(limited.retryAfterSeconds).toBe(7);
    expect(parseRetryAfter("Wed, 01 Jan 2031 00:00:10 GMT", new Date("2031-01-01T00:00:00Z"))).toBe(
      10,
    );
    expect(parseRetryAfter("soon")).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });

  it("survives a non-JSON body", () => {
    const error = errorFromResponse(502, "bad gateway", headers());
    expect(error).toBeInstanceOf(ServerError);
    expect(error.code).toBe("HTTP_502");
  });
});
