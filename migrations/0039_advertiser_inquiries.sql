-- Local-business advertiser inquiries: the contact form on the public /advertise page (QR code on the trivia TVs' "Advertise
-- here" break ad). Owners work them in the back office (Entertainment > Advertiser inquiries): status and notes.
-- New table only; nothing existing is changed. No email is sent (emails stay off until the domain is owned).
CREATE TABLE advertiser_inquiries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  name TEXT NOT NULL,
  business TEXT NOT NULL,
  business_type TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  preferred_contact TEXT NOT NULL DEFAULT 'phone' CHECK (preferred_contact IN ('phone','text','email')),
  message TEXT NOT NULL DEFAULT '',
  consent_at TEXT NOT NULL,                       -- they ticked "OK to contact me about advertising"
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','won','lost')),
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT,
  updated_by TEXT
);
CREATE INDEX idx_advertiser_inquiries_status ON advertiser_inquiries(status, created_at);
