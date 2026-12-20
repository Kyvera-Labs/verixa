# Build Multi-Factor Authentication (MFA) From Scratch

This walkthrough traces how Verixa's `packages/mfa` implements Multi-Factor Authentication end to end — covering **TOTP**, **backup codes**, **WebAuthn/passkeys**, **policy enforcement**, **step-up re-authentication**, and **administrative recovery** — and explains _why_ each boundary exists rather than just what each function does.

For the full STRIDE analysis and cross-reference to Phase 05 session issuance, read [`docs/security/threat-model-mfa.md`](../../security/threat-model-mfa.md) alongside [`docs/security/threat-model-sessions.md`](../../security/threat-model-sessions.md).

---

## 1. Why MFA Is a Separate Bounded Context

A common mistake in authentication codebases is tacking an `mfaSecret` column onto the `users` table and checking a 6-digit code inside the password-login controller. That shortcut breaks down as soon as you need:

- Multiple active factors per user (e.g., a hardware WebAuthn key plus backup codes)
- Pending-versus-active enrollment states (so an abandoned QR-code scan never locks a user out)
- Per-method replay state (`lastUsedStep`), failure counters, and WebAuthn signature counters (`signCounter`)
- Step-up verification on an already-authenticated session without re-running password login

In Verixa, `packages/mfa` owns these invariants behind a curated public entrypoint (`packages/mfa/index.ts`), talking to persistence, sessions, and audit logs strictly through ports (`packages/mfa/application/ports/*`).

---

## 2. Factor 1: TOTP Enrollment, Confirmation, and Replay-Safe Verification

### Generating and encrypting the seed (`TotpSecret`, `EnrollTotp`)

TOTP (RFC 6238) relies on a shared secret between Verixa and the user's authenticator app. Unlike a password — which can be one-way hashed because the server only compares hashes — the server **must** compute `HMAC-SHA1(secret, timeStep)` on every login. That means the secret must be recoverable at runtime, so we protect it with **authenticated encryption at rest** rather than hashing:

- `TotpSecret` (`packages/mfa/domain/value-objects/totp-secret.ts`, tested in `totp-secret.spec.ts`) generates cryptographically random Base32 secrets (`packages/mfa/domain/services/base32.ts`) and formats `otpauth://` provisioning URIs.
- `encrypt` / `decrypt` (`packages/mfa/infrastructure/crypto/encryption.ts`, tested in `encryption.spec.ts`) encrypts secrets using **AES-256-GCM** with a fresh 12-byte random IV per call and a 16-byte authentication tag (`iv || authTag || ciphertext`), using `MFA_ENCRYPTION_KEY` (exactly 32 decoded bytes, with no fallback default).
- `EnrollTotp` (`packages/mfa/application/use-cases/enroll-totp.ts`, tested in `enroll-totp.spec.ts`) stores the new `MfaMethod` (`packages/mfa/domain/entities/mfa-method.ts`) in `"pending"` status.

### Why enrollment is two steps (`ConfirmTotpEnrollment`)

If a user scans a QR code and closes the tab before saving it in their authenticator app, activating the method immediately would lock them out of their own account. `ConfirmTotpEnrollment` (`packages/mfa/application/use-cases/confirm-totp-enrollment.ts`, tested in `confirm-totp-enrollment.spec.ts`) requires the user to submit one valid 6-digit code before transitioning the `MfaMethod` from `"pending"` to `"active"`. Until that transition succeeds, `VerifyTotpChallenge` refuses to accept the method.

### Verification, clock drift, and replay protection (`VerifyTotpChallenge`)

`Rfc6238TotpAlgorithm` (`packages/mfa/domain/services/rfc-totp-algorithm.ts`, tested in `totp-algorithm.spec.ts`) verifies 6-digit codes with a `±1` 30-second step tolerance so minor phone-clock drift does not break logins.

Accepting `±1` step creates a 90-second window where the same 6-digit code is mathematically valid. Without state tracking, an attacker who glimpses or intercepts a code could replay it immediately. `VerifyTotpChallenge` (`packages/mfa/application/use-cases/verify-totp-challenge.ts`, tested in `verify-totp-challenge.spec.ts`) closes that window in three layers:

