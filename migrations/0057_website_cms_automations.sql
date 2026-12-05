-- Website editor (owners only) + scheduled automations. Nothing here touches existing rows.
--
-- Website editor: one row per owner edit. key is the element's data-k from the website's index.html
-- (see gravcap-site/tools/cms_annotate.py), or "sec:<id>" for a hidden section, or "opt:<name>" for an option.
--   kind text  -> value is the owner's text (markup: {glow} **bold** __italic__, newline = line break)
--   kind img   -> value is a website_images.id
--   kind alt   -> value is the photo description for screen readers
--   kind sec   -> value '1' = section hidden
--   kind opt   -> value is the option's value
CREATE TABLE IF NOT EXISTS website_content (
  key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('text','img','alt','sec','opt')),
  value TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (kind, key)
);

-- Uploaded photos (R2 isn't enabled on this account, so the resized WebP/JPEG bytes live in D1; ~100-400 KB each).
CREATE TABLE IF NOT EXISTS website_images (
  id TEXT PRIMARY KEY,                 -- sha-256 of the bytes (first 32 hex chars), so the URL can be cached forever
  mime TEXT NOT NULL,
  bytes BLOB NOT NULL,
  size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Weekly competitor recheck: one row per page checked.
CREATE TABLE IF NOT EXISTS competitor_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER,
  competitor_id TEXT NOT NULL,
  url TEXT NOT NULL,
  status TEXT NOT NULL,                -- ok | changed | robots_blocked | not_own_site | pdf | image | no_items | error
  detail TEXT NOT NULL DEFAULT '',
  items_found INTEGER NOT NULL DEFAULT 0,
  items_stored INTEGER NOT NULL DEFAULT 0,
  checked_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS competitor_checks_comp ON competitor_checks(competitor_id, checked_at);

-- Menu changes found by the recheck, waiting for an owner: Accept updates the Competition menu, Dismiss ignores it.
CREATE TABLE IF NOT EXISTS competitor_menu_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  competitor_id TEXT NOT NULL,
  change_type TEXT NOT NULL CHECK (change_type IN ('price','new','removed')),
  item_id INTEGER,                     -- competitor_menu_items.id for price/removed
  item TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'food',
  size TEXT NOT NULL DEFAULT '',
  old_price REAL,
  new_price REAL,
  source_url TEXT NOT NULL DEFAULT '',
  source_kind TEXT NOT NULL DEFAULT 'html',   -- html | pdf | image | bot (typed in by the assistant from a flag)
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','dismissed')),
  detected_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_by TEXT,
  reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS competitor_menu_changes_status ON competitor_menu_changes(status, competitor_id);

-- Public event calendars (only feeds whose robots.txt allows us). Checked 2026-12-03.
CREATE TABLE IF NOT EXISTS local_event_sources (
  id TEXT PRIMARY KEY,
  town TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('rss','ical')),
  url TEXT NOT NULL,
  page_url TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  last_status TEXT NOT NULL DEFAULT '',
  last_count INTEGER NOT NULL DEFAULT 0,
  last_checked_at TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO local_event_sources (id, town, name, kind, url, page_url) VALUES
  ('oxford-dda', 'Oxford', 'Oxford DDA (downtownoxford.info)', 'rss', 'https://downtownoxford.info/events/feed/', 'https://downtownoxford.info/events/'),
  ('lake-orion-dda', 'Lake Orion', 'Lake Orion DDA (downtownlakeorion.org)', 'rss', 'https://downtownlakeorion.org/events/feed/', 'https://downtownlakeorion.org/events/'),
  ('lapeer-chamber', 'Lapeer', 'Lapeer Area Chamber of Commerce', 'rss', 'https://lapeerareachamber.org/events/feed/', 'https://lapeerareachamber.org/events/');

-- Events found in those feeds, waiting for an owner. Approve copies one into Community events (Upcoming, category Local).
CREATE TABLE IF NOT EXISTS local_event_candidates (
  uid TEXT PRIMARY KEY,                -- source id + the feed's own id
  source_id TEXT NOT NULL,
  town TEXT NOT NULL,
  name TEXT NOT NULL,
  start_date TEXT NOT NULL,
  start_time TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  found_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_by TEXT,
  reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS local_event_candidates_status ON local_event_candidates(status, start_date);
INSERT OR IGNORE INTO community_event_categories (id, name, color, sort_order) VALUES ('local', 'Local (Oxford, Lake Orion, Lapeer)', '#5a4b8a', 30);

-- Things the app couldn't read on its own (PDF/photo menus, blocked pages). Batched into one weekly email.
CREATE TABLE IF NOT EXISTS automation_flags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                  -- competitor_menu | event_source
  ref TEXT NOT NULL DEFAULT '',        -- competitor id or source id
  title TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  emailed_at TEXT,
  resolved_at TEXT,
  resolved_note TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS automation_flags_open ON automation_flags(kind, ref, url) WHERE resolved_at IS NULL;

-- One row per automation run (also stops a weekly job from running twice in the same week).
CREATE TABLE IF NOT EXISTS automation_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job TEXT NOT NULL,                   -- competitors | local_events | flag_email
  period TEXT NOT NULL DEFAULT '',     -- week id (Monday date) for scheduled runs; '' for manual runs
  via TEXT NOT NULL DEFAULT 'cron',          -- cron | manual
  status TEXT NOT NULL DEFAULT 'running',
  summary TEXT NOT NULL DEFAULT '{}',
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS automation_runs_period ON automation_runs(job, period) WHERE period <> '';

INSERT OR IGNORE INTO settings (key, value) VALUES ('flag_email_enabled', '1');
INSERT OR IGNORE INTO settings (key, value) VALUES ('flag_email_to', 'you@example.com');
