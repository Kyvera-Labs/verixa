# Threat Model: Multi-Factor Authentication (MFA) Flows

STRIDE-based threat model for `packages/mfa`: factor enrollment (TOTP, backup codes, and WebAuthn/passkeys), challenge verification, enforcement gating, step-up re-authentication, and administrative account recovery.

Companion to:

- [`docs/security/authentication-flows.md`](./authentication-flows.md) (primary credential verification and password guessing threats)
- [`docs/security/threat-model-sessions.md`](./threat-model-sessions.md) (Issue 098 — what happens to access and refresh tokens once MFA gates session issuance)
- [`docs/security/mfa-design.md`](./mfa-design.md) (architecture of `packages/mfa`)

Implementation referenced throughout:
`packages/mfa/domain/entities/mfa-method.ts`,
`packages/mfa/domain/entities/mfa-challenge.ts`,
`packages/mfa/domain/entities/webauthn-challenge.ts`,
`packages/mfa/domain/entities/webauthn-credential.ts`,
`packages/mfa/domain/events/webauthn-clone-suspected.ts`,
`packages/mfa/domain/services/rfc-totp-algorithm.ts`,
`packages/mfa/domain/services/backup-code-set.ts`,
`packages/mfa/domain/services/mfa-enforcement-policy.ts`,
`packages/mfa/domain/value-objects/step-up-assertion.ts`,
`packages/mfa/infrastructure/crypto/encryption.ts`,
`packages/mfa/infrastructure/webauthn/*`,
`packages/mfa/application/use-cases/*`.

---

## Phishing Resistance: Why MFA Factors Are Not Interchangeable

The single biggest practical security boundary inside `packages/mfa` is **phishing resistance**, and it separates WebAuthn from TOTP and backup codes structurally rather than by degree:

| Factor                                             | Shared Secret on Server?    | Survives Real-Time Phishing Proxy (AiTM)?                                                               | Replay Defense                                           | Primary Failure Mode                                   |
| -------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------ |
| **TOTP** (`Rfc6238TotpAlgorithm`)                  | Yes (AES-256-GCM encrypted) | **No** — a reverse-proxy phishing site relays the 6-digit code live                                     | Monotonic `lastUsedStep` + ±1 step window                | Real-time phishing relay, DB + KMS compromise          |
| **Backup codes** (`BackupCodeSet`)                 | No (hashed at rest)         | **No** — a phishing site relays a code just like a password                                             | Permanent single-use consumption                         | Phishing relay, insecure user storage of printed codes |
| **WebAuthn / Passkey** (`VerifyWebAuthnAssertion`) | No (public key only)        | **Yes** — browser binds `clientDataJSON.origin` and `rpIdHash` cryptographically to the true TLS origin | Single-use 32-byte challenge + `signCounter` clone check | Lost authenticator without backup, device compromise   |

Why this distinction is explicit in the domain model: `MfaEnforcementPolicy` (`packages/mfa/domain/services/mfa-enforcement-policy.ts`) separates the **enforcement level** (`required | optional | disabled`) from the **allowed method types** (`totp | webauthn | backup_codes`) across `user > role > organization > global default`. An organization can require MFA globally while restricting privileged admin roles to `["webauthn"]` alone — closing the Adversary-in-the-Middle (AiTM) phishing gap for high-value principals without forcing hardware keys onto every standard account.

---

## Trust Boundaries & Assets

1. **Primary-to-second-factor handoff (`MfaChallenge`)**: bridges verified primary credentials (Phase 04) to session issuance (Phase 05). A user who passes password authentication holds only a short-lived pending `MfaChallenge`, never an access or refresh token (`docs/security/threat-model-sessions.md`).
2. **Stored TOTP seeds (`MFA_ENCRYPTION_KEY`)**: shared secrets encrypted at rest via AES-256-GCM (`packages/mfa/infrastructure/crypto/encryption.ts`). Anyone holding both database read access and `MFA_ENCRYPTION_KEY` can forge future TOTP codes indefinitely.
3. **Backup code hashes (`BackupCodeSet`)**: one-way hashed recovery secrets returned in plaintext exactly once at generation time (`GenerateBackupCodes`).
4. **WebAuthn ceremonies (`WebAuthnChallenge`, `WebAuthnCredential`)**: single-use 32-byte random challenges bound to `userId` and `ceremonyType` (`registration | authentication`), verified against `expectedOrigin`, `expectedRpId`, and a stored COSE public key + `signCounter`.
5. **Step-up window (`StepUpAssertion`)**: short-lived (default 5-minute) proof of fresh MFA verification stored separately from long-lived sessions (`StepUpAuthentication`).
6. **Administrative recovery (`RecoverMfaAccess`)**: the highest-risk bypass path — any weak recovery control invalidates every factor above it.

