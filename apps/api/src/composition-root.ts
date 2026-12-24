import { randomUUID } from "node:crypto";

import {
  AnchorAuditLog,
  BatchedAuditWriter,
  ExportAuditEvents,
  PrismaAnchorRecordRepository,
  PrismaAuditLogRepository,
  QueryAuditEvents,
  RecordAuditEvent,
  VerifyAuditChain,
  type AuditDelegate,
  type AuditEventReader,
  type AuditTransaction,
} from "@verixa/audit";
import {
  CachedAuthorizationRepository,
  PrismaAuthorizationRepository,
  type AuthorizationRepository,
  type AuthorizationRouteDependencies,
} from "@verixa/authorization";
import {
  classificationRegistry,
  ConsentAuditSubscriber,
  ConsentGuard,
  InMemoryConsentRecordRepository,
  QueryConsentHistory,
  RecordConsent,
  WithdrawConsent,
  type ClassificationLookup,
  type ConsentDependentFeatureCheck,
  type ConsentRecordRepository,
  type ErasureWorkflowUseCases,
  GetComplianceDashboard,
} from "@verixa/compliance";
import { ConfigError, DEFAULT_LOG_LEVELS, loadConfig, type Config } from "@verixa/config";
import {
  Argon2PasswordHasher,
  AuthenticateWithPassword,
  DEFAULT_LOCKOUT_POLICY,
  ConfirmEmailVerification,
  ConfirmPasswordReset,
  PrismaCredentialsUnitOfWork,
  RegisterUserWithPassword,
  RequestEmailVerification,
  RequestPasswordReset,
  type CredentialNotifier,
} from "@verixa/credentials";
import {
  createPrismaClient,
  getPostgresPoolStats,
  type PostgresPoolStats,
  type PrismaClient,
} from "@verixa/database";
import {
  GetComplianceCase,
  InMemoryComplianceCaseRepository,
  ListComplianceCases,
  OpenComplianceCase,
  RecordComplianceApproval,
  TransitionComplianceCase,
  type ComplianceCaseRepository,
  type PermissionCheck,
} from "@verixa/governance";
import {
  CreateOrganization,
  GetOrganization,
  GetOrganizationUsers,
  GetUser,
  GetUserOrganizations,
  GetUsersByOrganizationIds,
  InviteUserToOrganization,
  ListOrganizations,
  PrismaInvitationRepository,
  PrismaOrganizationMembershipRepository,
  PrismaOrganizationRepository,
  PrismaUnitOfWork,
  PrismaUserRepository,
  ReactivateUser,
  RegisterUser,
  SuspendUser,
  UpdateUserProfile,
} from "@verixa/identity";
import {
  InMemoryDomainEventPublisher,
  InMemoryWebAuthnChallengeRepository,
  InMemoryWebAuthnCredentialRepository,
  PrismaMfaMethodRepository,
  RegisterWebAuthnCredential,
  VerifyWebAuthnAssertion,
  WebAuthnAssertionVerifier,
  WebAuthnAttestationVerifier,
} from "@verixa/mfa";
import {
  GetNotificationPreferences,
  NoopNotificationSender,
  NotificationCredentialNotifier,
  PrismaNotificationPreferenceRepository,
  UpdateNotificationPreferences,
  type NotificationComposition,
  type NotificationSender,
  type NotificationWorker,
} from "@verixa/notifications";
import { createContextualLogger } from "@verixa/observability";
import {
  InMemoryRevocationList,
  InMemorySessionAuditLogger,
  IssueSession,
  JwtTokenSigner,
  ListActiveSessions,
  Logout,
  LogoutEverywhere,
  PrismaSessionRepository,
  RedisRevocationList,
  RefreshAccessToken,
  SessionExpiryPolicy,
  SessionsPackageRevoker,
  SigningKeyProvider,
  type RevocationList,
  type TokenSigner,
} from "@verixa/sessions";
import {
  BruteForcePolicy,
  InMemoryCachePort,
  InMemoryBruteForceAttemptStore,
  InMemoryEventPublisher,
  NoopRateLimiter,
  type CachePort,
  type DomainEventPublisher,
  type RateLimiter,
} from "@verixa/shared-kernel";
import {
  LocalTransactionSigner,
  StellarHashAnchor,
  type StellarNetwork,
  type TransactionSigner,
} from "@verixa/stellar-anchor";
import { Redis } from "ioredis";

