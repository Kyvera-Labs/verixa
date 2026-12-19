import {
  WebAuthnChallenge,
  type UserId,
  type WebAuthnCeremonyType,
  type WebAuthnChallengeId,
  type WebAuthnChallengeRepository,
} from "@verixa/mfa";
import type { Redis } from "ioredis";

export interface RedisWebAuthnChallengeRepositoryOptions {
  readonly keyPrefix?: string | undefined;
  /** Extra lifetime after `expiresAt`, so the use case can report an expired challenge. */
  readonly expiryGraceMs?: number | undefined;
}

const DEFAULT_KEY_PREFIX = "mfa:webauthn:challenge:";
const DEFAULT_EXPIRY_GRACE_MS = 60_000;

const CONSUME_CHALLENGE_LUA = `
local raw = redis.call("GET", KEYS[1])
if not raw then
  return 0
end
local challenge = cjson.decode(raw)
if challenge.used then
  return 0
end
challenge.used = true
redis.call("SET", KEYS[1], cjson.encode(challenge), "KEEPTTL")
return 1
`;

interface StoredWebAuthnChallenge {
  readonly id: string;
  readonly userId: string;
  readonly challenge: string;
  readonly ceremonyType: WebAuthnCeremonyType;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly used: boolean;
}

function serialize(challenge: WebAuthnChallenge): string {
  const stored: StoredWebAuthnChallenge = {
    id: challenge.id,
    userId: challenge.userId,
    challenge: challenge.challenge,
    ceremonyType: challenge.ceremonyType,
    createdAt: challenge.createdAt.toISOString(),
    expiresAt: challenge.expiresAt.toISOString(),
    used: challenge.used,
  };
  return JSON.stringify(stored);
}

function deserialize(raw: string | null): WebAuthnChallenge | null {
  if (raw === null) return null;

  try {
    const stored = JSON.parse(raw) as StoredWebAuthnChallenge;
    if (
      typeof stored.id !== "string" ||
      typeof stored.userId !== "string" ||
      typeof stored.challenge !== "string" ||
      (stored.ceremonyType !== "registration" && stored.ceremonyType !== "authentication") ||
      typeof stored.createdAt !== "string" ||
      typeof stored.expiresAt !== "string" ||
      typeof stored.used !== "boolean"
    ) {
      return null;
    }

    return WebAuthnChallenge.reconstitute({
      id: stored.id as WebAuthnChallengeId,
      userId: stored.userId as UserId,
      challenge: stored.challenge,
      ceremonyType: stored.ceremonyType,
      createdAt: new Date(stored.createdAt),
      expiresAt: new Date(stored.expiresAt),
      used: stored.used,
    });
  } catch {
    return null;
  }
}

/**
 * Redis-backed WebAuthn challenge store with atomic single-use consumption.
 *
 * Challenges are short lived, so Redis expiry is a better fit than a database table: failed and
 * abandoned ceremonies disappear without a cleanup job while every API instance still sees the
 * same pending challenge.
 */
export class RedisWebAuthnChallengeRepository implements WebAuthnChallengeRepository {
  private readonly keyPrefix: string;
  private readonly expiryGraceMs: number;

  constructor(
    private readonly redis: Redis,
    options: RedisWebAuthnChallengeRepositoryOptions = {},
  ) {
    this.keyPrefix = options.keyPrefix ?? DEFAULT_KEY_PREFIX;
    this.expiryGraceMs = options.expiryGraceMs ?? DEFAULT_EXPIRY_GRACE_MS;
  }

  async save(challenge: WebAuthnChallenge): Promise<void> {
    const ttlMs = Math.max(
      1,
      challenge.expiresAt.getTime() - Date.now() + Math.max(0, this.expiryGraceMs),
    );
    await this.redis.set(this.keyFor(challenge.challenge), serialize(challenge), "PX", ttlMs);
  }

  async findByChallenge(challenge: string): Promise<WebAuthnChallenge | null> {
    return deserialize(await this.redis.get(this.keyFor(challenge)));
  }

  async consume(challenge: string): Promise<boolean> {
    const result = await this.redis.eval(CONSUME_CHALLENGE_LUA, 1, this.keyFor(challenge));
    return Number(result) === 1;
  }

  private keyFor(challenge: string): string {
    return `${this.keyPrefix}${challenge}`;
  }
}
