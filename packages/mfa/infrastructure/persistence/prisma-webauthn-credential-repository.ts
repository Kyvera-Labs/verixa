import type { PrismaClient } from "@verixa/database";
import { ConflictError, type Id } from "@verixa/shared-kernel";

import type { WebAuthnCredentialRepository } from "../../application/ports/webauthn-credential-repository.js";
import type { MfaMethodId } from "../../domain/entities/mfa-method.js";
import type { WebAuthnCredential } from "../../domain/entities/webauthn-credential.js";

import { mapPrismaError } from "./error-mapper.js";
import { WebAuthnCredentialMapper } from "./webauthn-credential-mapper.js";

const ENTITY = "WebAuthnCredential";

export class PrismaWebAuthnCredentialRepository implements WebAuthnCredentialRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findByCredentialId(credentialId: string): Promise<WebAuthnCredential | null> {
    try {
      const row = await this.prisma.webAuthnCredential.findUnique({
        where: { credentialId },
      });
      return row ? WebAuthnCredentialMapper.toDomain(row) : null;
    } catch (error) {
      mapPrismaError(error, ENTITY);
    }
  }

  async findByUserId(userId: Id<"UserId">): Promise<WebAuthnCredential[]> {
    try {
      const rows = await this.prisma.webAuthnCredential.findMany({
        where: { userId },
      });
      return rows.map((row) => WebAuthnCredentialMapper.toDomain(row));
    } catch (error) {
      mapPrismaError(error, ENTITY);
    }
  }

  async findByMfaMethodId(mfaMethodId: MfaMethodId): Promise<WebAuthnCredential | null> {
    try {
      const row = await this.prisma.webAuthnCredential.findUnique({
        where: { mfaMethodId },
      });
      return row ? WebAuthnCredentialMapper.toDomain(row) : null;
    } catch (error) {
      mapPrismaError(error, ENTITY);
    }
  }

  async save(credential: WebAuthnCredential): Promise<void> {
    try {
      const data = WebAuthnCredentialMapper.toPersistence(credential);

      // Atomic counter-regression guard: only update an existing row when the
      // incoming signCounter is >= the persisted signCounter. A cloned
      // authenticator replaying an older counter leaves count === 0.
      const updated = await this.prisma.webAuthnCredential.updateMany({
        where: {
          id: credential.id,
          signCounter: { lte: credential.signCounter },
        },
        data: {
          publicKey: data.publicKey,
          signCounter: data.signCounter,
          transports: data.transports,
          attestationType: data.attestationType,
          aaguid: data.aaguid,
          deviceName: data.deviceName,
          lastUsedAt: data.lastUsedAt,
        },
      });

      if (updated.count > 0) {
        return;
      }

      const existing = await this.prisma.webAuthnCredential.findUnique({
        where: { id: credential.id },
        select: { id: true, signCounter: true },
      });

      if (existing !== null) {
        throw new ConflictError(
          `Sign counter regression detected for WebAuthnCredential ${credential.id}: ` +
            `persisted ${existing.signCounter} > incoming ${credential.signCounter}.`,
        );
      }

      await this.prisma.webAuthnCredential.create({ data });
    } catch (error) {
      if (error instanceof ConflictError) {
        throw error;
      }
      mapPrismaError(error, ENTITY);
    }
  }
}
