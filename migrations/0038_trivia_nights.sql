-- Trivia nights (owner back office). The owners schedule special trivia nights: a date, a start and end time (Eastern), a game format
-- and a topic. Inside a night's window the bar TVs run that game; at any other time they run the normal GravCap Quickfire.
-- Times are stored the way the owner typed them (America/Detroit); start_utc / end_utc are the same moments in UTC so the
-- trivia app can compare against the clock and so two nights can be checked for overlap.
CREATE TABLE trivia_nights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  night_date TEXT NOT NULL,                 -- YYYY-MM-DD, the day the night starts
  start_time TEXT NOT NULL,                 -- HH:MM Eastern
  end_time TEXT NOT NULL,                   -- HH:MM Eastern; at or before the start means the next day
  start_utc TEXT NOT NULL,
  end_utc TEXT NOT NULL,
  format TEXT NOT NULL,                     -- a game format id from the trivia app (classic, rapid, board, ... or bar for GravCap Quickfire)
  genre TEXT NOT NULL DEFAULT 'mixed',      -- a topic id, or mixed for every topic
  questions INTEGER,                        -- optional question count; NULL = the format's usual length
  updated_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_trivia_nights_start ON trivia_nights (start_utc);
