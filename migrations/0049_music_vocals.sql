-- Paired instrumental (backing track) for each catalog song.
-- Used when a TV's Vocals control is Off, for quieter background music.
-- Audio bytes live in R2 when the MUSIC binding is present, otherwise in music_chunks
-- under the key "{track_id}:inst".
CREATE TABLE IF NOT EXISTS music_stems (
  track_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'instrumental',
  storage TEXT NOT NULL DEFAULT 'd1',
  r2_key TEXT NOT NULL DEFAULT '',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  original_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (track_id, kind)
);
