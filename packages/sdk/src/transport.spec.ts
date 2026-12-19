import { describe, expect, it } from "vitest";

import { VerixaClient } from "./client.js";
import { RateLimitError } from "./errors.js";
import type { Transport, TransportRequest, TransportResponse } from "./transport.js";

function response(status: number, body: unknown, retryAfter?: string): TransportResponse {
  return {
    status,
    headers: { get: (n) => (n === "retry-after" ? (retryAfter ?? null) : null) },
    text: () => Promise.resolve(JSON.stringify(body)),
  };
}

describe("VerixaClient transport", () => {
  it("runs request interceptors in order and response interceptors in reverse", async () => {
    const order: string[] = [];
    const transport: Transport = {
      send: (request: TransportRequest) => {
        order.push(`send:${request.headers["x-trace"] ?? ""}`);
        return Promise.resolve(response(200, { ok: true }));
      },
    };
    const client = new VerixaClient({
      baseUrl: "https://api.example.com",
      transport,
      interceptors: {
        request: [
          (r) => {
            order.push("req1");
            return { ...r, headers: { ...r.headers, "x-trace": "a" } };
          },
          (r) => {
            order.push("req2");
            return { ...r, headers: { ...r.headers, "x-trace": `${r.headers["x-trace"] ?? ""}b` } };
          },
        ],
        response: [
          (res) => {
            order.push("res1");
            return res;
          },
          (res) => {
            order.push("res2");
            return res;
          },
        ],
      },
    });

    await expect(client.get("/v1/ping")).resolves.toEqual({ ok: true });
    expect(order).toEqual(["req1", "req2", "send:ab", "res2", "res1"]);
  });

  it("retries a rate-limited GET and surfaces typed errors otherwise", async () => {
    let calls = 0;
    const transport: Transport = {
      send: () => {
        calls += 1;
        return Promise.resolve(
          calls === 1
            ? response(429, { error: { code: "RATE_LIMITED", message: "slow down" } }, "0")
            : response(200, { ok: true }),
        );
      },
    };
    const client = new VerixaClient({ baseUrl: "https://api.example.com", transport });
    await expect(client.get("/v1/ping")).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);

    const failing = new VerixaClient({
      baseUrl: "https://api.example.com",
      retry: false,
      transport: {
        send: () =>
          Promise.resolve(response(429, { error: { code: "RATE_LIMITED", message: "slow" } }, "3")),
      },
    });
    await expect(failing.get("/v1/ping")).rejects.toBeInstanceOf(RateLimitError);
  });

  it("does not retry a POST without an idempotency key", async () => {
    let calls = 0;
    const client = new VerixaClient({
      baseUrl: "https://api.example.com",
      transport: {
        send: () => {
          calls += 1;
          return Promise.resolve(response(500, { error: { message: "boom" } }));
        },
      },
    });
    await expect(client.request("/v1/users", { method: "POST", body: {} })).rejects.toThrow("500");
    expect(calls).toBe(1);
  });
});
