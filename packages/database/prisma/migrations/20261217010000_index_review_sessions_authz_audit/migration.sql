-- Index review for Sessions context (#398):
-- Replace single-column sessions(user_id) with composite (user_id, revoked_at)
-- so active-session lookups (WHERE user_id = $1 AND revoked_at IS NULL) and
-- user_id-only queries both use a single index without extra write overhead.

DROP INDEX IF EXISTS "sessions_user_id_idx";
CREATE INDEX IF NOT EXISTS "sessions_user_id_revoked_at_idx" ON "sessions" ("user_id", "revoked_at");
