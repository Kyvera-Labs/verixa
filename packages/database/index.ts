// Public surface of the generated Prisma client: consumers import `@verixa/database`, never
// `@prisma/client`, so only this package and the repository adapters see Prisma types. The client
// is generated, not committed; run `pnpm db:generate` after cloning and after schema changes (see
// docs/guides/database.md).
//
// Loaded through `createRequire`: the generated client is CommonJS with dynamically built exports,
// so Node's ESM loader cannot find its named exports and a static `export ... from
// "@prisma/client"` throws at runtime. Vitest and `tsc` do not catch this, only a real `node
// dist/server.js`.
import { createRequire } from "node:module";

// Ships a real ESM build (unlike the generated client), so a static import works.
import { PrismaPg } from "@prisma/adapter-pg";

const require = createRequire(import.meta.url);
const prismaRuntime = require("@prisma/client") as typeof import("@prisma/client");

export const {
  InvitationStatus,
  MembershipStatus,
  OrganizationStatus,
  PolicyLifecycleStatus,
  Prisma,
  PrismaClient,
  UserStatus,
  VerificationDecision,
  VerificationStatus,
  VerificationType,
} = prismaRuntime;

// The destructuring above binds values only, and several of these names are
// needed in type position too — `PrismaClient` as a constructor parameter on
// every repository adapter, the enums as the `status` field of four domain
// entities. A `const` and a `type` may share a name (they live in separate
// declaration spaces), so each is declared twice rather than re-exported;
// `export type { PrismaClient } from "@prisma/client"` would collide with the
// value binding instead of complementing it.
export type PrismaClient = InstanceType<typeof prismaRuntime.PrismaClient>;
export type PrismaInputJsonValue = import("@prisma/client").Prisma.InputJsonValue;
export type InvitationStatus =
  (typeof prismaRuntime.InvitationStatus)[keyof typeof prismaRuntime.InvitationStatus];
export type MembershipStatus =
  (typeof prismaRuntime.MembershipStatus)[keyof typeof prismaRuntime.MembershipStatus];
export type OrganizationStatus =
  (typeof prismaRuntime.OrganizationStatus)[keyof typeof prismaRuntime.OrganizationStatus];
export type PolicyLifecycleStatus =
  (typeof prismaRuntime.PolicyLifecycleStatus)[keyof typeof prismaRuntime.PolicyLifecycleStatus];
export type UserStatus = (typeof prismaRuntime.UserStatus)[keyof typeof prismaRuntime.UserStatus];
export type VerificationDecision =
  (typeof prismaRuntime.VerificationDecision)[keyof typeof prismaRuntime.VerificationDecision];
export type VerificationStatus =
  (typeof prismaRuntime.VerificationStatus)[keyof typeof prismaRuntime.VerificationStatus];
export type VerificationType =
  (typeof prismaRuntime.VerificationType)[keyof typeof prismaRuntime.VerificationType];

// Surfaced directly rather than left behind `Prisma.` — adapters need to
// recognise it to translate constraint violations into domain errors, and a
// `const Prisma` carries no namespace meaning for the type position. Lifting
// it here also suits this package's purpose better: callers should not be
// reaching through a Prisma namespace to name an error they must handle.
export const PrismaClientKnownRequestError = prismaRuntime.Prisma.PrismaClientKnownRequestError;
export type PrismaClientKnownRequestError = InstanceType<
  typeof prismaRuntime.Prisma.PrismaClientKnownRequestError
>;

/** Pool settings applied when the connection string does not set its own. */
export interface PoolDefaults {
  /** Most connections this process holds open (`DATABASE_POOL_SIZE`). */
  readonly poolSize?: number;
  /** Seconds to wait for a free connection; 0 waits forever. */
  readonly poolTimeoutSeconds?: number;
}

/** The subset of node-postgres's PoolConfig that createPrismaClient sets. */
export interface PgPoolConfig {
  readonly connectionString: string;
  readonly max?: number;
  readonly connectionTimeoutMillis?: number;
}

/**
 * Snapshot of the underlying node-postgres pool for readiness checks.
 *
 * `activeCount` is derived as `totalCount - idleCount` because node-postgres
 * reports every client it has opened, both busy and idle, in `totalCount`.
 * Treating `totalCount` as utilization would mark a healthy pool as full as
 * soon as it had ever opened its maximum number of connections.
 */
