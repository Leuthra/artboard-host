-- Team accounts, share links, analytics, comments, approvals, client portals and per-project options.

-- Team members. The owner signs in with ADMIN_PASSWORD and is not stored here.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,          -- lower case
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'editor', -- admin | editor | viewer
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);

-- Append-only log of who changed what.
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,                 -- user name or email
  action TEXT NOT NULL,
  project_id TEXT,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX audit_at ON audit_log(at DESC);

-- A link per recipient, so views can be attributed and links can expire or be revoked.
CREATE TABLE share_links (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  require_email INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX share_links_project ON share_links(project_id);

-- One row per visit (a browser opening a prototype), with time spent per screen or slide.
CREATE TABLE visits (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_n INTEGER NOT NULL,
  link_id TEXT,
  visitor TEXT NOT NULL,               -- random id kept in a cookie, no personal data
  email TEXT,
  device TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  total_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX visits_project ON visits(project_id, started_at DESC);

CREATE TABLE visit_items (
  visit_id TEXT NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  item TEXT NOT NULL,                  -- screen file or slide number
  ms INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (visit_id, item)
);

-- Pinned comments on a screen or slide. Replies have parent_id set and no position.
CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_n INTEGER NOT NULL,
  item TEXT NOT NULL,
  x REAL,
  y REAL,
  parent_id TEXT,
  author_name TEXT NOT NULL,
  author_email TEXT NOT NULL DEFAULT '',
  is_team INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX comments_project ON comments(project_id, version_n, created_at);

-- "Approve" or "Request changes" on a version.
CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_n INTEGER NOT NULL,
  status TEXT NOT NULL,                -- approved | changes
  name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX approvals_project ON approvals(project_id, created_at DESC);

-- A page per client listing their prototypes: /c/<slug>. Projects match on slugify(projects.client).
CREATE TABLE portals (
  slug TEXT PRIMARY KEY,
  client TEXT NOT NULL,
  password_hash TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

ALTER TABLE projects ADD COLUMN links_only INTEGER NOT NULL DEFAULT 0;     -- only share links open it
ALTER TABLE projects ADD COLUMN allow_comments INTEGER NOT NULL DEFAULT 1;
ALTER TABLE projects ADD COLUMN allow_download INTEGER NOT NULL DEFAULT 0; -- offer the original PDF / deck file
ALTER TABLE projects ADD COLUMN watermark TEXT NOT NULL DEFAULT '';        -- may contain {email}
ALTER TABLE projects ADD COLUMN palette TEXT NOT NULL DEFAULT '[]';        -- JSON [{ "name", "hex" }]
ALTER TABLE projects ADD COLUMN og_at INTEGER;                             -- when the link preview image was made
