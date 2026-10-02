-- Service accounts ("virtual" users) back team-owned org API keys. Their
-- accessKey holds the key's SHA-256; createdBy marks one as an org key.
ALTER TABLE users ADD COLUMN isVirtual INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN expiresAt INTEGER;
ALTER TABLE users ADD COLUMN lastUsedAt INTEGER;
ALTER TABLE users ADD COLUMN revokedAt INTEGER;
ALTER TABLE users ADD COLUMN createdBy TEXT;
CREATE INDEX users_team_isVirtual ON users(team, isVirtual);