---

## STRIDE Analysis

### S — Spoofing (Impersonating a User's Second Factor)

#### S1. Real-time phishing relay (AiTM) against TOTP and backup codes

- **Threat.** An attacker hosts `verixa-login.attacker.example` as a transparent reverse proxy. The victim types their password and current 6-digit TOTP (or backup code); the proxy forwards both to Verixa within the 30-second window and receives a valid session (Phase 05).
- **Mitigation & accepted risk.**
  - **Accepted residual risk for TOTP and backup codes:** RFC 6238 TOTP and static backup codes are bearer codes with no origin binding; no server-side TOTP check can distinguish a user typing a code into the real site from a proxy forwarding it 200 ms later.
  - **Architectural mitigation (Issues 110–116):** High-risk roles and organizations enforce `allowedMethods: ["webauthn"]` via `MfaEnforcementPolicy` (`packages/mfa/domain/services/mfa-enforcement-policy.ts`). During `VerifyWebAuthnAssertion`, `WebAuthnAssertionVerifier` checks that `clientDataJSON.origin` equals `expectedOrigin` and `SHA-256(expectedRpId)` matches `authenticatorData.rpIdHash` (`packages/mfa/infrastructure/webauthn/assertion-verifier.ts`, `assertion-verifier.spec.ts`). A phishing domain cannot produce a valid signature for Verixa's origin.

#### S2. Cross-account method substitution during step-up or verification

- **Threat.** An authenticated attacker submits a `methodId` belonging to their own second account (whose TOTP code they know) while triggering a step-up action on a victim's session, or substitutes another user's `credentialId` during WebAuthn verification.
- **Mitigation.**
  - `StepUpAuthentication.verifyTotp` (`packages/mfa/application/use-cases/step-up-authentication.ts`) verifies `method.userId === userId && method.status === "active"` before delegating to `VerifyTotpChallenge`, explicitly rejecting foreign method IDs (`step-up-authentication.spec.ts`).
  - `VerifyWebAuthnAssertion` binds the single-use `WebAuthnChallenge` to `userId` and verifies credential ownership before accepting an assertion (`verify-webauthn-assertion.spec.ts`).

#### S3. Enrollment hijacking (activating an unconfirmed TOTP secret)

- **Threat.** An attacker triggers `EnrollTotp` and tries to authenticate using an unconfirmed method, or leaves stale pending methods behind after a failed setup.
- **Mitigation.** `EnrollTotp` persists methods in `"pending"` status; `VerifyTotpChallenge` rejects any method where `method.status !== "active"`. Only `ConfirmTotpEnrollment` transitions `"pending" -> "active"` after proving possession of a valid 6-digit code (`packages/mfa/application/use-cases/confirm-totp-enrollment.ts`, `confirm-totp-enrollment.spec.ts`).

#### S4. Cloned hardware or roaming WebAuthn authenticator

- **Threat.** An attacker extracts the private key from a compromised authenticator and uses a clone alongside the victim's original key.
- **Mitigation.** `VerifyWebAuthnAssertion` enforces monotonic `signCounter` progression when the authenticator supports counters (`signCounter > storedCounter`). A non-increasing counter fails verification and publishes a `WebAuthnCloneSuspected` domain event (`packages/mfa/domain/events/webauthn-clone-suspected.ts`, `verify-webauthn-assertion.spec.ts`) so incident response and audit logging can alert and lock the credential.
- **Accepted risk.** Synced passkeys (iCloud Keychain, Google Password Manager) report `signCounter === 0` by specification. When both stored and reported counters are `0`, clone detection via counters does not apply; Verixa accepts this trade-off in exchange for passkey usability and relies on phishing resistance and device-level OS biometrics instead.