1. **Lockout & rate limiting:** checks `method.isLockedAt(now)` and the injected `RateLimiter` (`action: "mfa"`, recording `mfa.rate_limit_exceeded` on abuse).
2. **Matched-step verification:** asks `totpAlgorithm.verify(method.secret, code, 1)` to return the exact integer `matchedStep` (not just a boolean).
3. **Monotonic step recording:** calls `method.recordTotpUse(matchedStep, now)` (`packages/mfa/domain/entities/mfa-method.ts`, tested in `mfa-method.spec.ts`). If `matchedStep <= lastUsedStep`, `recordTotpUse` throws, the attempt is recorded as a failure, and `"Code has already been used."` is returned.

---

## 3. Factor 2: Single-Use Backup Codes

Every MFA system needs a fallback when a user loses their phone. Storing plaintext recovery codes is dangerous (a read-only DB dump becomes a full MFA bypass), while allowing reuse turns a backup code into a permanent second password.

- `BackupCodeSet` (`packages/mfa/domain/services/backup-code-set.ts`, tested in `backup-code-set.spec.ts`) generates a batch of high-entropy human-typeable codes and stores only one-way hashes.
- `GenerateBackupCodes` (`packages/mfa/application/use-cases/generate-backup-codes.ts`, tested in `generate-backup-codes.spec.ts`) returns the plaintext codes **once** so the UI can display or download them, while persisting only the hashed set (replacing any previous backup code set on regeneration).
- `ConsumeBackupCode` (`packages/mfa/application/use-cases/consume-backup-code.ts`, tested in `consume-backup-code.spec.ts`) verifies a submitted code in constant time and permanently marks that code consumed so it can never be accepted a second time.

---

## 4. Factor 3: Phishing-Resistant WebAuthn / Passkeys

TOTP and backup codes protect against credential stuffing and leaked passwords, **not** against real-time Adversary-in-the-Middle (AiTM) phishing proxies. WebAuthn solves phishing structurally: the browser's WebAuthn API signs a server-generated challenge together with the **true TLS origin** (`clientDataJSON.origin`) and **Relying Party ID hash** (`rpIdHash`). Even if a victim clicks a convincing lookalike link, the authenticator signs for the attacker's origin, which fails verification at Verixa.

### Registration (`RegisterWebAuthnCredential`)

`RegisterWebAuthnCredential` (`packages/mfa/application/use-cases/register-webauthn-credential.ts`, tested in `register-webauthn-credential.spec.ts`) runs a two-phase ceremony:

1. `issueChallenge` creates a 32-byte random `WebAuthnChallenge` (`packages/mfa/domain/entities/webauthn-challenge.ts`, tested in `webauthn-challenge.spec.ts`) bound to `userId` and `ceremonyType: "registration"` with a short TTL (default 5 minutes).
2. `execute` consumes the challenge, delegates CBOR/COSE attestation verification to `WebAuthnAttestationVerifier` (`packages/mfa/infrastructure/webauthn/attestation-verifier.ts`, `cbor.ts`, tested in `attestation-verifier.spec.ts` and `cbor.spec.ts`), and persists a `WebAuthnCredential` (`packages/mfa/domain/entities/webauthn-credential.ts`, tested in `webauthn-credential.spec.ts`) holding only the public key and initial `signCounter`.

### Authentication and clone detection (`VerifyWebAuthnAssertion`)

`VerifyWebAuthnAssertion` (`packages/mfa/application/use-cases/verify-webauthn-assertion.ts`, tested in `verify-webauthn-assertion.spec.ts`) issues a single-use `"authentication"` challenge and verifies the assertion via `WebAuthnAssertionVerifier` (`packages/mfa/infrastructure/webauthn/assertion-verifier.ts`, tested in `assertion-verifier.spec.ts`):

- Checks `clientDataJSON.type === "webauthn.get"`, `clientDataJSON.challenge`, `clientDataJSON.origin === expectedOrigin`, and `rpIdHash === SHA-256(expectedRpId)`.
- Verifies the cryptographic signature against the stored public key.
- **Clone detection:** when the authenticator reports a non-zero signature counter that fails to exceed the stored `signCounter`, verification rejects the assertion and emits `WebAuthnCloneSuspected` (`packages/mfa/domain/events/webauthn-clone-suspected.ts`) via `DomainEventPublisher`.

---

## 5. Enforcement Policy & Gating Session Issuance

Having enrolled factors does nothing unless login checks policy consistently. `MfaEnforcementPolicy.resolve` (`packages/mfa/domain/services/mfa-enforcement-policy.ts`, tested in `mfa-enforcement-policy.spec.ts`) resolves two independent knobs across four scopes:

```text
user  >  role  >  organization  >  global default
```

Resolving `level` (`required | optional | disabled`) and `allowedMethods` (`totp | webauthn | backup_codes`) **separately** lets an organization set `level: "required"` while an admin role overrides only `allowedMethods: ["webauthn"]` to enforce phishing-resistant factors for privileged accounts.

