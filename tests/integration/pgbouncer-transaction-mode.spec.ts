import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { createPrismaClient, type PrismaClient } from "@verixa/database";
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Proves the application's data-access patterns work through PgBouncer in transaction pooling
 * mode. The Postgres and PgBouncer containers are isolated from the shared test database so this
 * suite can exercise real transaction-scoped behavior without depending on service-container
 * configuration.
 *
 * The suite uses the repository's `infra/docker/pgbouncer.ini` directly. If that config is wrong,
 * this test fails rather than certifying a configuration nobody runs.
 */

const PGBOUNCER_IMAGE = "edoburu/pgbouncer:v1.26.2-p0";
const PGBOUNCER_PORT = 6432;
const PGBOUNCER_CONFIG_PATH = fileURLToPath(
  new URL("../../infra/docker/pgbouncer.ini", import.meta.url),
);
const DATABASE_PACKAGE_ROOT = fileURLToPath(new URL("../../packages/database/", import.meta.url));

const APP_ROLE = "verixa_app";
// Local/CI test fixture only. Never a real credential: this role exists only
// inside a throwaway container database. See docs/security/token-storage.md on
// why fixtures must be obviously worthless.
const APP_PASSWORD = "not-a-secret-test-only";

const OWNER_A = "00000000-0000-4000-8000-0000000000a2";
const OWNER_B = "00000000-0000-4000-8000-0000000000b2";
const ORG_A = "00000000-0000-4000-8000-0000000000a1";
const ORG_B = "00000000-0000-4000-8000-0000000000b1";
const MEMBERSHIP_A = "00000000-0000-4000-8000-0000000000a3";
const MEMBERSHIP_B = "00000000-0000-4000-8000-0000000000b3";

function dockerAvailable(): boolean {
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

const dockerReady = dockerAvailable();

if (!dockerReady && process.env["REQUIRE_DATABASE_TESTS"] === "1") {
  throw new Error(
    "REQUIRE_DATABASE_TESTS=1 but Docker is not available for the PgBouncer transaction-mode suite.",
  );
}

function applyMigrations(databaseUrl: string): void {
  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: DATABASE_PACKAGE_ROOT,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: "ignore",
    shell: process.platform === "win32",
  });
}

async function assertTransactionPoolConfig(): Promise<void> {
  // The path is fixed to the checked-in reference config, not user input.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const config = await readFile(PGBOUNCER_CONFIG_PATH, "utf8");
  if (!/^\s*pool_mode\s*=\s*transaction\s*$/m.test(config)) {
    throw new Error("infra/docker/pgbouncer.ini must set pool_mode = transaction");
  }
  if (!/^\s*max_prepared_statements\s*=\s*0\s*$/m.test(config)) {
    throw new Error("infra/docker/pgbouncer.ini must disable prepared statement tracking");
  }
}

function pgbouncerUrl(pgbouncer: StartedTestContainer): string {
  const host = pgbouncer.getHost();
  const port = pgbouncer.getMappedPort(PGBOUNCER_PORT);
  return (
    `postgresql://${APP_ROLE}:${APP_PASSWORD}@${host}:${String(port)}/verixa` +
    "?pgbouncer=true&statement_cache_size=0&connection_limit=5&pool_timeout=10"
  );
}

