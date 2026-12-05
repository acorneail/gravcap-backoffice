-- Email signups from the public GravCap marketing site (Never miss a night).
-- Public POST /api/public/website/signup; owners read them on /website-signups.html.
-- source is always 'website'. No email is sent.
CREATE TABLE website_signups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  form TEXT NOT NULL DEFAULT 'newsletter',
  email TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'website',
  utm_source TEXT NOT NULL DEFAULT '',
  utm_medium TEXT NOT NULL DEFAULT '',
  utm_campaign TEXT NOT NULL DEFAULT '',
  referrer TEXT NOT NULL DEFAULT '',
  page TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_website_signups_created ON website_signups(created_at);
CREATE INDEX idx_website_signups_email ON website_signups(email);
