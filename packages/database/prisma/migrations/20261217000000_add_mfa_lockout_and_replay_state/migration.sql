-- Persist MFA lockout counters and TOTP replay-protection step (Issue 322).
ALTER TABLE "mfa_methods"
    ADD COLUMN "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "locked_until" TIMESTAMPTZ(3),
    ADD COLUMN "last_used_step" INTEGER;
