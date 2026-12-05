-- Music catalog (MP3 metadata) and named TV scenes (screen + music for TVs 1–6).
-- Audio bytes live in R2 when the MUSIC binding is present, otherwise in music_chunks.
CREATE TABLE IF NOT EXISTS music_tracks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT '',
  genre TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  storage TEXT NOT NULL DEFAULT 'd1',
  r2_key TEXT NOT NULL DEFAULT '',
  original_name TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS music_tracks_genre ON music_tracks (genre, enabled);

CREATE TABLE IF NOT EXISTS music_chunks (
  track_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (track_id, idx)
);

CREATE TABLE IF NOT EXISTS tv_scenes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