---

### T — Tampering (Altering Stored Secrets, Challenges, or Assertions)

#### T1. Tampering with encrypted TOTP seeds at rest

- **Threat.** An attacker with database write access modifies the encrypted `secret` column to substitute a known TOTP seed or corrupt ciphertexts.
- **Mitigation.** `encrypt` / `decrypt` (`packages/mfa/infrastructure/crypto/encryption.ts`) uses AES-256-GCM (`iv || authTag || ciphertext`, 12-byte random IV, 16-byte authentication tag). Any bit-flip in the IV, tag, or ciphertext causes GCM tag verification in `decipher.final()` to throw rather than returning corrupted plaintext (`encryption.spec.ts`). Key material comes strictly from `MFA_ENCRYPTION_KEY` with a hard 32-byte length check and zero fallback default.

#### T2. Replaying a valid TOTP code, backup code, or WebAuthn challenge

- **Threat.** An attacker captures a valid TOTP code within its 30-second window (±1 step = up to 90 seconds total), a previously used backup code, or a signed WebAuthn assertion and replays it to open a second session or authorize a second sensitive action.
- **Mitigation.**
  - **TOTP replay:** `VerifyTotpChallenge` records the exact matched 30-second step via `MfaMethod.recordTotpUse(matchedStep, now)` (`packages/mfa/domain/entities/mfa-method.ts`, `verify-totp-challenge.spec.ts`). Reusing a code from the same or an earlier step fails immediately and counts as a failed attempt toward rate limiting and lockout.
  - **Backup code replay:** `ConsumeBackupCode` marks the matched code hash consumed permanently (`consume-backup-code.ts`, `consume-backup-code.spec.ts`).
  - **WebAuthn replay:** `WebAuthnChallenge` is single-use, bound to `ceremonyType` (`registration` vs. `authentication` — preventing cross-ceremony substitution), expires after 5 minutes by default, and is consumed on verification (`webauthn-challenge.ts`, `verify-webauthn-assertion.ts`).
  - **Login challenge replay:** `ConsumeMfaChallenge` consumes the `MfaChallenge` atomically so a single completed MFA check cannot mint multiple Phase 05 sessions (`consume-mfa-challenge.ts`, `consume-mfa-challenge.spec.ts`).

---

### R — Repudiation (Denying Enrollment, Step-Up, or Recovery Actions)

- **Threat.** An insider performs an unauthorized MFA recovery on a target user's account, or a user denies having completed a step-up action or triggered rate-limit lockouts.
- **Mitigation.**
  - `RecoverMfaAccess` always writes an `mfa.recovery.performed` audit entry recording `actorId`, `targetUserId`, `reason`, `methodsCleared`, and `sessionsRevoked` (`packages/mfa/application/use-cases/recover-mfa-access.ts`, `recover-mfa-access.spec.ts`).
  - `StepUpAuthentication` emits `mfa.step_up` with `userId` and `methodType` (`step-up-authentication.ts`).
  - `VerifyTotpChallenge` emits `mfa.rate_limit_exceeded` when rate limits trigger (`verify-totp-challenge.ts`).
  - Audit persistence and tamper-evident hash chaining live in `packages/audit` (see [`docs/security/audit-log-integrity.md`](./audit-log-integrity.md)) via the `AuditLogger` port (`packages/mfa/application/ports/audit-logger.ts`).

---

### I — Information Disclosure (Leaking MFA Secrets or Enumeration Signals)

#### I1. Leaking TOTP seeds or backup codes in storage, logs, or API responses

