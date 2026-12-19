import http from "node:http";

import { buildApp } from "@verixa/api/app";
import {
  createShutdownHandler,
  DEFAULT_SHUTDOWN_DRAIN_DELAY_MS,
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
} from "@verixa/api/shutdown";
import { describe, expect, it, vi } from "vitest";

describe("Graceful Shutdown & Signal Handling (Issues 388, 410)", () => {
  it("exports a sensible default bounded shutdown timeout (10s)", () => {
    expect(DEFAULT_SHUTDOWN_TIMEOUT_MS).toBe(10_000);
  });

  it("defaults the handler drain delay to zero for direct callers", () => {
    expect(DEFAULT_SHUTDOWN_DRAIN_DELAY_MS).toBe(0);
  });

  describe("createShutdownHandler lifecycle", () => {
    it("drains the app, disposes the container, and exits with code 0 on clean completion", async () => {
      const closeOrder: string[] = [];
      const mockLog = {
        info: vi.fn(),
        error: vi.fn(),
      };
      const mockApp = {
        log: mockLog,
        close: vi.fn().mockImplementation(() => {
          closeOrder.push("app.close");
          return Promise.resolve();
        }),
      };
      const mockContainer = {
        dispose: vi.fn().mockImplementation(() => {
          closeOrder.push("container.dispose");
          return Promise.resolve();
        }),
      };
      const exitFn = vi.fn();

      const shutdown = createShutdownHandler(mockApp, mockContainer, {
        timeoutMs: 5000,
        exitFn,
      });

      await shutdown("SIGTERM");

      expect(closeOrder).toEqual(["app.close", "container.dispose"]);
      expect(mockApp.close).toHaveBeenCalledTimes(1);
      expect(mockContainer.dispose).toHaveBeenCalledTimes(1);
      expect(exitFn).toHaveBeenCalledWith(0);
      expect(mockLog.error).not.toHaveBeenCalled();
    });

    it("ignores duplicate signals when a shutdown is already in progress", async () => {
      const mockLog = {
        info: vi.fn(),
        error: vi.fn(),
      };
      let resolveClose: () => void = () => {};
      const closePromise = new Promise<void>((resolve) => {
        resolveClose = resolve;
      });

      const mockApp = {
        log: mockLog,
        close: vi.fn().mockReturnValue(closePromise),
      };
      const mockContainer = {
        dispose: vi.fn().mockResolvedValue(undefined),
      };
      const exitFn = vi.fn();

      const shutdown = createShutdownHandler(mockApp, mockContainer, {
        timeoutMs: 5000,
        exitFn,
      });

      // First signal initiates shutdown
      const p1 = shutdown("SIGTERM");
      // Second signal should be ignored
      const p2 = shutdown("SIGINT");

      resolveClose();
      await Promise.all([p1, p2]);

      expect(mockApp.close).toHaveBeenCalledTimes(1);
      expect(mockContainer.dispose).toHaveBeenCalledTimes(1);
      expect(exitFn).toHaveBeenCalledTimes(1);
      expect(exitFn).toHaveBeenCalledWith(0);
      expect(mockLog.info).toHaveBeenCalledWith(
        { signal: "SIGINT" },
        "Shutdown already in progress, ignoring duplicate signal",
      );
    });

    it("opens a drain window after marking readiness before closing the HTTP server", async () => {
      const events: string[] = [];
      const mockLog = {
        info: vi.fn(),
        error: vi.fn(),
      };
      const mockApp = {
        log: mockLog,
        close: vi.fn().mockImplementation(() => {
          events.push("app.close");
          return Promise.resolve();
        }),
      };
      const mockContainer = {
        dispose: vi.fn().mockResolvedValue(undefined),
      };
      const exitFn = vi.fn();

      const shutdown = createShutdownHandler(mockApp, mockContainer, {
        timeoutMs: 5000,
        drainDelayMs: 20,
        onDrainStart: () => events.push("drain:start"),
        exitFn,
      });

      await shutdown("SIGTERM");

      expect(events).toEqual(["drain:start", "app.close"]);
      expect(exitFn).toHaveBeenCalledWith(0);
    });

    it("forces process exit with code 1 if resources fail to drain before timeout", async () => {
      const mockLog = {
        info: vi.fn(),
        error: vi.fn(),
      };
      // Hanging close promise
      const mockApp = {
        log: mockLog,
        close: vi.fn().mockReturnValue(new Promise(() => {})),
      };
      const mockContainer = {
        dispose: vi.fn().mockResolvedValue(undefined),
      };
      const exitFn = vi.fn();

      const shutdown = createShutdownHandler(mockApp, mockContainer, {
        timeoutMs: 50,
        exitFn,
      });

      void shutdown("SIGTERM");

      await new Promise((resolve) => setTimeout(resolve, 80));

      expect(exitFn).toHaveBeenCalledWith(1);
      expect(mockLog.error).toHaveBeenCalled();
    });

    it("forces exit with code 1 when the drain window alone exceeds the timeout", async () => {
      const mockLog = {
        info: vi.fn(),
        error: vi.fn(),
      };
      const mockApp = {
        log: mockLog,
        close: vi.fn().mockResolvedValue(undefined),
      };
      const mockContainer = {
        dispose: vi.fn().mockResolvedValue(undefined),
      };
      const exitFn = vi.fn();

      const shutdown = createShutdownHandler(mockApp, mockContainer, {
        timeoutMs: 20,
        drainDelayMs: 5000,
        exitFn,
      });

      await shutdown("SIGTERM");

      expect(exitFn).toHaveBeenCalledWith(1);
      expect(mockApp.close).not.toHaveBeenCalled();
      expect(mockContainer.dispose).not.toHaveBeenCalled();
      expect(mockLog.error).toHaveBeenCalled();
    });

    it("exits with code 1 if container disposal fails", async () => {
      const mockLog = {
        info: vi.fn(),
        error: vi.fn(),
      };
      const mockApp = {
        log: mockLog,
        close: vi.fn().mockResolvedValue(undefined),
      };
      const mockContainer = {
        dispose: vi.fn().mockRejectedValue(new Error("Database disconnect error")),
      };
      const exitFn = vi.fn();

      const shutdown = createShutdownHandler(mockApp, mockContainer, {
        timeoutMs: 5000,
        exitFn,
      });

      await shutdown("SIGTERM");

      expect(exitFn).toHaveBeenCalledWith(1);
      expect(mockLog.error).toHaveBeenCalled();
    });

    it("marks readiness as draining before closing the app so traffic stops before the socket closes", async () => {
      const mockLog = {
        info: vi.fn(),
        error: vi.fn(),
      };
      const events: string[] = [];
      const mockApp = {
        log: mockLog,
        close: vi.fn().mockImplementation(() => {
          events.push("app.close");
          return Promise.resolve();
        }),
      };
      const mockContainer = {
        dispose: vi.fn().mockImplementation(() => {
          events.push("container.dispose");
          return Promise.resolve();
        }),
      };

      const shutdown = createShutdownHandler(mockApp, mockContainer, {
        timeoutMs: 5000,
        exitFn: vi.fn(),
        onDrainStart: () => events.push("readiness.draining"),
      });

      await shutdown("SIGTERM");

      expect(events).toEqual(["readiness.draining", "app.close", "container.dispose"]);
    });
  });

  describe("In-flight request draining over real HTTP", () => {
    it("returns 503 from readiness during drain while an in-flight request completes", async () => {
      let draining = false;
      const app = buildApp({ isDraining: () => draining });

      let markRequestStarted = (): void => {};
      const requestStarted = new Promise<void>((resolve) => {
        markRequestStarted = resolve;
      });
      let releaseRequest = (): void => {};
      const requestRelease = new Promise<void>((resolve) => {
        releaseRequest = resolve;
      });

      app.get("/test-drain", async () => {
        markRequestStarted();
        await requestRelease;
        return { status: "drained_cleanly" };
      });

      const address = await app.listen({ port: 0, host: "127.0.0.1" });
      const port = Number(new URL(address).port);

      const inFlight = new Promise<{ statusCode: number; body: unknown }>((resolve, reject) => {
        const req = http.get(
          {
            hostname: "127.0.0.1",
            port,
            path: "/test-drain",
            agent: false,
            headers: { Connection: "close" },
          },
          (res) => {
            let raw = "";
            res.on("data", (chunk: Buffer) => {
              raw += chunk.toString();
            });
            res.on("end", () => {
              resolve({ statusCode: res.statusCode ?? 0, body: JSON.parse(raw) as unknown });
            });
          },
        );
        req.on("error", reject);
      });

      await requestStarted;

      const exitFn = vi.fn();
      const shutdown = createShutdownHandler(
        app,
        { dispose: vi.fn().mockResolvedValue(undefined) },
        {
          timeoutMs: 5000,
          drainDelayMs: 500,
          onDrainStart: () => {
            draining = true;
          },
          exitFn,
        },
      );

      const shutdownPromise = shutdown("SIGTERM");

      const probe = (path: string): Promise<{ statusCode: number; body: unknown }> =>
        new Promise((resolve, reject) => {
          const req = http.get(
            {
              hostname: "127.0.0.1",
              port,
              path,
              agent: false,
              headers: { Connection: "close" },
            },
            (res) => {
              let raw = "";
              res.on("data", (chunk: Buffer) => {
                raw += chunk.toString();
              });
              res.on("end", () => {
                resolve({ statusCode: res.statusCode ?? 0, body: JSON.parse(raw) as unknown });
              });
            },
          );
          req.on("error", reject);
        });

      const [ready, health, live] = await Promise.all([
        probe("/health/ready"),
        probe("/health"),
        probe("/health/live"),
      ]);

      expect(ready.statusCode).toBe(503);
      expect(ready.body).toMatchObject({ status: "draining" });
      expect(health.statusCode).toBe(503);
      expect(live.statusCode).toBe(200);

      releaseRequest();
      expect(await inFlight).toEqual({ statusCode: 200, body: { status: "drained_cleanly" } });
      await shutdownPromise;
      expect(exitFn).toHaveBeenCalledWith(0);
    });

    it("completes in-flight requests when app.close() is called", async () => {
      const app = buildApp({});

      // Register an endpoint that takes 100ms
      app.get("/test-drain", async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return { status: "drained_cleanly" };
      });

      const address = await app.listen({ port: 0, host: "127.0.0.1" });
      const port = Number(new URL(address).port);

      // Start the request with Connection: close so idle keep-alive does not hold the socket
      let responseBody = "";
      let statusCode = 0;
      const requestCompleted = new Promise<void>((resolve, reject) => {
        const req = http.get(
          {
            hostname: "127.0.0.1",
            port,
            path: "/test-drain",
            agent: false,
            headers: { Connection: "close" },
          },
          (res) => {
            statusCode = res.statusCode ?? 0;
            res.on("data", (chunk) => {
              responseBody += chunk;
            });
            res.on("end", () => resolve());
          },
        );
        req.on("error", reject);
      });

      // Allow request to reach the server handler
      await new Promise((resolve) => setTimeout(resolve, 20));

      // Initiate close while request is still running
      const closePromise = app.close();

      await Promise.all([requestCompleted, closePromise]);

      expect(statusCode).toBe(200);
      expect(JSON.parse(responseBody)).toEqual({ status: "drained_cleanly" });
    });
  });
});
