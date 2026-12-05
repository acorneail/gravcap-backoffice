-- Owner-confirmed or rejected pairings of a GravCap menu item (Square catalog id) with a competitor menu item.
-- Auto-matches are computed, not stored; this table only holds the owner's overrides.
CREATE TABLE competition_price_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  our_item_id TEXT NOT NULL,
  competitor_item_id INTEGER NOT NULL REFERENCES competitor_menu_items(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('confirmed', 'rejected')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by TEXT NOT NULL DEFAULT '',
  UNIQUE (our_item_id, competitor_item_id)
);
CREATE INDEX competition_price_matches_our ON competition_price_matches(our_item_id);
