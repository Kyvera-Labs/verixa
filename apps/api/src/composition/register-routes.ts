import { registerAdminAuthorizationRoutes } from "@verixa/authorization";
import { registerComplianceCaseRoutes } from "@verixa/governance";
import type { RouteRegistration } from "@verixa/shared-kernel";
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyPluginCallback,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from "fastify";

import type { Container } from "../composition-root.js";
import { registerAuditRoutes } from "../routes/audit.js";
import { registerAuthRoutes } from "../routes/auth.js";
import { registerErasureRoutes } from "../routes/compliance/erasure.js";
import { registerNotificationPreferenceRoutes } from "../routes/notification-preferences.js";
import { registerPolicyRoutes } from "../routes/policy.js";
import { registerVerificationRoutes } from "../routes/verification.js";

/**
 * Wires each context's transport adapter at its public URL prefix.
 *
 * Route modules translate HTTP to use cases; they do not construct adapters.
 * The concrete container comes from `buildContainer` and is closed over here,
 * once at startup, rather than looked up for every request.
 */
export function registerContextRoutes<TLogger extends FastifyBaseLogger>(
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression,
    RawReplyDefaultExpression,
    TLogger
  >,
  container: Container,
): void {
  // Callbacks rather than `async` functions: these registrations only declare
  // routes and never await, and an `async` wrapper would add a promise nobody
  // consumes for the sole benefit of matching the plugin type.
  const registrations: RouteRegistration<FastifyPluginCallback>[] = [
    {
      prefix: "/auth",
      plugin: (scope) => {
        registerAuthRoutes(scope, container);
      },
    },
    {
      prefix: "/admin",
      plugin: (scope) => {
        registerAdminAuthorizationRoutes(scope, container.authorization);
      },
    },
    ...(container.governance === undefined
      ? []
      : [
          {
            prefix: "/admin",
            plugin: ((scope) => {
              registerComplianceCaseRoutes(scope, container.governance!);
            }) as FastifyPluginCallback,
          },
        ]),
    {
      prefix: "/verification",
      plugin: (scope) => {
        registerVerificationRoutes(scope, container);
      },
    },
    {
      prefix: "/audit",
      plugin: (scope) => {
        registerAuditRoutes(scope, container);
      },
    },
    ...(container.erasure === undefined
      ? []
      : [
          {
            prefix: "/compliance/erasure",
            plugin: ((scope) => {
              registerErasureRoutes(scope, container);
            }) as FastifyPluginCallback,
          },
        ]),
  ];

  if (container.governancePolicies !== undefined) {
    registrations.push({
      prefix: "/admin",
      plugin: (scope) => {
        registerPolicyRoutes(scope, container.governancePolicies!);
      },
    });
  }

  if (container.notifications?.getPreferences !== undefined) {
    registrations.push({
      prefix: "/me",
      plugin: (scope) => {
        registerNotificationPreferenceRoutes(scope, container);
      },
    });
  }

  for (const registration of registrations) {
    app.register(registration.plugin, { prefix: registration.prefix });
  }
}
