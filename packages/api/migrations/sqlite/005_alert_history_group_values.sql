-- Group-by values of a group-by alert's group, as JSON [{key, value}] pairs,
-- so a group that later vanishes from the data still resolves with its values.
ALTER TABLE alerthistories ADD COLUMN groupValues TEXT;
