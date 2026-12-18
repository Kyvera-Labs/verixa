import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createPrismaClient, type PrismaClient } from "@verixa/database";
import { ConflictError, createId, type Id } from "@verixa/shared-kernel";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { MfaMethod, type UserId } from "../../domain/entities/mfa-method.js";
import { WebAuthnCredential } from "../../domain/entities/webauthn-credential.js";
import {
  webAuthnCredentialRepositoryContract,
  type WebAuthnOwnerIds,
} from "../testing/contracts/webauthn-credential-repository.contract.js";

import { MfaMethodMapper } from "./mfa-method-mapper.js";
import { PrismaWebAuthnCredentialRepository } from "./prisma-webauthn-credential-repository.js";

async function databaseUrl(): Promise<string | undefined> {
  const configured = process.env["TEST_DATABASE_URL"];
  if (configured === undefined) return undefined;

  const url = new URL(configured);
  const reachable = await new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: url.hostname, port: Number(url.port || 5432) });
    const finish = (result: boolean): void => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(result);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.setTimeout(2_000, () => finish(false));
  });

  return reachable ? configured : undefined;
}

const database = await databaseUrl();

function scratchDatabaseName(): string {
  return `verixa_webauthn_it_${process.pid}_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
}

function urlForDatabase(base: string, name: string): string {
  const url = new URL(base);
  url.pathname = `/${name}`;
  return url.toString();
}

function applyMigrations(databaseUrl: string): void {
  const databasePackageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../database");
  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: databasePackageRoot,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: "ignore",
    shell: process.platform === "win32",
  });
}

describe("PrismaWebAuthnCredentialRepository (counter regression unit)", () => {
  it("rejects an older sign counter when the atomic update matches 0 rows", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    const findUnique = vi.fn().mockResolvedValue({ id: "cred-row-1", signCounter: 10 });
    const create = vi.fn();

    const mockPrisma = {
      webAuthnCredential: {
        updateMany,
        findUnique,
        create,
      },
    } as unknown as PrismaClient;

    const repo = new PrismaWebAuthnCredentialRepository(mockPrisma);
    const cred = WebAuthnCredential.create({
      userId: createId<"UserId">(),
      mfaMethodId: createId<"MfaMethodId">(),
      credentialId: "cred-unit-1",
      publicKey: "pub-key",
      signCounter: 5,
      attestationType: "none",
    });

    await expect(repo.save(cred)).rejects.toThrow(ConflictError);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: cred.id, signCounter: { lte: 5 } },
      }),
    );
    expect(create).not.toHaveBeenCalled();
  });
});

describe.skipIf(database === undefined)(
  "PrismaWebAuthnCredentialRepository (real Postgres)",
  () => {
    let prisma: PrismaClient;
    let databaseName: string;

    beforeAll(async () => {
      databaseName = scratchDatabaseName();
      const admin = createPrismaClient(database as string);
      try {
        // eslint-disable-next-line no-restricted-syntax
        await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}"`);
      } finally {
        await admin.$disconnect();
      }
      const scratchUrl = urlForDatabase(database as string, databaseName);
      applyMigrations(scratchUrl);
      prisma = createPrismaClient(scratchUrl);
      await prisma.$connect();
    }, 120_000);

    afterAll(async () => {
      await prisma.$disconnect();
      const admin = createPrismaClient(database as string);
      try {
        // eslint-disable-next-line no-restricted-syntax
        await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      } finally {
        await admin.$disconnect();
      }
    }, 120_000);

    async function setupOwner(existingUserId?: Id<"UserId">): Promise<WebAuthnOwnerIds> {
      const userId = (existingUserId ?? randomUUID()) as UserId;
      if (existingUserId === undefined) {
        const now = new Date();
        await prisma.user.create({
          data: {
            id: userId,
            email: `webauthn-${userId}@example.com`,
            displayName: "WebAuthn Test User",
            status: "active",
            createdAt: now,
            updatedAt: now,
          },
        });
      }

      const method = MfaMethod.create(userId, "webauthn");
      await prisma.mfaMethod.create({
        data: MfaMethodMapper.toRow(method),
      });

      return { userId, mfaMethodId: method.id };
    }

    webAuthnCredentialRepositoryContract(
      () => new PrismaWebAuthnCredentialRepository(prisma),
      setupOwner,
    );

    it("rejects a cloned authenticator replaying an older sign counter", async () => {
      const repo = new PrismaWebAuthnCredentialRepository(prisma);
      const owner = await setupOwner();
      const cred = WebAuthnCredential.create({
        userId: owner.userId,
        mfaMethodId: owner.mfaMethodId,
        credentialId: `cred-replay-${owner.mfaMethodId}`,
        publicKey: "pub-key",
        signCounter: 10,
        attestationType: "none",
      });

      await repo.save(cred);
      await expect(repo.save(cred.updateSignCounter(4))).rejects.toThrow(ConflictError);

      const persisted = await repo.findByCredentialId(cred.credentialId);
      expect(persisted?.signCounter).toBe(10);
    });
  },
);