export interface PostgresPoolStats {
  readonly totalCount: number;
  readonly idleCount: number;
  readonly activeCount: number;
  readonly waitingCount: number;
  readonly maxCount: number;
}

type PgPool = ReturnType<Awaited<ReturnType<PrismaPg["connect"]>>["underlyingDriver"]>;

/**
 * Captures the node-postgres pool the driver adapter creates on connect.
 *
 * Prisma 7 constructs the adapter lazily, so the pool does not exist until
 * `connect()` runs. Wrapping that one call keeps pool introspection available
 * without adding a direct `pg` dependency or opening a connection at startup.
 */
class PoolStatsTrackingAdapter extends PrismaPg {
  private pool: PgPool | undefined;
  private readonly configuredMax: number;

  constructor(config: PgPoolConfig) {
    super(config);
    // node-postgres defaults to 10 connections when `max` is omitted.
    this.configuredMax = config.max ?? 10;
  }

  override async connect(): ReturnType<PrismaPg["connect"]> {
    const adapter = await super.connect();
    this.pool = adapter.underlyingDriver();
    return adapter;
  }

  getPoolStats(): PostgresPoolStats {
    if (this.pool === undefined) {
      return {
        totalCount: 0,
        idleCount: 0,
        activeCount: 0,
        waitingCount: 0,
        maxCount: this.configuredMax,
      };
    }

    const totalCount = this.pool.totalCount;
    const idleCount = this.pool.idleCount;
    return {
      totalCount,
      idleCount,
      activeCount: Math.max(0, totalCount - idleCount),
      waitingCount: this.pool.waitingCount,
      maxCount: this.pool.options.max ?? this.configuredMax,
    };
  }
}

const poolStatsTrackers = new WeakMap<object, PoolStatsTrackingAdapter>();

/**
 * Translates a connection string into node-postgres pool settings. The pg driver adapter ignores
 * Prisma's `connection_limit` and `pool_timeout` URL parameters, so they are removed from the URL
 * and mapped to `max` and `connectionTimeoutMillis`. Values in the URL win over `defaults`.
 *
 * Prisma's older PgBouncer compatibility flags (`pgbouncer` and `statement_cache_size`) are also
 * removed. The pg driver adapter sends unnamed, parameterized statements and keeps no client-side
 * named statement cache, so those flags have no meaning here and should not be forwarded to
 * node-postgres as connection options.
 */
export function pgPoolConfig(connectionString: string, defaults: PoolDefaults = {}): PgPoolConfig {
  const url = new URL(connectionString);
  const originalParamCount = url.searchParams.size;
  const limit = takeIntegerParam(url, "connection_limit", 1) ?? defaults.poolSize;
  const timeout = takeIntegerParam(url, "pool_timeout", 0) ?? defaults.poolTimeoutSeconds;
  url.searchParams.delete("pgbouncer");
  url.searchParams.delete("statement_cache_size");
  const rewritten = url.searchParams.size !== originalParamCount;
  return {
    // Untouched unless a parameter was removed, so a URL with unusual
    // escaping is never re-serialised needlessly.
    connectionString: rewritten ? url.toString() : connectionString,
    ...(limit !== undefined && { max: limit }),
    ...(timeout !== undefined && { connectionTimeoutMillis: timeout * 1000 }),
  };
}

