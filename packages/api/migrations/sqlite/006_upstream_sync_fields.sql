-- Upstream sync: team CH settings, org API key surface scoping, saved search
-- default time ranges, alert renotification & firing-group snapshot fields, and
-- extensible favorite resource types.

ALTER TABLE teams ADD COLUMN maxExemplars INTEGER;
ALTER TABLE teams ADD COLUMN filterValuesExactByDefault INTEGER;

ALTER TABLE users ADD COLUMN allowedSurfaces TEXT CHECK (allowedSurfaces IS NULL OR json_valid(allowedSurfaces));

ALTER TABLE savedsearches ADD COLUMN defaultTimeRange TEXT;

ALTER TABLE alerts ADD COLUMN renotifyIntervalMinutes INTEGER;

ALTER TABLE alerthistories ADD COLUMN includesFiringGroups INTEGER;
ALTER TABLE alerthistories ADD COLUMN lastNotifiedAt INTEGER;

-- Drop hardcoded CHECK (resourceType IN ('dashboard','savedSearch')) so
-- extraFavoriteResourceTypes extensions can persist additional resource types.
CREATE TABLE favorites_new (
  id TEXT PRIMARY KEY,
  user TEXT NOT NULL,
  team TEXT NOT NULL,
  resourceType TEXT NOT NULL,
  resourceId TEXT NOT NULL,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL
);
INSERT INTO favorites_new (id, user, team, resourceType, resourceId, createdAt, updatedAt)
SELECT id, user, team, resourceType, resourceId, createdAt, updatedAt FROM favorites;
DROP TABLE favorites;
ALTER TABLE favorites_new RENAME TO favorites;
CREATE UNIQUE INDEX favorites_unique ON favorites(team, user, resourceType, resourceId);