import { ConsentGatedNotificationSender } from "./composition/consent-gated-notification-sender.js";
import { createLogLevelComponents, type LogLevelComponents } from "./composition/log-level.js";
import {
  createObservabilityComponents,
  type ObservabilityContainer,
} from "./composition/observability.js";
import { createCredentialRateLimiter } from "./composition/rate-limiting.js";
import { RedisBruteForceAttemptStore } from "./composition/redis-brute-force-attempt-store.js";
import { RedisComplianceCaseRepository } from "./composition/redis-compliance-case-repository.js";
import { RedisWebAuthnChallengeRepository } from "./composition/redis-webauthn-challenge-repository.js";
import { RedisWebAuthnCredentialRepository } from "./composition/redis-webauthn-credential-repository.js";
import { registerAuditSubscribers } from "./composition/register-audit-subscribers.js";
import { registerNotificationSubscribers } from "./composition/register-notification-subscribers.js";
import { StructuredSessionAuditLogger } from "./composition/structured-session-audit-logger.js";
import type { PolicyRouteDependencies } from "./routes/policy.js";

/**
 * The composition root: the only place that knows which concrete implementations exist. Nothing
 * outside this file may import a `Prisma*` class, which keeps the application layer testable
 * without a database. Wiring is explicit rather than a DI container, so a missing dependency is a
 * compile error.
 */

/**
 * Creates the Prisma client with pool settings from validated config (`DATABASE_POOL_SIZE`,
 * `DATABASE_POOL_TIMEOUT_SECONDS`) and non-production slow-query logging (`SLOW_QUERY_THRESHOLD_MS`).
 * Explicit `connection_limit` and `pool_timeout` parameters in `DATABASE_URL` still win (see
 * `pgPoolConfig` in @verixa/database).
 */
function createConfiguredPrismaClient(config: Config): PrismaClient {
  const slowQueryEnabled = config.NODE_ENV !== "production";
  const dbLogger = createContextualLogger({
    name: "verixa-db",
    level: config.NODE_ENV === "test" ? "silent" : config.LOG_LEVEL,
  });

  return createPrismaClient(
    config.DATABASE_URL,
    {
      poolSize: config.DATABASE_POOL_SIZE,
      poolTimeoutSeconds: config.DATABASE_POOL_TIMEOUT_SECONDS,
    },
    {
      enabled: slowQueryEnabled,
      thresholdMs: config.SLOW_QUERY_THRESHOLD_MS,
      onSlowQuery: ({ sql, params, durationMs, target }) => {
        dbLogger.warn({ sql, params, durationMs, target }, "Slow database query detected");
      },
    },
  );
}

/**
 * Creates the shared Redis client used for cross-instance coordination.
 *
 * `lazyConnect` keeps `buildContainer()` a pure graph-assembly step: no socket opens until the
 * first command, so a process with no Redis traffic can still boot and dispose cleanly.
 */
function createConfiguredRedisClient(): Redis {
  const client = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379", {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });

  // ioredis emits connection errors as events; without a listener Node terminates the process.
  client.on("error", (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`redis connection error: ${message}\n`);
  });

  return client;
}

/**
 * Creates a lazy Redis client for the readiness probe.
 *
 * `lazyConnect` keeps construction side-effect free in tests and on processes
 * that have not yet served traffic. The error listener is mandatory: ioredis
 * emits `error` while reconnecting and Node treats an unhandled error event as
 * a crash. The probe itself reports the outage through `/health/ready`.
 */
function createReadinessRedisClient(url: string): {
  ping: () => Promise<string>;
  disconnect: () => void;
} {
  const client = new Redis(url, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 1000,
    retryStrategy: () => null,
  });
  client.on("error", () => {});

  let connecting: Promise<void> | undefined;

  return {
    ping: async () => {
      if (client.status !== "ready") {
        if (connecting === undefined) {
          connecting = client.connect().finally(() => {
            connecting = undefined;
          });
        }
        await connecting;
      }
      return client.ping();
    },
    disconnect: () => {
      client.disconnect();
    },
  };
}

interface ReadinessRuntimeConfig {
  readonly redisUrl: string;
  readonly poolUtilizationThresholdPercent: number;
}

/**
 * Uses validated config when the container builds its own dependencies and
 * falls back to the same defaults when tests inject a Prisma client without
 * supplying the full application environment.
 */
function readinessRuntimeConfig(config?: Config): ReadinessRuntimeConfig {
  if (config !== undefined) {
    return {
      redisUrl: config.REDIS_URL,
      poolUtilizationThresholdPercent: config.HEALTH_DB_POOL_UTILIZATION_THRESHOLD,
    };
  }

  const rawThreshold = process.env["HEALTH_DB_POOL_UTILIZATION_THRESHOLD"];
  const parsedThreshold =
    rawThreshold === undefined || rawThreshold === "" ? 80 : Number(rawThreshold);
  const poolUtilizationThresholdPercent =
    Number.isInteger(parsedThreshold) && parsedThreshold >= 1 && parsedThreshold <= 100
      ? parsedThreshold
      : 80;

  return {
    redisUrl: process.env["REDIS_URL"] ?? "redis://localhost:6379",
    poolUtilizationThresholdPercent,
  };
}

/** Development-only signing secret for containers built without a configured environment. */
const DEVELOPMENT_SESSION_SECRET = "verixa-development-secret-key-at-least-32-chars-long";

