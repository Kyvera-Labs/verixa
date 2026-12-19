# Threat Model: Rate Limiting & Anomaly Detection

This document outlines Verixa's abuse threat model, risk scoring, and heuristic anomaly detection mechanisms across authentication and public API surfaces.

---

## Threat Vectors & Defenses

| Threat Vector                            | Mechanism                                                                          | Primary Defense                                                    | Anomaly Signal                                            |
| ---------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------- |
| **Distributed Credential Stuffing**      | Large botnet testing stolen credentials against single or targeted accounts.       | Account-keyed limiting (`AccountRateLimitStrategy`).               | Volume spike detection (`VolumeAnomalyDetector`).         |
| **Credential Spraying**                  | Single IP cycling through dictionary passwords across thousands of accounts.       | IP-keyed limiting (`IpRateLimitStrategy`) with proxy verification. | Multi-account volume anomaly.                             |
| **Account Takeover / Session Hijacking** | Attacker using stolen session or credentials from a geographically distant region. | MFA + Session binding.                                             | Impossible travel heuristic (`ImpossibleTravelDetector`). |
| **Slow-Drip Scraping & Probing**         | Low-frequency automated requests staying just below fixed rate limits.             | Sliding window limits.                                             | Rolling baseline deviation (`VolumeAnomalyDetector`).     |

---

## Anomaly Detection Heuristics

### 1. Impossible Travel Heuristic (`ImpossibleTravelDetector`)

The impossible travel heuristic inspects consecutive logins for the same account:

1. Derives approximate geographic coordinates for the current and previous client IPs via `GeoIpResolver`.
2. Calculates the great-circle Haversine distance ($d$) between both coordinates.
3. Calculates implied travel speed ($v = \frac{d}{\Delta t}$).
4. If $v$ exceeds the maximum plausible speed for commercial passenger aviation (default: 900 km/h) across significant distances ($> 50$ km), an `impossible_travel` `AnomalyFlag` is raised.

#### Why Heuristics Over ML?

- **Auditability & Explainability**: In regulated identity and compliance infrastructure, security teams must explain exactly why an event was flagged. A mathematical distance-over-time calculation is completely auditable and deterministic, unlike opaque statistical or deep learning models.
- **Zero Heavy Infrastructure Dependency**: Requires no vector databases, feature stores, or training pipelines; runs in-process with minimal memory footprint.
- **Advisory Posture**: The detector is advisory only. Geolocation data can occasionally shift due to VPN connections, mobile carrier roaming, or corporate proxy gateways. Flagging raises telemetry, triggers CAPTCHA/MFA prompts, or notifies security teams without causing false-positive account lockouts.

---

### 2. Volume Anomaly Detection (`VolumeAnomalyDetector`)

Fixed rate limits define absolute ceilings (e.g. 100 req/min). However, malicious scrapers or compromised accounts often operate at low volumes that fly under global ceilings.

`VolumeAnomalyDetector` addresses this by maintaining a rolling baseline per subject:

- Computes a Simple Moving Average (SMA) across configurable historical time windows (e.g. past 5 windows of 1 minute each).
- Flags a `volume_spike` `AnomalyFlag` if the current window volume exceeds the baseline by more than `thresholdMultiplier` (default: 3.0x).
- Enforces a minimum baseline floor (`minBaselineThreshold`) to eliminate cold-start false positives for low-traffic accounts.
- Distinguishes organic gradual growth (smooth baseline adjustments) from sudden automated bursts.

---

## STRIDE Threat Model & Mitigations

| STRIDE                          | Threat                                                   | Attack Pattern                                                                     | Mitigation & Mapping                                                                                                                                                                                                               |
| ------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Spoofing**                    | `X-Forwarded-For` header spoofing to evade IP limits     | Attacker rotates forged forwarding headers from one client IP                      | Trusted-proxy-aware `extractClientIp` in `IpRateLimitStrategy` (#304, Phase 15)                                                                                                                                                    |
| **Spoofing / Credential Abuse** | Credential stuffing & brute force                        | Distributed botnet or single-IP password spraying against login/reset endpoints    | Layered `CompositeRateLimitStrategy` (IP + normalized account key) + `CaptchaTriggerPolicy` (#304, #313)                                                                                                                           |
| **Information Disclosure**      | Account enumeration via rate-limit or timing differences | Comparing whether an account-keyed bucket trips or measuring response latency      | Uniform denial responses (`RateLimitDenialReason`) and constant-shape auth errors (`docs/security/authentication-flows.md`); residual timing differences on external CAPTCHA/GeoIP calls are **accepted risk** bounded by timeouts |
| **Tampering / Bypass**          | Allowlist or CAPTCHA replay/bypass                       | Reusing CAPTCHA tokens, malformed IPs, or overly broad allowlist ranges            | Strict CIDR parsing (`matchIpv4Cidr`/`matchIpv6Cidr` in `RateLimitAllowlist`), single-use `CaptchaVerifier` checks, and `AllowlistBypassEvent` telemetry (#313)                                                                    |
| **Denial of Service**           | Distributed botnets & Redis read-modify-write race       | Concurrent bursts exhausting uncoordinated in-memory counters or Redis round-trips | Atomic `CONSUME_BUCKET_LUA` execution in `RedisBucketStore` (#304)                                                                                                                                                                 |
| **Repudiation**                 | Abuse signals lost when application logs rotate          | Attacker denies automated probing after pino log retention expires                 | `AbuseAuditEmitter` emits `RateLimitExceeded`, `CaptchaChallengeIssued`, and `AnomalyFlagged` into Phase 10's hash-chained audit log (#316)                                                                                        |

### Design Trade-Offs (Why, Not Just What)

- **Why durable audit events over pino logs alone (#316)**: Transient stdout/pino logs rotate and are not hash-chained. Routing abuse signals through `AbuseAuditEmitter` into Phase 10's `RecordAuditEvent` port preserves a tamper-evident forensic record alongside authentication events without coupling `@verixa/rate-limiting` to Prisma.
- **Why Redis + Lua over per-pod in-memory buckets**: Per-pod `InMemoryRateLimiter` state multiplies allowed burst capacity by the replica count and resets on every deploy. Atomic Lua execution (`consume-bucket.lua`) was chosen over Redis `GET`/`SET` pipelines to eliminate race conditions under concurrent bursts.
- **Why `CompositeRateLimitStrategy` over IP-only limiting**: IP-only limiting fails against distributed botnets (many IPs targeting one account), while account-only limiting fails against credential spraying (one IP targeting thousands of accounts). Composing both closes both attack patterns.
