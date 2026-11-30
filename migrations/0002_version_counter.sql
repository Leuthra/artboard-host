-- Version numbers come from a per-project counter so a deleted version's number is never reused
-- (files under /v/<n>/ are cached by browsers and CDNs).
ALTER TABLE projects ADD COLUMN last_version_n INTEGER NOT NULL DEFAULT 0;
UPDATE projects SET last_version_n = (SELECT COALESCE(MAX(n), 0) FROM versions WHERE versions.project_id = projects.id);
