import { describe, expect, it } from "vitest";

import {
  createPrismaClient,
  createSlowQueryHandler,
  getPostgresPoolStats,
  pgPoolConfig,
  Prisma,
  PrismaClient,
  redactQueryParams,
  type SlowQueryEntry,
  UserStatus,
  type UserRow,
} from "./index.js";

/**
 * Asserts the generated client exists and is exported correctly, so a clone that skipped `pnpm
 * db:generate` fails here with an obvious message. Database behaviour is covered by the migration
 * check and the repository contract tests. It does not construct a `PrismaClient`, because Vitest's
 * object inspection recurses endlessly through the client's proxies.
 */
describe("@verixa/database", () => {
  it("exports PrismaClient as a constructor", () => {
    expect(typeof PrismaClient).toBe("function");
    expect(PrismaClient.prototype).toBeDefined();
  });

  it("exports the Prisma namespace helper", () => {
    expect(Prisma).toBeDefined();
    expect(typeof Prisma.defineExtension).toBe("function");
  });

  it("generated a User model from the schema", () => {
    expect(Prisma.ModelName.User).toBe("User");
  });
});

describe("UserStatus enum", () => {
  /**
   * Pins the database enum to the four user statuses in packages/identity/domain/entities/user.ts,
   * so a new domain status without a migration fails here rather than at write time. The list is
   * duplicated because this package does not depend on identity; the identity mapper is where a
   * mismatch becomes a type error.
   */
  it("contains exactly the statuses the domain defines, with identical casing", () => {
    // Asserted as one whole-object comparison rather than a loop indexing
    // `UserStatus[status]`: dynamic property access on an object trips
    // `security/detect-object-injection`, and restructuring to avoid the
    // pattern is better than suppressing the rule. This also asserts more —
    // keys, values, and the absence of any extra member, in one expression.
    //
    // Identical casing is the point of the value half: the domain union uses
    // lowercase, so matching it exactly means adapters can pass a status
    // straight through with no translation table to drift out of sync.
    expect({ ...UserStatus }).toEqual({
      pending: "pending",
      active: "active",
      suspended: "suspended",
      deleted: "deleted",
    });
  });
});

describe("UserRow type", () => {
  it("has every column the users table defines", () => {
    // A compile-time assertion in test's clothing: if a column is renamed,
    // removed, or changes type in schema.prisma, this object stops satisfying
    // UserRow and `pnpm typecheck` fails. The runtime expectation below is
    // incidental — the type annotation is the actual test.
    const row: UserRow = {
      id: "00000000-0000-0000-0000-000000000001",
      email: "alice@example.com",
      displayName: "Alice",
      givenName: null,
      familyName: null,
      status: UserStatus.pending,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    };

    expect(row.id).toBe("00000000-0000-0000-0000-000000000001");
  });

  it("models the optional person name as nullable, matching the domain's optional PersonName", () => {
    const withPersonName: Pick<UserRow, "givenName" | "familyName"> = {
      givenName: "Alice",
      familyName: "Smith",
    };

    expect(withPersonName.givenName).toBe("Alice");
  });
});

describe("pgPoolConfig", () => {
  const base = "postgresql://verixa:verixa@db.internal:5432/verixa";

  it("applies the pool defaults when the URL sets none, leaving the URL untouched", () => {
    expect(pgPoolConfig(base, { poolSize: 20, poolTimeoutSeconds: 5 })).toEqual({
      connectionString: base,
      max: 20,
      connectionTimeoutMillis: 5000,
    });
  });

  it("lets connection_limit and pool_timeout in the URL win, and strips them", () => {
    const config = pgPoolConfig(`${base}?sslmode=require&connection_limit=3&pool_timeout=0`, {
      poolSize: 20,
      poolTimeoutSeconds: 5,
    });

    expect(config).toEqual({
      connectionString: `${base}?sslmode=require`,
      max: 3,
      connectionTimeoutMillis: 0,
    });
  });

  it("strips PgBouncer compatibility flags while preserving real connection options", () => {
    const config = pgPoolConfig(
      `${base}?pgbouncer=true&statement_cache_size=0&sslmode=require&application_name=verixa-api`,
      { poolSize: 10, poolTimeoutSeconds: 10 },
    );

    expect(config).toEqual({
      connectionString: `${base}?sslmode=require&application_name=verixa-api`,
      max: 10,
      connectionTimeoutMillis: 10_000,
    });
  });

  it("sets no pool options when neither the URL nor the defaults do", () => {
    expect(pgPoolConfig(base)).toEqual({ connectionString: base });
  });

  it("rejects a connection_limit that is not a positive integer", () => {
    expect(() => pgPoolConfig(`${base}?connection_limit=0`)).toThrow(/connection_limit/);
    expect(() => pgPoolConfig(`${base}?pool_timeout=soon`)).toThrow(/pool_timeout/);
  });
});