/**
 * The session signing secret from the environment. The development fallback exists so tests and
 * local runs work without setup; in production a missing secret must stop the process rather than
 * sign tokens with a key that is in source control.
 */
export function sessionSecretFromEnvironment(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const secret = env["SESSION_ACCESS_TOKEN_SECRET"];
  if (secret !== undefined && secret !== "") return secret;
  if (env["NODE_ENV"] === "production") {
    throw new ConfigError("SESSION_ACCESS_TOKEN_SECRET is required in production.");
  }
  return DEVELOPMENT_SESSION_SECRET;
}

/**
 * Builds Prisma together with the config values the readiness probe needs.
 * When a client is injected the full application environment is not required,
 * so only the readiness fallbacks are resolved.
 */
function buildPrismaWithReadiness(prismaClient?: PrismaClient): {
  readonly prisma: PrismaClient;
  readonly readinessConfig: ReadinessRuntimeConfig;
  readonly config?: Config;
} {
  if (prismaClient !== undefined) {
    return { prisma: prismaClient, readinessConfig: readinessRuntimeConfig() };
  }

  const config = loadConfig();
  return {
    prisma: createConfiguredPrismaClient(config),
    readinessConfig: readinessRuntimeConfig(config),
    config,
  };
}

/**
 * Transaction runner for the audit log's compare-and-set append. A runner rather than an open
 * transaction, so the repository decides where the boundary goes, and the audit package never
 * references Prisma.
 */
function auditTransaction(prisma: PrismaClient): AuditTransaction {
  return <T>(work: (entries: AuditDelegate) => Promise<T>): Promise<T> =>
    prisma.$transaction(async (tx) => work(tx.auditLogEntry));
}

/**
 * Reads a positive integer setting, falling back when absent or malformed.
 *
 * Not validated by `@verixa/config` because these are tuning knobs for one
 * adapter rather than part of the app's configuration contract, and a typo in
 * `AUDIT_FLUSH_INTERVAL_MS` should degrade to the documented default rather
 * than prevent the API from starting.
 */
function positiveIntFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }

  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Reads a non-negative integer setting, falling back when absent or malformed. */
function nonNegativeIntFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }

  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

/**
 * Resolves the anchoring signer from `STELLAR_SIGNING_BACKEND`.
 *
 * - `local`: the key is in this process's environment. Refused on the public network unless
 *   `STELLAR_ALLOW_LOCAL_SIGNING=1`.
 * - `kms`: the key never enters this process; the deployment supplies the signer through
 *   `ContainerOverrides.signer`. Missing it is a startup error rather than silently disabling
 *   anchoring.
 *
 * When unset: `local` if `STELLAR_ANCHOR_SECRET_KEY` is present, otherwise no signer.
 */
function resolveSigner(
  overrides: ContainerOverrides,
  network: StellarNetwork,
): TransactionSigner | undefined {
  const backend = process.env["STELLAR_SIGNING_BACKEND"];

  if (backend === "kms") {
    if (overrides.signer === undefined) {
      throw new Error(
        'STELLAR_SIGNING_BACKEND is "kms" but no signer was supplied. Build a KmsTransactionSigner with your key service client at composition time and pass it as buildContainer(undefined, { signer }). See docs/security/stellar-key-management.md.',
      );
    }
    return overrides.signer;
  }

  if (overrides.signer !== undefined) {
    return overrides.signer;
  }

  const secretKey = process.env["STELLAR_ANCHOR_SECRET_KEY"];
  if (secretKey === undefined || secretKey === "") {
    return undefined;
  }

  if (network === "public" && process.env["STELLAR_ALLOW_LOCAL_SIGNING"] !== "1") {
    throw new Error(
      "Refusing to anchor on the public network with a key read from the environment. Use STELLAR_SIGNING_BACKEND=kms, or set STELLAR_ALLOW_LOCAL_SIGNING=1 only if you accept the risk described in docs/security/stellar-key-management.md.",
    );
  }

  return new LocalTransactionSigner(secretKey);
}

/** Every use case the application exposes, fully wired. */
export interface IdentityUseCases {
  readonly registerUser: RegisterUser;
  readonly updateUserProfile: UpdateUserProfile;
  readonly suspendUser: SuspendUser;
  readonly reactivateUser: ReactivateUser;
  readonly createOrganization: CreateOrganization;
  readonly inviteUserToOrganization: InviteUserToOrganization;
  readonly getUser: GetUser;
  readonly getOrganization: GetOrganization;
  readonly getOrganizationUsers: GetOrganizationUsers;
  readonly getUserOrganizations: GetUserOrganizations;
  readonly getUsersByOrganizationIds: GetUsersByOrganizationIds;
  readonly listOrganizations: ListOrganizations;
}

