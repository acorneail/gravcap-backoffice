-- Guest hub, phase 1: guest accounts (phone = account key, selfie avatar), table QR check-in, points in our own D1 (not Square
-- Loyalty), the editable reward ladder and redemption codes, table service requests, Angel Shot alerts with an incident log.
CREATE TABLE guest_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone_digits TEXT NOT NULL UNIQUE,          -- 10-digit US number: the account key
  first_name TEXT NOT NULL,
  selfie TEXT,                                -- small JPEG data URL (resized on the phone)
  points INTEGER NOT NULL DEFAULT 0,          -- balance (the ledger below is the history)
  phone_verified_at TEXT,                     -- stays NULL until an SMS code check exists
  age_confirmed_at TEXT,
  is_example INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE guest_sessions (
  token_hash TEXT PRIMARY KEY,
  guest_id INTEGER NOT NULL REFERENCES guest_accounts(id) ON DELETE CASCADE,
  new_device INTEGER NOT NULL DEFAULT 0,      -- signed in to an existing number on a new phone (staff check the face)
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_guest_sessions_guest ON guest_sessions(guest_id);

CREATE TABLE dining_tables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL UNIQUE,                 -- what servers type as "Table" on a tab (e.g. 6)
  qr_token TEXT NOT NULL UNIQUE,              -- in the table's QR link (not guessable, so nobody checks in from home)
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE guest_checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guest_id INTEGER NOT NULL REFERENCES guest_accounts(id) ON DELETE CASCADE,
  table_label TEXT NOT NULL,
  tab_id INTEGER REFERENCES pos_tabs(id) ON DELETE SET NULL,
  payer INTEGER NOT NULL DEFAULT 0,           -- the server marked this guest as paying (split checks: several payers share the points)
  new_device INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'here' CHECK (status IN ('here','closed','left')),
  points_posted INTEGER,
  checked_in_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT
);
CREATE INDEX idx_guest_checkins_table ON guest_checkins(table_label, status);
CREATE INDEX idx_guest_checkins_guest ON guest_checkins(guest_id, status);
CREATE INDEX idx_guest_checkins_tab ON guest_checkins(tab_id);

CREATE TABLE guest_points_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guest_id INTEGER NOT NULL REFERENCES guest_accounts(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,                       -- 'bill' | 'redeem' | 'adjust'
  tab_id INTEGER,
  checkin_id INTEGER,
  redemption_id INTEGER,
  note TEXT,
  by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_guest_ledger_guest ON guest_points_ledger(guest_id, id);
CREATE UNIQUE INDEX idx_guest_ledger_bill ON guest_points_ledger(checkin_id) WHERE reason = 'bill';

CREATE TABLE reward_ladder (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  points INTEGER NOT NULL,
  name TEXT NOT NULL,
  how TEXT NOT NULL DEFAULT 'square' CHECK (how IN ('square','hand')),  -- square: a discount on the guest's tab; hand: staff hand it over
  redeemable INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Aaron's ladder (Dec 2-3, 2026). No alcohol rewards. The Uber credit waits for the Uber vouchers phase.
INSERT INTO reward_ladder (points, name, how, redeemable, note, position) VALUES
  (100, '$10 Uber ride credit', 'hand', 0, 'Coming with Uber ride vouchers (a later phase)', 1),
  (150, 'Fries + a soft drink', 'square', 1, NULL, 2),
  (200, 'Burger or sandwich', 'square', 1, NULL, 3),
  (350, 'GravCap T-shirt', 'hand', 1, NULL, 4),
  (400, '20 wings', 'square', 1, NULL, 5);

CREATE TABLE reward_redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guest_id INTEGER NOT NULL REFERENCES guest_accounts(id) ON DELETE CASCADE,
  reward_id INTEGER,
  reward_name TEXT NOT NULL,
  points INTEGER NOT NULL,
  how TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','canceled','expired')),
  tab_id INTEGER,
  discount_cents INTEGER,
  applied_by TEXT,
  applied_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_redemptions_guest ON reward_redemptions(guest_id, status);

CREATE TABLE service_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guest_id INTEGER REFERENCES guest_accounts(id) ON DELETE SET NULL,
  guest_name TEXT,
  table_label TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('refill','server','check')),
  detail TEXT,                                -- refill: the last drink on their tab
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','canceled')),
  manager_nudged_at TEXT,
  done_by TEXT,
  done_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_service_requests_open ON service_requests(status, created_at);

CREATE TABLE angel_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guest_id INTEGER REFERENCES guest_accounts(id) ON DELETE SET NULL,
  guest_name TEXT,
  table_label TEXT,                           -- the check-in table, or the spot the guest typed
  style TEXT NOT NULL CHECK (style IN ('neat','rocks','lime')),  -- neat = escort to car, on the rocks = ride, with lime = police (staff decide)
  ack_by TEXT,
  ack_at TEXT,
  resolved_by TEXT,
  resolved_at TEXT,
  outcome TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_angel_alerts_time ON angel_alerts(created_at);
