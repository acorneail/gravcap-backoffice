-- Trivia Questions review (owner back office). The trivia app's question bank is loaded here once; the owner edits, approves
-- or rejects each question, and can ask for a host video clip (a topic-matched original GravCap host character).
-- Only approved questions are given to the trivia app. A clip plays in a game only when it is approved too.
CREATE TABLE trivia_questions (
  id TEXT PRIMARY KEY,                      -- the bank id, for example mc0304
  qtype TEXT NOT NULL CHECK (qtype IN ('mc','tf','number','emoji','decade','toplist','timeline')),
  genre TEXT NOT NULL,
  local INTEGER NOT NULL DEFAULT 0,         -- 1 = a local (Oxford, Oakland County, Michigan) question
  data TEXT NOT NULL,                       -- the question in the trivia app's bank format (JSON), without id/genre/local
  status TEXT NOT NULL DEFAULT 'needs_review' CHECK (status IN ('needs_review','approved','rejected')),
  review_note TEXT,
  host_persona TEXT,                        -- id of the GravCap host character for the clip
  host_script TEXT,                         -- what the host says (the question read aloud)
  video_status TEXT NOT NULL DEFAULT 'none' CHECK (video_status IN ('none','queued','ready','approved','rejected')),
  video_url TEXT,                           -- https link to the finished clip
  video_secs INTEGER,
  video_note TEXT,
  video_requested_by TEXT,
  video_requested_at TEXT,
  updated_by_name TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_trivia_q_status ON trivia_questions (status, local);
CREATE INDEX idx_trivia_q_video ON trivia_questions (video_status);
