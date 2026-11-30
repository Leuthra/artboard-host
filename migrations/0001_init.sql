CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  client TEXT NOT NULL DEFAULT '',
  password_hash TEXT,                 -- null = public link
  current_version_id TEXT,            -- version shown at /p/<slug>
  entry_file TEXT,                    -- overrides the version's entry screen
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE versions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  n INTEGER NOT NULL,                 -- 1, 2, 3 … per project
  status TEXT NOT NULL DEFAULT 'uploading',  -- uploading | ready
  note TEXT NOT NULL DEFAULT '',
  file_count INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  manifest TEXT,                      -- JSON: tabs, screens, entry
  created_at INTEGER NOT NULL,
  UNIQUE (project_id, n)
);

CREATE INDEX versions_project ON versions(project_id, n DESC);
