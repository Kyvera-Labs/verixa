import {
  WebAuthnCredential,
  type MfaMethodId,
  type UserId,
  type WebAuthnCredentialId,
  type WebAuthnCredentialProps,
  type WebAuthnCredentialRepository,
} from "@verixa/mfa";
import type { Redis } from "ioredis";

export interface RedisWebAuthnCredentialRepositoryOptions {
  readonly keyPrefix?: string | undefined;
}

type AuthenticatorTransport = WebAuthnCredentialProps["transports"][number];

const DEFAULT_KEY_PREFIX = "mfa:webauthn:";

interface StoredWebAuthnCredential {
  readonly id: string;
  readonly credentialId: string;
  readonly userId: string;
  readonly mfaMethodId: string;
  readonly publicKey: string;
  readonly signCounter: number;
  readonly transports: readonly string[];
  readonly attestationType: string;
  readonly aaguid?: string | undefined;
  readonly deviceName?: string | undefined;
  readonly createdAt: string;
  readonly lastUsedAt?: string | undefined;
}

function serialize(credential: WebAuthnCredential): string {
  const stored: StoredWebAuthnCredential = {
    id: credential.id,
    credentialId: credential.credentialId,
    userId: credential.userId,
    mfaMethodId: credential.mfaMethodId,
    publicKey: credential.publicKey,
    signCounter: credential.signCounter,
    transports: [...credential.transports],
    attestationType: credential.attestationType,
    ...(credential.aaguid === undefined ? {} : { aaguid: credential.aaguid }),
    ...(credential.deviceName === undefined ? {} : { deviceName: credential.deviceName }),
    createdAt: credential.createdAt.toISOString(),
    ...(credential.lastUsedAt === undefined
      ? {}
      : { lastUsedAt: credential.lastUsedAt.toISOString() }),
  };
  return JSON.stringify(stored);
}

function deserialize(raw: string | null): WebAuthnCredential | null {
  if (raw === null) return null;

  try {
    const stored = JSON.parse(raw) as StoredWebAuthnCredential;
    if (
      typeof stored.id !== "string" ||
      typeof stored.credentialId !== "string" ||
      typeof stored.userId !== "string" ||
      typeof stored.mfaMethodId !== "string" ||
      typeof stored.publicKey !== "string" ||
      typeof stored.signCounter !== "number" ||
      !Array.isArray(stored.transports) ||
      typeof stored.attestationType !== "string" ||
      typeof stored.createdAt !== "string"
    ) {
      return null;
    }

    return WebAuthnCredential.reconstitute({
      id: stored.id as WebAuthnCredentialId,
      credentialId: stored.credentialId,
      userId: stored.userId as UserId,
      mfaMethodId: stored.mfaMethodId as MfaMethodId,
      publicKey: stored.publicKey,
      signCounter: stored.signCounter,
      transports: stored.transports as readonly AuthenticatorTransport[],
      attestationType: stored.attestationType,
      ...(typeof stored.aaguid === "string" ? { aaguid: stored.aaguid } : {}),
      ...(typeof stored.deviceName === "string" ? { deviceName: stored.deviceName } : {}),
      createdAt: new Date(stored.createdAt),
      ...(typeof stored.lastUsedAt === "string" ? { lastUsedAt: new Date(stored.lastUsedAt) } : {}),
    });
  } catch {
    return null;
  }
}

/**
 * Redis-backed WebAuthn credential repository shared by every API instance.
 *
 * The production Compose stack persists Redis with AOF, so these records survive restarts while
 * avoiding a second copy of the data in process memory. A credential is indexed by credential id,
 * user id, and MFA method id because the WebAuthn use cases look it up by all three.
 */
export class RedisWebAuthnCredentialRepository implements WebAuthnCredentialRepository {
  private readonly keyPrefix: string;

  constructor(
    private readonly redis: Redis,
    options: RedisWebAuthnCredentialRepositoryOptions = {},
  ) {
    this.keyPrefix = options.keyPrefix ?? DEFAULT_KEY_PREFIX;
  }

  async save(credential: WebAuthnCredential): Promise<void> {
    const existing = await this.findByCredentialId(credential.credentialId);
    const transaction = this.redis.multi();

    transaction.set(this.credentialKey(credential.credentialId), serialize(credential));
    transaction.sadd(this.userKey(credential.userId), credential.credentialId);
    transaction.set(this.methodKey(credential.mfaMethodId), credential.credentialId);

    if (existing !== null && existing.userId !== credential.userId) {
      transaction.srem(this.userKey(existing.userId), credential.credentialId);
    }
    if (existing !== null && existing.mfaMethodId !== credential.mfaMethodId) {
      transaction.del(this.methodKey(existing.mfaMethodId));
    }

    const results = await transaction.exec();
    if (results === null) {
      throw new Error("Redis transaction for WebAuthn credential was aborted.");
    }
    const failure = results.find(([error]) => error !== null)?.[0];
    if (failure !== undefined && failure !== null) {
      throw failure;
    }
  }

  async findByCredentialId(credentialId: string): Promise<WebAuthnCredential | null> {
    return deserialize(await this.redis.get(this.credentialKey(credentialId)));
  }

  async findByUserId(userId: UserId): Promise<WebAuthnCredential[]> {
    const credentialIds = await this.redis.smembers(this.userKey(userId));
    if (credentialIds.length === 0) return [];

    const rows = await this.redis.mget(
      credentialIds.map((credentialId) => this.credentialKey(credentialId)),
    );
    return rows
      .map(deserialize)
      .filter((credential): credential is WebAuthnCredential => credential !== null)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
  }

  async findByMfaMethodId(mfaMethodId: MfaMethodId): Promise<WebAuthnCredential | null> {
    const credentialId = await this.redis.get(this.methodKey(mfaMethodId));
    return credentialId === null ? null : this.findByCredentialId(credentialId);
  }

  private credentialKey(credentialId: string): string {
    return `${this.keyPrefix}credential:${credentialId}`;
  }

  private userKey(userId: string): string {
    return `${this.keyPrefix}user:${userId}`;
  }

  private methodKey(mfaMethodId: string): string {
    return `${this.keyPrefix}method:${mfaMethodId}`;
  }
}
