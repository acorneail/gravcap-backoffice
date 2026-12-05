-- Weekly digest: send log (one row per Monday week) and default From / Reply-To settings.
-- From address is left empty until sending is configured. Reply-To defaults to Aaron's Gmail
-- and can be changed in the back office. No code change is needed to switch to a GravCap address later.
CREATE TABLE IF NOT EXISTS weekly_digest_sends (
  week_id TEXT PRIMARY KEY,
  sent_at TEXT NOT NULL,
  recipient_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  error TEXT,
  subject TEXT
);
INSERT OR IGNORE INTO settings (key, value) VALUES ('digest_from_name', 'GravCap Brewing');
INSERT OR IGNORE INTO settings (key, value) VALUES ('digest_from_email', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('digest_reply_to', 'you@example.com');
