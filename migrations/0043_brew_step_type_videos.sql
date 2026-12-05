-- Shared YouTube clips for brewing step types (one clip per type, used by every brewing recipe
-- and the public /brew-videos page). Rows are seeded on first request from src/data/brewStepVideos.js.
CREATE TABLE brew_step_type_videos (
  step_type TEXT PRIMARY KEY,
  youtube_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '',
  start_s INTEGER,
  end_s INTEGER,
  updated_by_name TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