- **Threat.** Plaintext TOTP secrets or backup codes appear in database dumps, error traces, or repeated API reads.
- **Mitigation.**
  - TOTP secrets are encrypted at rest with AES-256-GCM (`packages/mfa/infrastructure/crypto/encryption.ts`) using per-call random IVs (preventing identical-secret correlation and catastrophic GCM keystream reuse).
  - `BackupCodeSet` stores only hashed codes; plaintext codes are returned once from `GenerateBackupCodes` and never retrievable again (`generate-backup-codes.ts`, `backup-code-set.spec.ts`).
  - `MFA_ENCRYPTION_KEY` has no default value and fails fast if absent or truncated, preventing silent encryption under a public placeholder key.

#### I2. Factor existence or timing oracle during verification

- **Threat.** Distinguishing invalid codes from non-existent methods or recovering backup-code hashes through comparison timing.
- **Mitigation.** `Rfc6238TotpAlgorithm` and `BackupCodeSet` perform constant-time comparisons (`crypto.timingSafeEqual`) so comparison latency does not leak prefix matches (`totp-algorithm.spec.ts`, `backup-code-set.spec.ts`). API-layer error normalization (Phase 12) collapses internal method-state errors before returning HTTP responses.

---

### D — Denial of Service (Brute-Forcing 6-Digit Codes or Locking Out Legitimate Users)

#### D1. Brute-forcing 6-digit TOTP codes (1 in 1,000,000 space; 3 in 1,000,000 with ±1 drift)

- **Threat.** Without throttling, an attacker with a stolen password could try thousands of 6-digit codes per 30-second step until one matches.
- **Mitigation.** Dual-layer throttling in `VerifyTotpChallenge` (`packages/mfa/application/use-cases/verify-totp-challenge.ts`):
  1. Per-method lockout on the `MfaMethod` entity (`recordFailedAttempt` / `isLockedAt`) persisted across application restarts (`mfa-method.spec.ts`).
  2. External `RateLimiter` (`action: "mfa"`, keyed by `method.userId`) throwing `RateLimitExceededError` and logging `mfa.rate_limit_exceeded`.
  - Successful verification resets failure counters cleanly.

#### D2. Deliberate lockout DoS against a victim's MFA method

- **Threat.** An attacker who has obtained the victim's password submits bogus TOTP codes repeatedly to lock out the victim's second factor.
- **Accepted risk & operational mitigation.** Requiring the victim's primary credential first prevents unauthenticated attackers from triggering MFA lockouts. Lockouts are time-bounded (not permanent), and users with a second enrolled factor (e.g., WebAuthn or backup codes) can still sign in while the TOTP method cools down.

---

### E — Elevation of Privilege (Bypassing MFA Enforcement, Step-Up, or Abusing Recovery)

#### E1. Bypassing `required` MFA policy when no factor is enrolled

- **Threat.** A newly provisioned user in an organization with `level: "required"` logs in with only a password and receives a full session because they have zero enrolled factors.
- **Mitigation.** `MfaEnforcementPolicy.resolve` (`packages/mfa/domain/services/mfa-enforcement-policy.ts`, `mfa-enforcement-policy.spec.ts`) computes `enrolledAllowedMethods` (intersecting enrolled methods with policy-permitted methods). When `level === "required"` and `enrolledAllowedMethods.length === 0`, it returns `requiresEnrollment: true` and `blocked: true`, forcing enrollment before Phase 05 session issuance. This also catches the subtler case where a user has TOTP enrolled, but an admin role policy narrows `allowedMethods` to `["webauthn"]`: `enrolledAllowedMethods` becomes empty, so the user is blocked until they enroll a WebAuthn key.

#### E2. Reusing a stale session to execute privileged actions without fresh MFA

- **Threat.** An attacker steals a valid 15-minute access token or 30-day refresh token (`docs/security/threat-model-sessions.md`) and immediately attempts to change passwords, rotate keys, or weaken security policies.
- **Mitigation.** Sensitive operations call `StepUpAuthentication.requireFresh(userId)` (`packages/mfa/application/use-cases/step-up-authentication.ts`, `step-up-authentication.spec.ts`), which requires a `StepUpAssertion` issued within the last 5 minutes (`DEFAULT_MAX_AGE_SECONDS = 300`). Stepping up delegates directly to `VerifyTotpChallenge` or `ConsumeBackupCode` so lockout, replay protection, and single-use guarantees remain identical to login, and never mints a new session.