function takeIntegerParam(url: URL, name: string, min: number): number | undefined {
  const raw = url.searchParams.get(name);
  if (raw === null) return undefined;
  url.searchParams.delete(name);
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} in the database URL must be an integer >= ${min}, got "${raw}"`);
  }
  return value;
}

/** Structured payload emitted when a Prisma query exceeds `thresholdMs`. */
export interface SlowQueryEntry {
  readonly sql: string;
  readonly params: string;
  readonly durationMs: number;
  readonly target: string;
}

/** Options for Prisma query-event slow-query capture (Issue #396 / roadmap 442). */
export interface SlowQueryOptions {
  /** Enables Prisma `query` event emission. Should be `false` in production. */
  readonly enabled: boolean;
  /** Minimum query duration in milliseconds before `onSlowQuery` is invoked. Defaults to `100`. */
  readonly thresholdMs?: number;
  /** Sink receiving slow-query entries with redacted parameters. */
  readonly onSlowQuery: (entry: SlowQueryEntry) => void;
}

const DEFAULT_SLOW_QUERY_THRESHOLD_MS = 100;
const REDACTED_PLACEHOLDER = "[REDACTED]";
const SENSITIVE_SQL_PATTERN =
  /\b(password_hash|password_history|token_hash|secret|refresh_token|access_token|mfa_secret|totp_secret|backup_codes)\b/i;
const SENSITIVE_VALUE_PATTERNS: readonly RegExp[] = [
  /^\$(?:argon2(?:id|i|d)?|2[aby]?|scrypt)\$/,
  /^[a-f0-9]{64,}$/i,
  /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
];

function isSensitiveParamValue(value: string): boolean {
  return SENSITIVE_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}

function redactParamValue(value: unknown, sqlContainsSensitiveColumn: boolean): unknown {
  if (typeof value === "string") {
    if (sqlContainsSensitiveColumn || isSensitiveParamValue(value)) {
      return REDACTED_PLACEHOLDER;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactParamValue(item, sqlContainsSensitiveColumn));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        redactParamValue(v, sqlContainsSensitiveColumn || SENSITIVE_SQL_PATTERN.test(k)),
      ]),
    );
  }
  return value;
}

/**
 * Redacts secret-bearing query parameters before slow-query log emission.
 *
 * Replaces PHC password hashes, JWTs, 64+ hex digests (such as SHA-256 token
 * hashes), and string parameters bound to queries referencing sensitive columns.
 */
export function redactQueryParams(rawParams: string, sql = ""): string {
  const sqlSensitive = SENSITIVE_SQL_PATTERN.test(sql);
  try {
    const parsed: unknown = JSON.parse(rawParams);
    if (Array.isArray(parsed)) {
      return JSON.stringify(parsed.map((item) => redactParamValue(item, sqlSensitive)));
    }
  } catch {
    // Non-JSON parameter payload: fall back to conservative full redaction when sensitive.
  }

  if (sqlSensitive || isSensitiveParamValue(rawParams.trim())) {
    return REDACTED_PLACEHOLDER;
  }
  return rawParams;
}

/**
 * Builds a Prisma `query` event listener that forwards queries at or above
 * `thresholdMs` to `onSlowQuery` with secret parameters redacted.
 */
export function createSlowQueryHandler(
  options: Omit<SlowQueryOptions, "enabled">,
): (event: { query: string; params: string; duration: number; target: string }) => void {
  const thresholdMs = options.thresholdMs ?? DEFAULT_SLOW_QUERY_THRESHOLD_MS;
  return (event) => {
    if (event.duration < thresholdMs) {
      return;
    }
    options.onSlowQuery({
      sql: event.query,
      params: redactQueryParams(event.params, event.query),
      durationMs: event.duration,
      target: event.target,
    });
  };
}

/**
 * Builds a PrismaClient connected to `connectionString`.
 *
 * Prisma 7 removed the `datasources` constructor option; a client now needs a
 * driver adapter. Every client in this repo is built here so that the adapter
 * and the pool translation above live in one place.
 */
export function createPrismaClient(
  connectionString: string,
  pool: PoolDefaults = {},
  slowQuery?: SlowQueryOptions,
): PrismaClient {
  const adapter = new PoolStatsTrackingAdapter(pgPoolConfig(connectionString, pool));
  const client = slowQuery?.enabled
    ? new prismaRuntime.PrismaClient({
        adapter,
        log: [{ emit: "event", level: "query" }],
      })
    : new prismaRuntime.PrismaClient({ adapter });
  if (slowQuery?.enabled) {
    const handleQuery = createSlowQueryHandler(slowQuery);
    client.$on("query", (event) => {
      handleQuery(event);
    });
  }
  poolStatsTrackers.set(client, adapter);
  return client;
}

/**
 * Returns the current Postgres pool snapshot for a client built by
 * {@link createPrismaClient}, or `undefined` for an injected client the
 * database package did not construct.
 */
export function getPostgresPoolStats(client: PrismaClient): PostgresPoolStats | undefined {
  return poolStatsTrackers.get(client)?.getPoolStats();
}

// Row types for the models defined in prisma/schema.prisma. Repository
// adapters map between these and the domain entities;
// nothing outside an adapter should ever hold one.
export type {
  Credential as CredentialRow,
  Invitation as InvitationRow,
  Organization as OrganizationRow,
  OrganizationMembership as OrganizationMembershipRow,
  Policy as PolicyRow,
  Session as SessionRow,
  User as UserRow,
  MfaMethod as MfaMethodRow,
  VerificationRequest as VerificationRequestRow,
  WebAuthnCredential as WebAuthnCredentialRow,
} from "@prisma/client";
