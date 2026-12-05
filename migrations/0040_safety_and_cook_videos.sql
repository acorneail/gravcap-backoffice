-- How-to videos on cook recipes (one per dish) and HR Safety Training modules
-- (videos, quizzes, e-signatures, auto-assignment by group/role/position).
-- Uploaded replacement clips reuse prep_videos (same R2/D1 storage as prep how-to videos).

CREATE TABLE cook_recipe_videos (
  recipe_id INTEGER PRIMARY KEY REFERENCES cook_recipes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('asset','youtube','upload')),
  asset_key TEXT,
  youtube_id TEXT,
  youtube_title TEXT,
  youtube_channel TEXT,
  start_s INTEGER,
  end_s INTEGER,
  video_id INTEGER REFERENCES prep_videos(id),
  title TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  updated_by_name TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE safety_modules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  builtin INTEGER NOT NULL DEFAULT 0,
  video_kind TEXT NOT NULL CHECK (video_kind IN ('asset','youtube','upload')),
  asset_key TEXT,
  youtube_id TEXT,
  youtube_title TEXT,
  youtube_channel TEXT,
  start_s INTEGER,
  end_s INTEGER,
  video_id INTEGER REFERENCES prep_videos(id),
  video_title TEXT,
  pass_threshold INTEGER NOT NULL DEFAULT 80,
  quiz_json TEXT NOT NULL DEFAULT '[]',
  content_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by_name TEXT
);

-- Who automatically receives a module: a staff group, a login role, or a free-text job position.
CREATE TABLE safety_module_targets (
  module_id INTEGER NOT NULL REFERENCES safety_modules(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('group','role','position')),
  target_value TEXT NOT NULL,
  PRIMARY KEY (module_id, target_type, target_value)
);

CREATE TABLE safety_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  module_id INTEGER NOT NULL REFERENCES safety_modules(id) ON DELETE CASCADE,
  assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
  assigned_reason TEXT NOT NULL,
  assigned_by_name TEXT,
  content_version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned','passed')),
  passed_at TEXT,
  passed_score REAL,
  passed_attempt_id INTEGER,
  UNIQUE(user_id, module_id)
);

CREATE TABLE safety_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  module_id INTEGER NOT NULL REFERENCES safety_modules(id) ON DELETE CASCADE,
  content_version INTEGER NOT NULL,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  watched_at TEXT,
  finished_at TEXT,
  score REAL,
  passed INTEGER,
  answers_json TEXT,
  missed_json TEXT,
  signature_name TEXT,
  signed_at TEXT,
  esign INTEGER NOT NULL DEFAULT 0,
  ip TEXT,
  user_agent TEXT
);

CREATE INDEX idx_safety_assignments_user ON safety_assignments(user_id);
CREATE INDEX idx_safety_assignments_module ON safety_assignments(module_id);
CREATE INDEX idx_safety_attempts_user ON safety_attempts(user_id, module_id);
