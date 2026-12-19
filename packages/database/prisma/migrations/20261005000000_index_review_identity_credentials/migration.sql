-- Issue #397 / roadmap 443: Index review for Identity & Credentials contexts.
-- Adds composite indexes aligned with repository query patterns and drops
-- narrower prefix indexes that the new composite indexes supersede.

-- OrganizationRepository.findAll: filter by status and order by created_at DESC
CREATE INDEX "organizations_status_created_at_idx"
  ON "organizations" ("status", "created_at" DESC);

-- InvitationRepository.findPendingByOrganization: (organization_id, status, expires_at > now)
-- Supersedes the narrower (organization_id, status) index.
DROP INDEX IF EXISTS "invitations_organization_id_status_idx";
CREATE INDEX "invitations_organization_id_status_expires_at_idx"
  ON "invitations" ("organization_id", "status", "expires_at");

-- EmailVerificationTokenRepository.invalidateForUser: (user_id, consumed_at IS NULL)
-- Supersedes the narrower (user_id) index.
DROP INDEX IF EXISTS "email_verification_tokens_user_id_idx";
CREATE INDEX "email_verification_tokens_user_id_consumed_at_idx"
  ON "email_verification_tokens" ("user_id", "consumed_at");

-- PasswordResetTokenRepository.invalidateForUser: (user_id, consumed_at IS NULL)
-- Supersedes the narrower (user_id) index.
DROP INDEX IF EXISTS "password_reset_tokens_user_id_idx";
CREATE INDEX "password_reset_tokens_user_id_consumed_at_idx"
  ON "password_reset_tokens" ("user_id", "consumed_at");