describe("createPrismaClient", () => {
  it("builds a client on the pg driver adapter without connecting", async () => {
    // Nothing listens on port 1: building the client must not connect.
    // The client is never handed to expect() itself, which would recurse
    // through its proxies (see the note at the top of this file).
    const client = createPrismaClient("postgresql://verixa:verixa@127.0.0.1:1/verixa", {
      poolSize: 2,
      poolTimeoutSeconds: 1,
    });

    // The constructor returns a proxy, so check its surface, not instanceof.
    expect(typeof client.$connect).toBe("function");
    expect(typeof client.user.findMany).toBe("function");

    // Pool introspection works before the lazy connection is opened and uses
    // the configured maximum, so readiness can report 0% without connecting.
    expect(getPostgresPoolStats(client)).toEqual({
      totalCount: 0,
      idleCount: 0,
      activeCount: 0,
      waitingCount: 0,
      maxCount: 2,
    });
    await client.$disconnect();
  });

  it("reports node-postgres's default of 10 connections when no pool size is set", async () => {
    const client = createPrismaClient("postgresql://verixa:verixa@127.0.0.1:1/verixa");
    expect(getPostgresPoolStats(client)?.maxCount).toBe(10);
    await client.$disconnect();
  });

  it("returns no pool stats for a client it did not construct", () => {
    const injected = {} as PrismaClient;
    expect(getPostgresPoolStats(injected)).toBeUndefined();
  });

  it("reports the live pool once Prisma opens the adapter, even if the connection fails", async () => {
    const client = createPrismaClient("postgresql://verixa:verixa@127.0.0.1:1/verixa", {
      poolSize: 3,
      poolTimeoutSeconds: 1,
    });

    // The first query makes Prisma call the adapter's connect(), which creates
    // the pool; nothing listens on port 1, so the query itself is refused.
    await expect(client.$queryRaw`SELECT 1`).rejects.toThrow();

    expect(getPostgresPoolStats(client)).toEqual({
      totalCount: 0,
      idleCount: 0,
      activeCount: 0,
      waitingCount: 0,
      maxCount: 3,
    });
    await client.$disconnect();
  });

  it("builds a client with slow-query event capture enabled without connecting", async () => {
    const captured: SlowQueryEntry[] = [];
    const client = createPrismaClient(
      "postgresql://verixa:verixa@127.0.0.1:1/verixa",
      { poolSize: 2, poolTimeoutSeconds: 1 },
      { enabled: true, thresholdMs: 100, onSlowQuery: (entry) => captured.push(entry) },
    );

    expect(typeof client.$on).toBe("function");
    expect(captured).toHaveLength(0);
    await client.$disconnect();
  });
});

describe("slow-query logging", () => {
  it("logs only queries at or above the configured threshold", () => {
    const logged: SlowQueryEntry[] = [];
    const handler = createSlowQueryHandler({
      thresholdMs: 100,
      onSlowQuery: (entry) => logged.push(entry),
    });

    handler({
      query: 'SELECT * FROM "users" WHERE "id" = $1',
      params: '["00000000-0000-4000-9000-000000000001"]',
      duration: 99,
      target: "quaint::connector::metrics",
    });
    expect(logged).toHaveLength(0);

    handler({
      query: 'SELECT * FROM "users" WHERE "id" = $1',
      params: '["00000000-0000-4000-9000-000000000001"]',
      duration: 100,
      target: "quaint::connector::metrics",
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toEqual({
      sql: 'SELECT * FROM "users" WHERE "id" = $1',
      params: '["00000000-0000-4000-9000-000000000001"]',
      durationMs: 100,
      target: "quaint::connector::metrics",
    });
  });

  it("supports thresholdMs = 0 to capture every query", () => {
    const logged: SlowQueryEntry[] = [];
    const handler = createSlowQueryHandler({
      thresholdMs: 0,
      onSlowQuery: (entry) => logged.push(entry),
    });

    handler({
      query: "SELECT 1",
      params: "[]",
      duration: 0,
      target: "quaint",
    });
    expect(logged).toHaveLength(1);
  });

  it("redacts password hashes, SHA-256 token digests, JWTs, and sensitive-column params", () => {
    const argonHash = "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$somehashvalue";
    const sha256Digest = "a".repeat(64);
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signaturevalue";

    const byValue = redactQueryParams(
      JSON.stringify(["user-1", argonHash, sha256Digest, jwt, 42]),
      'SELECT * FROM "users" WHERE "id" = $1',
    );
    expect(JSON.parse(byValue)).toEqual(["user-1", "[REDACTED]", "[REDACTED]", "[REDACTED]", 42]);

    const byColumn = redactQueryParams(
      JSON.stringify(["raw-secret-string", 5]),
      'UPDATE "credentials" SET "password_hash" = $1 WHERE "failed_attempts" = $2',
    );
    expect(JSON.parse(byColumn)).toEqual(["[REDACTED]", 5]);
  });

  it("redacts inside nested arrays and objects, including keys that name sensitive columns", () => {
    const sha256Digest = "b".repeat(64);
    const redacted = redactQueryParams(
      JSON.stringify([
        ["plain", sha256Digest],
        { email: "user@example.com", password_hash: "anything", nested: { note: "kept" } },
        null,
      ]),
      'SELECT * FROM "users" WHERE "id" = $1',
    );

    expect(JSON.parse(redacted)).toEqual([
      ["plain", "[REDACTED]"],
      { email: "user@example.com", password_hash: "[REDACTED]", nested: { note: "kept" } },
      null,
    ]);
  });

  it("falls back to whole-payload checks when the parameters are not a JSON array", () => {
    const sql = 'SELECT * FROM "users" WHERE "id" = $1';
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signaturevalue";

    expect(redactQueryParams("not json", sql)).toBe("not json");
    expect(redactQueryParams('{"id":"user-1"}', sql)).toBe('{"id":"user-1"}');
    expect(redactQueryParams(` ${jwt} `, sql)).toBe("[REDACTED]");
    expect(redactQueryParams("not json", 'SELECT "token_hash" FROM "sessions"')).toBe("[REDACTED]");
  });

  it("defaults the slow-query threshold to 100ms", () => {
    const logged: SlowQueryEntry[] = [];
    const handler = createSlowQueryHandler({ onSlowQuery: (entry) => logged.push(entry) });

    handler({ query: "SELECT 1", params: "[]", duration: 99, target: "quaint" });
    handler({ query: "SELECT 1", params: "[]", duration: 100, target: "quaint" });

    expect(logged.map((entry) => entry.durationMs)).toEqual([100]);
  });
});
