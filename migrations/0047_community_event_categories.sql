-- Community Events: a Category for every event (color-coded on the calendar) and the source it came from.
-- The category list is a table so more can be added later (e.g. "Competition" for competitor bars' recurring events):
--   INSERT INTO community_event_categories (id, name, color, sort_order) VALUES ('competition', 'Competition', '#c4581a', 20);
-- The old free-text "category" on each event was really the kind of event, so it becomes event_type.
CREATE TABLE IF NOT EXISTS community_event_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#6b7a82',
  sort_order INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO community_event_categories (id, name, color, sort_order) VALUES ('dda', 'DDA Events', '#2b6f4a', 10);
ALTER TABLE community_events RENAME COLUMN category TO event_type;
ALTER TABLE community_events ADD COLUMN category_id TEXT NOT NULL DEFAULT 'dda';
ALTER TABLE community_events ADD COLUMN source TEXT NOT NULL DEFAULT 'Downtown Oxford Facebook page (past events)';
UPDATE community_events SET category_id = 'dda', source = 'Downtown Oxford Facebook page (past events)';
CREATE INDEX IF NOT EXISTS community_events_category ON community_events (category_id, sort_order);