/** Use cases spanning identity and credentials. */
export interface CredentialUseCases {
  readonly registerUserWithPassword: RegisterUserWithPassword;
  readonly authenticateWithPassword: AuthenticateWithPassword;
  readonly requestEmailVerification: RequestEmailVerification;
  readonly confirmEmailVerification: ConfirmEmailVerification;
  readonly requestPasswordReset: RequestPasswordReset;
  readonly confirmPasswordReset: ConfirmPasswordReset;
}

/** Audit recording, query, integrity verification and its external anchoring. */
export interface AuditUseCases {
  readonly recordEvent: RecordAuditEvent;
  /**
   * Re-derives the hash chain and reports the first divergence.
   *
   * Wired here rather than left to the CLI alone, because the check is only a
   * control if something can run it on a schedule; a tool a human has to
   * remember to invoke is a tool that gets invoked after the incident.
   */
  readonly verifyChain: VerifyAuditChain;
  /**
   * Present only when an anchoring ledger is configured.
   *
   * Absent rather than a no-op, so a deployment that has not set up anchoring
   * cannot believe it has. A silent stub here would be the worst outcome
   * available: an operator who thinks their audit log is externally verifiable
   * when nothing has ever been committed anywhere.
   */
  readonly anchor: AnchorAuditLog | undefined;
  readonly queryEvents?: QueryAuditEvents | undefined;
  readonly exportEvents?: ExportAuditEvents | undefined;
}

/** Multi-factor authentication use cases. */
export interface MfaUseCases {
  readonly registerWebAuthnCredential: RegisterWebAuthnCredential;
  readonly verifyWebAuthnAssertion: VerifyWebAuthnAssertion;
}

/** Session authentication use cases. */
export interface SessionUseCases {
  readonly issueSession: IssueSession;
  readonly refreshAccessToken: RefreshAccessToken;
  readonly logout: Logout;
  readonly listActiveSessions: ListActiveSessions;
  readonly logoutEverywhere: LogoutEverywhere;
  /** Verifies bearer access tokens so session routes identify the caller from a signed token. */
  readonly accessTokens: TokenSigner;
}

export interface GovernanceUseCases {
  readonly openCase: OpenComplianceCase;
  readonly getCase: GetComplianceCase;
  readonly listCases: ListComplianceCases;
  readonly transitionCase: TransitionComplianceCase;
  readonly recordApproval: RecordComplianceApproval;
  readonly permissions: PermissionCheck;
}

/** Compliance metadata loaded during composition so an incomplete registry prevents startup. */
export interface ComplianceComponents {
  readonly classificationRegistry: ClassificationLookup;
  readonly consent: ConsentComponents;
}

/** Consent use cases and the guard that enforces them. */
export interface ConsentComponents {
  readonly recordConsent: RecordConsent;
  readonly withdrawConsent: WithdrawConsent;
  readonly queryConsentHistory: QueryConsentHistory;
  readonly guard: ConsentGuard;
}

export interface Container {
  readonly prisma: PrismaClient;
  /** Shared Redis client when the deployment uses one; absent in test containers. */
  readonly redis?: Redis | undefined;
  readonly eventPublisher: DomainEventPublisher;
  readonly identity: IdentityUseCases;
  readonly credentials: CredentialUseCases;
  readonly audit: AuditUseCases;
  readonly authorization: AuthorizationRepository;
  /** Authorization use-case routes mounted under `/v1/authorization` when supplied. */
  readonly authorizationRoutes?: AuthorizationRouteDependencies;
  /** Supplied when the governance persistence/use-case layer is enabled. */
  readonly governancePolicies?: PolicyRouteDependencies;
  readonly compliance: ComplianceComponents;
  readonly notifications: {
    readonly worker: NotificationWorker | undefined;
    readonly getPreferences: GetNotificationPreferences;
    readonly updatePreferences: UpdateNotificationPreferences;
  };
  readonly sessions?: SessionUseCases;
  readonly rateLimiter?: RateLimiter;
  /** Compliance case management. Absent in partial test containers. */
  readonly governance?: GovernanceUseCases;
  /** Erasure request workflow; absent until the compliance use cases are wired. */
  readonly erasure?: ErasureWorkflowUseCases;
  /** Read-only compliance admin dashboard; panels without a source report `unavailable`. */
  readonly complianceDashboard?: GetComplianceDashboard;
  /**
   * Drains any queued audit writes, then releases the database connection.
   * Call on shutdown.
   */
  readonly mfa: MfaUseCases;
  readonly observability?: ObservabilityContainer;
  /** Runtime log level control. Absent in partial test containers. */
  readonly logLevel?: LogLevelComponents;
  /** Releases the database connection. Call on shutdown. */
  readonly dispose: () => Promise<void>;
}

/**
 * Pieces a deployment must supply because they cannot be derived from
 * environment variables alone.
 */