When `level === "required"` and the intersection of the user's `enrolledMethods` with `allowedMethods` is empty, `resolve` returns:

- `requiresEnrollment: true`
- `blocked: true`

At login time, a password-verified user who requires MFA receives an `MfaChallenge` (`packages/mfa/domain/entities/mfa-challenge.ts`, tested in `mfa-challenge.spec.ts`) rather than an access or refresh token. Only after `ConsumeMfaChallenge` (`packages/mfa/application/use-cases/consume-mfa-challenge.ts`, tested in `consume-mfa-challenge.spec.ts`) succeeds does Phase 05 (`packages/sessions`) issue tokens.

---

## 6. Step-Up Authentication for Sensitive Operations

A session issued 12 minutes ago (or refreshed from a 30-day refresh token) proves the user authenticated _earlier_, not that the person at the keyboard _right now_ still controls the second factor. High-impact actions (changing passwords, disabling MFA, modifying governance policies) should require **step-up re-authentication**.

`StepUpAuthentication` (`packages/mfa/application/use-cases/step-up-authentication.ts`, tested in `step-up-authentication.spec.ts`):

1. Confirms the presented `methodId` belongs to `command.userId` and is `"active"`.
2. Delegates verification to `VerifyTotpChallenge` or `ConsumeBackupCode` — intentionally reusing replay protection, lockout, and single-use consumption instead of duplicating verification logic.
3. Issues a short-lived `StepUpAssertion` (`packages/mfa/domain/value-objects/step-up-assertion.ts`, default lifetime 5 minutes) stored via `StepUpAssertionStore` and logs `mfa.step_up` via `AuditLogger`.
4. Sensitive handlers call `stepUp.requireFresh(userId)` before acting. Stepping up never mints a new session; it only proves fresh factor presence for the current one.

---

## 7. Last-Resort Administrative Recovery (`RecoverMfaAccess`)

Recovery is where well-designed MFA systems most often fail in practice: if recovery is self-service or leaves old sessions alive, an attacker with a hijacked session or a phished email account can simply wipe MFA and take over permanently.

`RecoverMfaAccess` (`packages/mfa/application/use-cases/recover-mfa-access.ts`, tested in `recover-mfa-access.spec.ts`) encodes four non-negotiable security rules:

1. **No self-recovery:** `if (command.actorId === command.targetUserId)` immediately returns an error.
2. **Explicit authorization:** consults `MfaRecoveryAuthorizer.canRecoverMfaAccess(command.actorId)` before touching any state.
3. **Wipe every method state:** deletes all active, pending, and disabled methods for `targetUserId` so no half-enrolled secret seen by an attacker can survive recovery.
4. **Revoke every active session & audit the action:** calls `SessionRevoker.revokeAllForUser(targetUserId)` (bridging directly to Phase 05's session revocation in [`docs/security/threat-model-sessions.md`](../../security/threat-model-sessions.md)) because the lost device may still hold a valid session, then records `mfa.recovery.performed` with `actorId`, `targetUserId`, `reason`, `methodsCleared`, and `sessionsRevoked`.

On the user's next login, `MfaEnforcementPolicy` sees zero enrolled methods and — under a `required` policy — sets `requiresEnrollment: true`, guiding the user straight into enrolling a fresh factor before any new session is issued.

---

## 8. Running the MFA Test Suite

Every claim in this walkthrough is pinned by unit and contract tests inside `packages/mfa`:

```bash
pnpm --filter @verixa/mfa test
```

Key suites to read alongside this guide:

- TOTP crypto & replay protection: `packages/mfa/domain/services/totp-algorithm.spec.ts`, `packages/mfa/application/use-cases/verify-totp-challenge.spec.ts`, `packages/mfa/infrastructure/crypto/encryption.spec.ts`
- Backup codes: `packages/mfa/domain/services/backup-code-set.spec.ts`, `packages/mfa/application/use-cases/consume-backup-code.spec.ts`
- WebAuthn & clone detection: `packages/mfa/infrastructure/webauthn/assertion-verifier.spec.ts`, `packages/mfa/application/use-cases/verify-webauthn-assertion.spec.ts`
- Enforcement, step-up & recovery: `packages/mfa/domain/services/mfa-enforcement-policy.spec.ts`, `packages/mfa/application/use-cases/step-up-authentication.spec.ts`, `packages/mfa/application/use-cases/recover-mfa-access.spec.ts`
