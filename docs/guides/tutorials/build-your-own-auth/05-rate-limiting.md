# Module 5: Rate Limiting from Scratch (Series Capstone)

Every mechanism built in Modules 1–4 — password verification, session/token issuance, MFA challenges, and authorization checks — has a corresponding brute-force or resource-exhaustion surface. Rate limiting is not a standalone feature bolted on at the edge; it is the generic abuse-prevention layer that protects every earlier module.

> **Algorithm deep-dive:** This capstone focuses on _which_ rate-limiting strategy protects _which_ authentication surface and _why_. For the token-bucket algorithm, Redis Lua atomicity, and implementation walkthrough, see Issue 300's deep-dive tutorial (`designing-a-rate-limiter.md`, tracked in `#318`) and [`docs/guides/rate-limiting.md`](../../rate-limiting.md).

## Why one rate limit is never enough

A single global "N requests per minute per IP" rule fails in two opposite ways:

1. **Too strict for shared networks**: A university, corporate NAT, or mobile carrier puts thousands of legitimate users behind one IP address.
2. **Too loose for distributed attackers**: A botnet with 10,000 IPs can send 1 request per minute per IP against a single target account and never trip an IP-only limit.

That is why `packages/rate-limiting` separates **how capacity is tracked** (token bucket) from **what key is throttled** (Issues 285–287: IP, Account, and Composite strategies).

## Mapping strategies (Issues 285–287) to prior modules

Each strategy in `packages/rate-limiting/application/strategies/` exists to defend a specific attack surface introduced in Modules 1–4:

### 1. IP Strategy (Issue 285)

- **Implementation:** [`ip-strategy.ts`](../../../../packages/rate-limiting/application/strategies/ip-strategy.ts)
- **Prior module protected:** **Module 1 (Passwords)** and **Module 2 (Sessions/Tokens)**
- **Attack surface & rationale:** Protects unauthenticated endpoints (`POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`) before any trusted account identity exists. Stops single-source credential stuffing, account-creation spam, and anonymous token-endpoint flooding.

### 2. Account Strategy (Issue 286)

- **Implementation:** [`account-strategy.ts`](../../../../packages/rate-limiting/application/strategies/account-strategy.ts)
- **Prior module protected:** **Module 1 (Passwords)**, **Module 2 (Sessions/Tokens)**, and **Module 3 (MFA)**
- **Attack surface & rationale:** Protects per-identity surfaces regardless of source IP. Stops distributed password brute force across rotating IPs, refresh-token replay/rotation abuse, and **MFA code guessing** (a 6-digit TOTP has only $10^6$ combinations, so IP-only limits cannot stop a botnet from exhausting the keyspace).

### 3. Composite Strategy (Issue 287)

- **Implementation:** [`composite-strategy.ts`](../../../../packages/rate-limiting/application/strategies/composite-strategy.ts)
- **Prior module protected:** **Module 4 (Authorization)** and high-value auth endpoints
- **Attack surface & rationale:** Keys on `(ip, account)` or `(ip, route)` together. Protects RBAC/ABAC-guarded endpoints (`/admin/*`, `/audit/*`) and login flows from both vertical attacks (one account from many IPs) and horizontal attacks (many accounts from one IP), without letting a single attacker on a shared NAT lock out innocent users.

## Design judgement: layered strategies over IP-only throttling

We rejected using a single IP-based rate limiter at the reverse proxy for all endpoints because:

- **MFA and password-reset endpoints** have small secret spaces (6-digit OTPs or single-user tokens) where an attacker with even a modest IP pool can brute-force a specific account unless throttled **per account**.
- **Authenticated API endpoints** (Module 4) already have a verified `actorId` from the session/JWT, making per-account and composite limits accurate without penalizing shared-IP tenants.
- **Unauthenticated endpoints** cannot trust an `email` or `accountId` field alone without risking account-lockout DoS (an attacker deliberately locking out a victim's email), so IP and composite limits must absorb the first wave.

## Threat model and operational tuning

For the full threat model, fail-open vs. fail-closed tradeoffs, and Redis key design, see:

- [Rate Limiting Threat Model](../../../security/threat-model-rate-limiting.md)
- [Rate Limiting Guide](../../rate-limiting.md)
- Designing a Rate Limiter (`designing-a-rate-limiter.md`, Issue 300 / `#318`)