export interface ContainerOverrides {
  /**
   * A signer built by the deployment, for `STELLAR_SIGNING_BACKEND=kms`.
   *
   * It lives here rather than behind another environment variable because the
   * point of the key service is that *this process never holds the key* — the
   * SDK client that talks to it is configured by its own credential chain, and
   * reconstructing that from strings here would put the credential management
   * problem back where it started.
   */
  readonly signer?: TransactionSigner | undefined;
  readonly auditEventReader?: AuditEventReader | undefined;
  readonly queryAuditEvents?: QueryAuditEvents | undefined;
  readonly exportAuditEvents?: ExportAuditEvents | undefined;
  readonly rateLimiter?: RateLimiter | undefined;
  /** Shared cache backing permission-check and reference-data caching. */
  readonly cache?: CachePort | undefined;
  /** Inject the shared Redis client for tests instead of letting the container construct one. */
  readonly sharedRedis?: Redis | undefined;
  /** Overrides the Redis client used by the readiness probe (tests and embedded runtimes). */
  readonly redis?: { ping: () => Promise<string>; disconnect?: () => void } | undefined;
  /** Overrides the Postgres pool snapshot reported by the readiness probe. */
  readonly poolStats?: (() => PostgresPoolStats) | undefined;
  /** Notification subscribers and worker supplied by the notification phase. */
  readonly notificationComposition?: NotificationComposition | undefined;
  /** Compliance erasure workflow supplied by its application-layer adapters. */
  readonly erasure?: ErasureWorkflowUseCases | undefined;
  /** Compliance admin dashboard built from the panel sources the deployment runs. */
  readonly complianceDashboard?: GetComplianceDashboard | undefined;
  readonly notificationSender?: NotificationSender | undefined;
  /**
   * Consent storage. Defaults to an in-memory store until the consent persistence model lands, so
   * consent state does not survive a restart; deployments must supply a durable repository.
   */
  readonly consentRecordRepository?: ConsentRecordRepository | undefined;
  /** Reports features that depend on a consent purpose; consulted on every consent change. */
  readonly consentDependentFeatures?: ConsentDependentFeatureCheck | undefined;
  readonly credentialNotifier?: CredentialNotifier | undefined;
}

/**
 * Wires compliance case management.
 *
 * Production builds pass a Redis-backed repository so every API instance sees
 * the same cases; tests and single-process development default to the
 * in-memory implementation. Approver eligibility is answered by the RBAC store:
 * signing off as role `R` requires the `compliance-cases:approve:R` permission
 * in the organization.
 */
export function buildGovernance(
  authorization: AuthorizationRepository,
  repository: ComplianceCaseRepository = new InMemoryComplianceCaseRepository(),
): GovernanceUseCases {
  const publisher = new InMemoryEventPublisher();
  return {
    openCase: new OpenComplianceCase(repository, publisher),
    getCase: new GetComplianceCase(repository),
    listCases: new ListComplianceCases(repository),
    transitionCase: new TransitionComplianceCase(repository, publisher),
    recordApproval: new RecordComplianceApproval(repository, publisher, {
      canApproveAs: (userId, organizationId, role) =>
        authorization.hasPermission(userId, organizationId, `compliance-cases:approve:${role}`),
    }),
    permissions: {
      hasPermission: (userId, organizationId, permission) =>
        authorization.hasPermission(userId, organizationId, permission),
    },
  };
}

/**
 * Builds the object graph.
 *
 * Takes an optional `PrismaClient` so tests can inject one pointed at a
 * throwaway database. Production passes nothing and gets a client configured
 * from `DATABASE_URL`.
 */
