/**
 * Maximum time (in milliseconds) allowed for in-flight requests to complete and
 * database / queue resources to drain before forcing process termination.
 * Defaults to 10 seconds, aligning with Docker and Kubernetes default SIGTERM grace periods.
 */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

/**
 * Default time to advertise readiness=false before closing the HTTP listener.
 * Kept at zero for direct callers and tests; `server.ts` passes the validated
 * `SHUTDOWN_DRAIN_DELAY_MS` configuration (5s by default) so real deployments
 * give load balancers time to observe the failed readiness probe first.
 */
export const DEFAULT_SHUTDOWN_DRAIN_DELAY_MS = 0;

export interface ShutdownOptions {
  readonly timeoutMs?: number;
  readonly drainDelayMs?: number;
  readonly exitFn?: (code: number) => void;
  readonly onDrainStart?: ((signal: string) => void) | undefined;
}

/**
 * Creates an idempotent graceful shutdown handler for SIGTERM and SIGINT:
 *
 * 1. Start a fallback timer that forces exit if the total drain exceeds the timeout.
 * 2. Mark readiness as draining, then hold that state for the configured drain delay
 *    so load balancers stop routing new requests before the listener closes.
 * 3. `app.close()`: stop accepting connections and wait for in-flight requests.
 * 4. `container.dispose()`: flush batched audit writes and close database pools.
 * 5. Exit with code 0.
 */
export function createShutdownHandler(
  app: {
    readonly log: {
      info: (obj: object, msg?: string) => void;
      error: (obj: object, msg?: string) => void;
    };
    readonly close: () => Promise<void>;
  },
  container: { readonly dispose: () => Promise<void> },
  options: ShutdownOptions = {},
): (signal: string) => Promise<void> {
  let isShuttingDown = false;
  const timeoutMs = options.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const drainDelayMs = options.drainDelayMs ?? DEFAULT_SHUTDOWN_DRAIN_DELAY_MS;
  const exitFn =
    options.exitFn ??
    ((code?: number): void => {
      process.exit(code);
    });

  return async (signal: string): Promise<void> => {
    if (isShuttingDown) {
      app.log.info({ signal }, "Shutdown already in progress, ignoring duplicate signal");
      return;
    }
    isShuttingDown = true;
    app.log.info(
      { signal, timeoutMs, drainDelayMs },
      "Received signal, initiating graceful shutdown",
    );

    let timedOut = false;
    let resolveTimeout: (() => void) | undefined;
    const timeoutReached = new Promise<void>((resolve) => {
      resolveTimeout = resolve;
    });

    const forceTimer = setTimeout(() => {
      timedOut = true;
      resolveTimeout?.();
      app.log.error(
        { signal, timeoutMs },
        "Graceful shutdown timed out before connections drained; forcing exit",
      );
      exitFn(1);
    }, timeoutMs);

    try {
      // 1. Fail readiness immediately so load balancers stop sending new traffic.
      options.onDrainStart?.(signal);

      // 2. Hold a drain window before closing the listener, giving the load balancer
      //    time to observe readiness=false while in-flight requests keep running.
      if (drainDelayMs > 0) {
        let delayTimer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          new Promise<void>((resolve) => {
            delayTimer = setTimeout(resolve, drainDelayMs);
          }),
          timeoutReached,
        ]);
        if (delayTimer !== undefined) {
          clearTimeout(delayTimer);
        }
      }
      if (timedOut) {
        return;
      }

      // 3. Drain HTTP server: stops accepting new connections, allows in-flight requests to finish
      await app.close();
      if (timedOut) {
        return;
      }

      // 4. Drain storage/infrastructure: flushes pending audit writes and closes DB connections
      await container.dispose();
      if (timedOut) {
        return;
      }

      clearTimeout(forceTimer);
      app.log.info({ signal }, "Graceful shutdown complete, exiting cleanly");
      exitFn(0);
    } catch (error) {
      if (timedOut) {
        return;
      }
      clearTimeout(forceTimer);
      app.log.error({ err: error, signal }, "Error occurred during graceful shutdown");
      exitFn(1);
    }
  };
}