#### E3. Social-engineering or self-service abuse of MFA recovery

- **Threat.** An attacker who hijacked a session calls MFA recovery to wipe the victim's factors, or persuades an unauthorized support account to reset MFA while leaving existing stolen sessions alive.
- **Mitigation.** `RecoverMfaAccess` (`packages/mfa/application/use-cases/recover-mfa-access.ts`, `recover-mfa-access.spec.ts`) enforces four invariants in order:
  1. **Never self-service:** rejects `actorId === targetUserId` unconditionally.
  2. **Explicit authorization gate:** requires `MfaRecoveryAuthorizer.canRecoverMfaAccess(actorId)` to return `true`.
  3. **Complete factor wipe:** deletes **every** method for the user — `"active"`, `"pending"`, and `"disabled"` — so an attacker cannot leave a pending method behind to activate later.
  4. **Full session revocation:** calls `SessionRevoker.revokeAllForUser(targetUserId)` (bridging directly to Phase 05's revocation boundary in [`docs/security/threat-model-sessions.md`](./threat-model-sessions.md)) because a lost or stolen device may still hold an active session. With zero methods left, a `required` policy forces fresh enrollment on the next login.

---

## Summary Matrix: STRIDE to Mitigations

| Category            | Specific Threat                                      | Primary Mitigation (Code & Tests)                                                                                        | Status                                                               |
| ------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| **Spoofing**        | Real-time phishing proxy (AiTM)                      | `MfaEnforcementPolicy` (`allowedMethods: ["webauthn"]`) + origin/RP-ID bound `WebAuthnAssertionVerifier`                 | Mitigated for WebAuthn; accepted risk for TOTP/backup codes          |
| **Spoofing**        | Cross-account method/credential substitution         | Ownership checks in `StepUpAuthentication.verifyTotp` & `VerifyWebAuthnAssertion`                                        | Mitigated & tested                                                   |
| **Spoofing**        | Cloned WebAuthn authenticator                        | Monotonic `signCounter` check + `WebAuthnCloneSuspected` event (`verify-webauthn-assertion.ts`)                          | Mitigated (counter > 0); accepted risk for counter-0 synced passkeys |
| **Tampering**       | Ciphertext modification of TOTP seeds                | AES-256-GCM authenticated encryption (`encryption.ts`, `encryption.spec.ts`)                                             | Mitigated & tested                                                   |
| **Tampering**       | Replay of TOTP, backup code, challenge, or assertion | `lastUsedStep` (`mfa-method.ts`), single-use `ConsumeBackupCode`, single-use `WebAuthnChallenge` & `ConsumeMfaChallenge` | Mitigated & tested                                                   |
| **Repudiation**     | Unattributed recovery, step-up, or throttling        | `AuditLogger` events (`mfa.recovery.performed`, `mfa.step_up`, `mfa.rate_limit_exceeded`)                                | Mitigated & tested                                                   |
| **Info Disclosure** | Plaintext MFA secrets in DB or logs                  | AES-256-GCM for TOTP, one-way hashed `BackupCodeSet`, no fallback `MFA_ENCRYPTION_KEY`, timing-safe checks               | Mitigated & tested                                                   |
| **DoS**             | Brute-force guessing of 6-digit TOTP                 | `MfaMethod` lockout + `RateLimiter` (`verify-totp-challenge.ts`)                                                         | Mitigated & tested                                                   |
| **Elevation**       | Bypassing `required` policy with 0 permitted factors | `MfaEnforcementPolicy.resolve` (`requiresEnrollment` & `blocked`)                                                        | Mitigated & tested                                                   |
| **Elevation**       | Stale stolen session performing privileged ops       | 5-minute `StepUpAssertion` via `StepUpAuthentication.requireFresh`                                                       | Mitigated & tested                                                   |
| **Elevation**       | Self-service or unauthorized recovery abuse          | Non-self-service check, `MfaRecoveryAuthorizer`, full method wipe, `SessionRevoker.revokeAllForUser`                     | Mitigated & tested                                                   |