export function buildContainer(
  prismaClient?: PrismaClient,
  overrides: ContainerOverrides = {},
): Container {
  const { prisma, readinessConfig, config } = buildPrismaWithReadiness(prismaClient);
  const readinessRedis = overrides.redis ?? createReadinessRedisClient(readinessConfig.redisUrl);
  const poolStats =
    overrides.poolStats ?? ((): PostgresPoolStats | undefined => getPostgresPoolStats(prisma));
  // Redis is used only when REDIS_URL is configured (production compose requires
  // it). Without it, a single instance keeps the in-memory adapters, so the
  // Postgres-only quickstart still boots.
  const redis =
    overrides.sharedRedis ??
    (process.env["NODE_ENV"] === "test" || process.env["REDIS_URL"] === undefined
      ? undefined
      : createConfiguredRedisClient());
  const ownsRedis = overrides.sharedRedis === undefined && redis !== undefined;
  const observability = createObservabilityComponents({
    environment: process.env["NODE_ENV"],
    prisma,
    redis: readinessRedis,
    poolStats,
    poolUtilizationThresholdPercent: readinessConfig.poolUtilizationThresholdPercent,
  });

  const users = new PrismaUserRepository(prisma);
  const organizations = new PrismaOrganizationRepository(prisma);
  const memberships = new PrismaOrganizationMembershipRepository(prisma);
  const cache = overrides.cache ?? new InMemoryCachePort();
  const authorization = new CachedAuthorizationRepository(
    new PrismaAuthorizationRepository(prisma),
    cache,
  );
  const invitations = new PrismaInvitationRepository(prisma);
  const unitOfWork = new PrismaUnitOfWork(prisma);

  // One hasher for the process, not one per request. Its cost parameters are
  // fixed configuration; constructing it per call would allocate for nothing.
  const passwordHasher = new Argon2PasswordHasher();
  const credentialsUnitOfWork = new PrismaCredentialsUnitOfWork(prisma);

  // Session revocation, rate limiting and brute-force counters share Redis so every API instance
  // observes the same decisions; tests keep the in-memory adapters.
  const sessionRepository = new PrismaSessionRepository(prisma);
  const sessionSigner = new JwtTokenSigner(
    new SigningKeyProvider({
      secret: sessionSecretFromEnvironment(),
    }),
  );
  const sessionExpiryPolicy = SessionExpiryPolicy.default();
  const revocationList: RevocationList =
    redis === undefined ? new InMemoryRevocationList() : new RedisRevocationList(redis);
  const sessionAuditLogger =
    redis === undefined
      ? new InMemorySessionAuditLogger()
      : new StructuredSessionAuditLogger(observability.logger);
  const logoutEverywhere = new LogoutEverywhere(sessionRepository, revocationList);
  const maxConcurrentSessions = nonNegativeIntFromEnv("SESSION_MAX_CONCURRENT_SESSIONS", 0);

  // Real credential email delivery via `@verixa/notifications` templates and the configured
  // `NotificationSender` (defaults to `NoopNotificationSender` when no transport is wired).
  //
  // Consent enforcement: marketing messages go through `ConsentGuard`, so a withdrawn subject is
  // refused on the very next send. Other categories pass through (see the decorator for why).
  const consentRepository: ConsentRecordRepository =
    overrides.consentRecordRepository ?? new InMemoryConsentRecordRepository();
  const consentGuard = new ConsentGuard(consentRepository);
  const notificationSender: NotificationSender = new ConsentGatedNotificationSender(
    overrides.notificationSender ?? new NoopNotificationSender(),
    consentGuard,
  );
  const credentialNotifier: CredentialNotifier =
    overrides.credentialNotifier ??
    new NotificationCredentialNotifier(notificationSender, {
      baseUrl: process.env["APP_BASE_URL"],
    });
  const notificationPreferences = new PrismaNotificationPreferenceRepository(
    prisma.notificationPreference,
  );
  const sessionRevoker = new SessionsPackageRevoker(logoutEverywhere);
  const rateLimiter: RateLimiter =
    overrides.rateLimiter ??
    (process.env["NODE_ENV"] === "test"
      ? new NoopRateLimiter()
      : createCredentialRateLimiter(redis === undefined ? {} : { redis }));
  // Counts failures the per-credential lockout cannot see (unknown addresses,
  // password spraying). Shared through Redis in non-test deployments.
  const bruteForceAttempts = new BruteForcePolicy(
    redis === undefined
      ? new InMemoryBruteForceAttemptStore()
      : new RedisBruteForceAttemptStore(redis),
  );

  // Audit recording. Failures are logged and never propagated -- see
  // RecordAuditEvent on why a failed audit write must not fail the operation
  // it was recording.
  const auditLog = new PrismaAuditLogRepository(prisma.auditLogEntry, auditTransaction(prisma));
  const anchorRecords = new PrismaAnchorRecordRepository(prisma.anchorRecord, () => randomUUID());

  // Batched writes are opt-in. The default keeps the per-event
  // writer, whose behaviour — an entry is durable before the request returns —
  // is the one an operator who has not read the throughput document will
  // assume. Turning batching on trades that for throughput, so it is a
  // deployment decision and stated as an environment variable, not a code
  // change at every call site.
  const batched = process.env["AUDIT_BATCHED_WRITES"] === "1";
  const batchedWriter = batched
    ? new BatchedAuditWriter(auditLog, {
        maxBatchSize: positiveIntFromEnv("AUDIT_MAX_BATCH_SIZE", 100),
        flushIntervalMs: positiveIntFromEnv("AUDIT_FLUSH_INTERVAL_MS", 250),
        maxQueueSize: positiveIntFromEnv("AUDIT_MAX_QUEUE_SIZE", 10_000),
        onOverflow: (report) => {
          // The overflow *metric*. Refusing to write is correct behaviour, but
          // it is only defensible if somebody can see it happening.
          process.stderr.write(
            `audit queue full: refused "${report.dropped.action}" (${String(report.queueLength)}/${String(report.queueLimit)} pending, ${String(report.overflowedTotal)} refused total)\n`,
          );
        },
        onBatchFailure: (report) => {
          process.stderr.write(
            `audit batch lost: ${String(report.commands.length)} entries dropped after ${String(report.attempts)} attempts\n`,
          );
        },
      }).start()
    : undefined;

  const recordAuditEvent = new RecordAuditEvent(auditLog, (error: unknown) => {
    // Written to stderr rather than swallowed entirely: a gap in the audit
    // log is itself a security-relevant event, and the sequence gap it
    // leaves is deliberately visible to `verifyChain`.
    process.stderr.write(
      `audit write failed: ${error instanceof Error ? error.message : String(error)}
`,
    );
  });

  // Domain event publisher, with every audit subscriber already on it.
  //
  // Registration is part of building the container rather than something a
  // caller does afterwards, because the ordering is a correctness property, not
  // a setup step: an event published with no subscriber attached is dropped
  // permanently, and the first request a process serves is also the first
  // event it publishes. See `composition/register-audit-subscribers.ts`.
  const eventPublisher = new InMemoryEventPublisher();
  registerAuditSubscribers(eventPublisher, recordAuditEvent);
  new ConsentAuditSubscriber(recordAuditEvent).register(eventPublisher);
  const reportConsentError = (error: unknown): void => {
    process.stderr.write(
      `consent side effect failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  };
  const notificationComposition = overrides.notificationComposition;
  if (notificationComposition !== undefined) {
    registerNotificationSubscribers(eventPublisher, notificationComposition.subscribers);
    notificationComposition.worker.start();
  }

  // Anchoring is wired only when a signing key is configured. See AuditUseCases
  // on why this is `undefined` rather than a no-op.
  const stellarNetwork: StellarNetwork =
    process.env["STELLAR_NETWORK"] === "public" ? "public" : "testnet";
  const signer = resolveSigner(overrides, stellarNetwork);
  const hashAnchor =
    signer === undefined ? undefined : new StellarHashAnchor({ signer, network: stellarNetwork });

  // Multi-factor authentication (MFA) use cases and WebAuthn verifier adapters.
  const webauthnRpId = process.env["WEBAUTHN_RP_ID"] ?? "localhost";
  const webauthnOrigin = process.env["WEBAUTHN_ORIGIN"] ?? "http://localhost:3000";

  const mfaMethodRepo = new PrismaMfaMethodRepository(prisma);
  const webAuthnCredentialRepo =
    redis === undefined
      ? new InMemoryWebAuthnCredentialRepository()
      : new RedisWebAuthnCredentialRepository(redis);
  const webAuthnChallengeRepo =
    redis === undefined
      ? new InMemoryWebAuthnChallengeRepository()
      : new RedisWebAuthnChallengeRepository(redis);
  const mfaEventPublisher = new InMemoryDomainEventPublisher();
  const attestationVerifier = new WebAuthnAttestationVerifier();
  const assertionVerifier = new WebAuthnAssertionVerifier();

  const registerWebAuthnCredential = new RegisterWebAuthnCredential(
    mfaMethodRepo,
    webAuthnCredentialRepo,
    webAuthnChallengeRepo,
    attestationVerifier,
    {
      expectedOrigin: webauthnOrigin,
      expectedRpId: webauthnRpId,
    },
  );

  const verifyWebAuthnAssertion = new VerifyWebAuthnAssertion(
    mfaMethodRepo,
    webAuthnCredentialRepo,
    webAuthnChallengeRepo,
    assertionVerifier,
    mfaEventPublisher,
    {
      expectedOrigin: webauthnOrigin,
      expectedRpId: webauthnRpId,
    },
  );

  // Injected-client containers (tests) have no validated config, so the environment defaults apply.
  const logLevel = createLogLevelComponents({
    target: observability.logger,
    baseLevel:
      process.env["NODE_ENV"] === "test"
        ? "silent"
        : (config?.LOG_LEVEL ??
          DEFAULT_LOG_LEVELS[
            process.env["NODE_ENV"] === "production" ? "production" : "development"
          ]),
    audit: recordAuditEvent,
    operatorOrganizationId: config?.LOG_LEVEL_OPERATOR_ORGANIZATION_ID,
  });

  return {
    prisma,
    redis,
    eventPublisher,
    rateLimiter,
    identity: {
      registerUser: new RegisterUser(users),
      updateUserProfile: new UpdateUserProfile(users),
      suspendUser: new SuspendUser(users),
      reactivateUser: new ReactivateUser(users),
      // Takes the unit of work rather than the two repositories: it writes an
      // organization and a membership, and those must commit together.
      createOrganization: new CreateOrganization(unitOfWork),
      inviteUserToOrganization: new InviteUserToOrganization(invitations),
      getUser: new GetUser(users),
      getOrganization: new GetOrganization(organizations),
      getOrganizationUsers: new GetOrganizationUsers(memberships, users),
      getUserOrganizations: new GetUserOrganizations(memberships, organizations),
      getUsersByOrganizationIds: new GetUsersByOrganizationIds(memberships, users),
      listOrganizations: new ListOrganizations(organizations),
    },
    credentials: {
      registerUserWithPassword: new RegisterUserWithPassword(
        credentialsUnitOfWork,
        passwordHasher,
        rateLimiter,
      ),
      // Shares the hasher instance with registration deliberately. Beyond
      // avoiding a second allocation, the timing decoy that hides whether an
      // account exists is cached per hasher, so a second instance would build
      // its own on the first failed login.
      authenticateWithPassword: new AuthenticateWithPassword(
        credentialsUnitOfWork,
        passwordHasher,
        rateLimiter,
        DEFAULT_LOCKOUT_POLICY,
        undefined, // no MFA checker wired yet
        bruteForceAttempts,
      ),
      requestEmailVerification: new RequestEmailVerification(
        credentialsUnitOfWork,
        credentialNotifier,
      ),
      confirmEmailVerification: new ConfirmEmailVerification(credentialsUnitOfWork),
      requestPasswordReset: new RequestPasswordReset(
        credentialsUnitOfWork,
        credentialNotifier,
        rateLimiter,
      ),
      confirmPasswordReset: new ConfirmPasswordReset(
        credentialsUnitOfWork,
        passwordHasher,
        sessionRevoker,
        rateLimiter,
        undefined, // password policy: the default
        undefined, // password history policy: the default
        bruteForceAttempts,
      ),
    },
    audit: {
      recordEvent: recordAuditEvent,
      // Verification is given the same ledger the anchor use case uses, so a
      // deployment that anchors gets the independent ledger check for free and
      // one that does not still gets the local re-derivation. `undefined` is
      // honest here in the other direction: `VerifyAuditChain` reports
      // `anchorsSkipped` rather than quietly returning an empty receipt list.
      verifyChain: new VerifyAuditChain(auditLog, anchorRecords, hashAnchor),
      anchor:
        hashAnchor === undefined
          ? undefined
          : new AnchorAuditLog(auditLog, anchorRecords, hashAnchor),
      queryEvents:
        overrides.queryAuditEvents ??
        (overrides.auditEventReader
          ? new QueryAuditEvents(overrides.auditEventReader, recordAuditEvent)
          : undefined),
      exportEvents:
        overrides.exportAuditEvents ??
        (overrides.auditEventReader
          ? new ExportAuditEvents(overrides.auditEventReader, recordAuditEvent)
          : undefined),
    },
    authorization,
    compliance: {
      classificationRegistry,
      consent: {
        recordConsent: new RecordConsent(
          consentRepository,
          eventPublisher,
          overrides.consentDependentFeatures,
          reportConsentError,
        ),
        withdrawConsent: new WithdrawConsent(
          consentRepository,
          eventPublisher,
          overrides.consentDependentFeatures,
          reportConsentError,
        ),
        queryConsentHistory: new QueryConsentHistory(consentRepository),
        guard: consentGuard,
      },
    },
    governance: buildGovernance(
      authorization,
      redis === undefined ? undefined : new RedisComplianceCaseRepository(redis),
    ),
    ...(overrides.erasure === undefined ? {} : { erasure: overrides.erasure }),
    // Always built, so the permission-gated routes exist in every deployment. Panels whose
    // subsystem has no adapter yet report `unavailable: not-configured` rather than an empty list.
    // A deployment that runs those subsystems supplies a dashboard built from their sources.
    complianceDashboard: overrides.complianceDashboard ?? new GetComplianceDashboard({}),
    notifications: {
      worker: notificationComposition?.worker,
      getPreferences: new GetNotificationPreferences(notificationPreferences),
      updatePreferences: new UpdateNotificationPreferences(notificationPreferences),
    },
    sessions: {
      issueSession: new IssueSession(
        sessionRepository,
        sessionSigner,
        sessionExpiryPolicy,
        revocationList,
        sessionAuditLogger,
        maxConcurrentSessions,
      ),
      refreshAccessToken: new RefreshAccessToken(
        sessionRepository,
        sessionSigner,
        revocationList,
        sessionExpiryPolicy,
        rateLimiter,
      ),
      logout: new Logout(sessionRepository, revocationList),
      listActiveSessions: new ListActiveSessions(sessionRepository, sessionExpiryPolicy),
      logoutEverywhere,
      accessTokens: sessionSigner,
    },
    mfa: {
      registerWebAuthnCredential,
      verifyWebAuthnAssertion,
    },
    observability,
    logLevel,
    dispose: async () => {
      logLevel.policy.dispose();
      // Drained *before* disconnecting, and only because the batched writer
      // may hold entries that are not in the database yet. Skipping this is
      // the one way the queue's bounded delay becomes permanent data loss.
      await batchedWriter?.stop();
      await notificationComposition?.worker.stop();
      if (ownsRedis && redis !== undefined) {
        redis.disconnect();
      }
      readinessRedis.disconnect?.();
      await prisma.$disconnect();
    },
  };
}
