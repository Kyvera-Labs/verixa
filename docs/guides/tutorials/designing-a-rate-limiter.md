# Designing a Rate Limiter & Abuse Prevention Layer

How Verixa's `@verixa/rate-limiting` package turns a pure token-bucket domain model into an atomic, distributed, layered defense against credential stuffing, scraping, and botnets.

## Why a dedicated bounded context

Rate limiting is often bolted onto an HTTP framework as an ad-hoc middleware map. That breaks down in two places:

1. **Multi-instance drift**: An in-memory counter per API pod multiplies effective limits by the number of pods and resets on deploy.
2. **Mixed concerns**: HTTP header extraction, Redis Lua atomicity, allowlist CIDR matching, CAPTCHA escalation, and forensic audit logging change for different reasons.

`@verixa/rate-limiting` isolates these behind a curated root (`packages/rate-limiting/index.ts`) enforced by ESLint's `no-restricted-imports` rule in `eslint.config.mjs`. Consumers import from `@verixa/rate-limiting` rather than deep internal paths.

## 1. The Token-Bucket Algorithm (`TokenBucket`)

- **Implementation**: `packages/rate-limiting/domain/token-bucket.ts`
- **Tests**: `packages/rate-limiting/domain/token-bucket.spec.ts`

Why token bucket over fixed-window counters? Fixed windows suffer from a **2x boundary burst** (sending `N` requests at `00:59` and `N` more at `01:00`). A token bucket refills continuously at `refillRate` up to `capacity` using an injected `Clock`, allowing legitimate short bursts while bounding sustained throughput.

## 2. Distributed Consistency via Redis + Lua

- **Implementation**: `packages/rate-limiting/infrastructure/redis-bucket-store.ts` and `packages/rate-limiting/infrastructure/lua/consume-bucket.lua`
- **Tests**: `packages/rate-limiting/infrastructure/redis-bucket-store.spec.ts`

Reading a bucket count in Node, computing the refill, and writing it back creates a **read-modify-write race** under concurrent requests. Executing `CONSUME_BUCKET_LUA` inside Redis makes refill, deduction, and TTL expiration a single atomic step across all API instances.

## 3. Layered IP, Account, Allowlist, CAPTCHA, and Anomaly Defense

A single limiter cannot stop both credential spraying (one IP, many accounts) and distributed credential stuffing (many IPs, one account):

- **Route policy registry**: `packages/rate-limiting/application/rate-limit-policy.ts` (`rate-limit-policy.spec.ts`) defines per-route quotas (`DEFAULT_ROUTE_POLICIES`, `RateLimitPolicyRegistry`).
- **IP & account strategies**: `packages/rate-limiting/application/strategies/ip-strategy.ts` (`ip-strategy.spec.ts`), `account-strategy.ts` (`account-strategy.spec.ts`), and `composite-strategy.ts` (`composite-strategy.spec.ts`) compose IP and account limits so neither vector bypasses protection.
- **CIDR allowlisting**: `packages/rate-limiting/application/allowlist.ts` (`allowlist.spec.ts`) supports explicit IPv4/IPv6 CIDR exemptions with bypass telemetry (`AllowlistBypassEvent`).
- **CAPTCHA escalation**: `packages/rate-limiting/application/captcha-trigger-policy.ts` (`captcha-trigger-policy.spec.ts`) and `CaptchaVerifier` adapters (`noop-captcha-verifier.ts`, `http-captcha-verifier.ts`) challenge suspicious traffic before hard lockouts.
- **Heuristic anomaly detectors**: `packages/rate-limiting/application/anomaly/impossible-travel-detector.ts` (`impossible-travel-detector.spec.ts`) and `volume-anomaly-detector.ts` (`volume-anomaly-detector.spec.ts`) emit advisory flags (`impossible_travel`, `volume_spike`).

## 4. Durable Abuse Audit Trail (`AbuseAuditEmitter`)

- **Implementation**: `packages/rate-limiting/application/abuse-audit-emitter.ts`
- **Tests**: `packages/rate-limiting/application/abuse-audit-emitter.spec.ts`

Application logs rotate and expire; forensic investigations need tamper-evident history. `AbuseAuditEmitter` maps `RateLimitExceeded`, `CaptchaChallengeIssued`, and `AnomalyFlagged` into Phase 10's ingestion port (`AuditRecorder` / `RecordAuditEvent`) with actor (IP/account), route, and detector metadata so abuse signals participate in the hash-chained audit log.