describe.skipIf(!dockerReady)("PgBouncer transaction-mode compatibility (Issue 408)", () => {
  let network: StartedNetwork;
  let postgres: StartedPostgreSqlContainer;
  let pgbouncer: StartedTestContainer;
  let admin: PrismaClient;
  let app: PrismaClient;

  beforeAll(async () => {
    await assertTransactionPoolConfig();

    network = await new Network().start();
    postgres = await new PostgreSqlContainer("postgres:16-alpine")
      .withDatabase("verixa")
      .withUsername("verixa")
      .withPassword("verixa")
      .withNetwork(network)
      .withNetworkAliases("postgres")
      .withStartupTimeout(120_000)
      .start();

    const adminUrl = postgres.getConnectionUri();
    applyMigrations(adminUrl);
    admin = createPrismaClient(adminUrl);

    // DDL identifiers cannot be bound, so this fixture interpolates constants defined in this
    // file. Making either value runtime input would turn this into an injection sink.
    /* eslint-disable no-restricted-syntax -- DDL identifiers cannot be bound; constants only */
    await admin.$executeRawUnsafe(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
          CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_PASSWORD}';
        END IF;
      END
      $$;
    `);
    await admin.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE};`);
    await admin.$executeRawUnsafe(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE};`,
    );
    /* eslint-enable no-restricted-syntax */

    const now = new Date();
    await admin.user.createMany({
      data: [
        {
          id: OWNER_A,
          email: "pgbouncer-owner-a@example.com",
          displayName: "PgBouncer Owner A",
          status: "active",
          createdAt: now,
          updatedAt: now,
        },
        {
          id: OWNER_B,
          email: "pgbouncer-owner-b@example.com",
          displayName: "PgBouncer Owner B",
          status: "active",
          createdAt: now,
          updatedAt: now,
        },
      ],
    });
    await admin.organization.createMany({
      data: [
        {
          id: ORG_A,
          name: "PgBouncer Tenant A",
          slug: "pgbouncer-tenant-a",
          ownerId: OWNER_A,
          status: "active",
          createdAt: now,
          updatedAt: now,
        },
        {
          id: ORG_B,
          name: "PgBouncer Tenant B",
          slug: "pgbouncer-tenant-b",
          ownerId: OWNER_B,
          status: "active",
          createdAt: now,
          updatedAt: now,
        },
      ],
    });
    await admin.organizationMembership.createMany({
      data: [
        {
          id: MEMBERSHIP_A,
          userId: OWNER_A,
          organizationId: ORG_A,
          status: "active",
          joinedAt: now,
        },
        {
          id: MEMBERSHIP_B,
          userId: OWNER_B,
          organizationId: ORG_B,
          status: "active",
          joinedAt: now,
        },
      ],
    });

    pgbouncer = await new GenericContainer(PGBOUNCER_IMAGE)
      .withNetwork(network)
      .withExposedPorts(PGBOUNCER_PORT)
      .withCopyFilesToContainer([
        {
          source: PGBOUNCER_CONFIG_PATH,
          target: "/etc/pgbouncer/pgbouncer.ini",
          mode: 0o644,
        },
      ])
      .withEnvironment({
        // The image entrypoint parses this URL to write the matching userlist entry. The copied
        // config file is kept as-is, so pool_mode and the backend limits come from the repository.
        DATABASE_URL: `postgres://${APP_ROLE}:${APP_PASSWORD}@postgres:5432/verixa`,
        AUTH_TYPE: "scram-sha-256",
      })
      .withWaitStrategy(Wait.forListeningPorts())
      .withStartupTimeout(120_000)
      .start();

    app = createPrismaClient(pgbouncerUrl(pgbouncer));
    await app.$connect();
  }, 120_000);

  afterAll(async () => {
    await app?.$disconnect();
    await admin?.$disconnect();
    await pgbouncer?.stop();
    await postgres?.stop();
    await network?.stop();
  }, 60_000);

  it("runs repeated parameterized queries through the transaction pool", async () => {
    const queryUsers = (): Promise<Array<{ email: string }>> =>
      app.user.findMany({
        where: {
          email: { in: ["pgbouncer-owner-a@example.com", "pgbouncer-owner-b@example.com"] },
        },
        orderBy: { email: "asc" },
        select: { email: true },
      });

    const first = await queryUsers();
    const second = await queryUsers();
    const bound = await app.$queryRaw<Array<{ value: string }>>`
      SELECT ${"pgbouncer"}::text AS value
    `;

    expect(first).toEqual([
      { email: "pgbouncer-owner-a@example.com" },
      { email: "pgbouncer-owner-b@example.com" },
    ]);
    expect(second).toEqual(first);
    expect(bound).toEqual([{ value: "pgbouncer" }]);
  });

  it("keeps transaction-local tenant context from leaking across pooled transactions", async () => {
    const tenantA = await app.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_organization_id', ${ORG_A}, true)`;
      return tx.organizationMembership.findMany();
    });

    expect(tenantA.map((row) => row.organizationId)).toEqual([ORG_A]);

    // With no tenant set, RLS fails closed. If the previous transaction's setting had survived on
    // a pooled server connection, this query would see tenant A's membership instead.
    const betweenTransactions = await app.organizationMembership.findMany();
    expect(betweenTransactions).toHaveLength(0);

    const tenantB = await app.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_organization_id', ${ORG_B}, true)`;
      return tx.organizationMembership.findMany();
    });

    expect(tenantB.map((row) => row.organizationId)).toEqual([ORG_B]);
  });

  it("keeps FOR UPDATE SKIP LOCKED locks active for the duration of a transaction", async () => {
    let signalLocked = (): void => undefined;
    let releaseLock = (): void => undefined;
    const locked = new Promise<void>((resolve) => {
      signalLocked = resolve;
    });
    const holdLock = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    const locker = app.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_organization_id', ${ORG_A}, true)`;
      await tx.$queryRaw`
        SELECT "id"
        FROM "organization_memberships"
        WHERE "id" = ${MEMBERSHIP_A}
        FOR UPDATE
      `;
      signalLocked();
      await holdLock;
    });

    try {
      await Promise.race([
        locked,
        locker.then(() => {
          throw new Error("locker transaction ended before the lock was acquired");
        }),
      ]);

      const skipped = await app.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_organization_id', ${ORG_A}, true)`;
        return tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "organization_memberships"
          WHERE "id" = ${MEMBERSHIP_A}
          FOR UPDATE SKIP LOCKED
        `;
      });

      expect(skipped).toHaveLength(0);
    } finally {
      releaseLock();
      await locker;
    }
  });
});
