import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { cleanRotation, cleanAdvertise, buildFeed, ADVERTISE_DEFAULTS, PRICE_FALLBACK } from "../src/tv-feed.js";
import { cleanInquiry } from "../src/advertisers.js";

const ORIGIN = "https://app.test";
async function setup(extra = {}) {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, EVENT_TICKETS: "0", BUSINESS_TZ: "America/Detroit", ...extra };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Server", "employee") };
  const tok = {}; for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  let ipN = 10;
  const call = async (who, method, path, payload, headers = {}) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", "cf-connecting-ip": headers.ip || "203.0.113." + ipN, ...(who ? { cookie: `gc_session=${tok[who]}` } : {}) }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  return { db, env, call, newIp: () => { ipN++; } };
}
const good = { name: "Pat Plumber", business: "Pat's Plumbing", business_type: "Plumber", phone: "(248) 555-0142", email: "Pat@Example.com", preferred_contact: "text", message: "Want a 15 second ad.", consent: true };

test("rotation: all three break types, in the owner's order, each switchable; unknown types dropped, missing ones added back on", () => {
  assert.deepEqual(cleanRotation(undefined).map((r) => r.type), ["video", "rewards", "advertise"]);
  assert.deepEqual(cleanRotation([{ type: "advertise", on: true }, { type: "video", on: false }, { type: "bogus" }, { type: "advertise" }]), [{ type: "advertise", on: true }, { type: "video", on: false }, { type: "rewards", on: true }]);
  assert.deepEqual(cleanRotation(["rewards", "advertise"]).map((r) => r.type), ["rewards", "advertise", "video"]);
});

test("owner settings: rotation and the ad's text round-trip into the TV feed; empty text falls back to the defaults; owners only", async () => {
  const h = await setup();
  let feed = await buildFeed(h.env);
  assert.deepEqual(feed.breaks.rotation, ["video", "rewards", "advertise"]);
  assert.deepEqual(feed.advertise, { headline: ADVERTISE_DEFAULTS.headline, body: ADVERTISE_DEFAULTS.body, cta: ADVERTISE_DEFAULTS.cta, join_url: ORIGIN + "/advertise" });
  assert.equal((await h.call("sam", "PUT", "/api/tv/advertise", { advertise: { headline: "x" } })).status, 403);
  const save = await h.call("admin", "PUT", "/api/tv/breaks", { breaks: { enabled: true, rotation: [{ type: "advertise", on: true }, { type: "rewards", on: false }, { type: "video", on: true }] } });
  assert.equal(save.status, 200, JSON.stringify(save.body));
  const ad = await h.call("admin", "PUT", "/api/tv/advertise", { advertise: { headline: "  Fix pipes? Advertise ", body: "Local ad space", cta: "Scan me", price_text: "Starter: $100 a month" } });
  assert.equal(ad.status, 200, JSON.stringify(ad.body));
  feed = (await h.call(null, "GET", "/api/public/tv-feed")).body;
  assert.deepEqual(feed.breaks.rotation, ["advertise", "video"]);
  assert.deepEqual(feed.advertise, { headline: "Fix pipes? Advertise", body: "Local ad space", cta: "Scan me", join_url: ORIGIN + "/advertise" });
  assert.ok(!JSON.stringify(feed).includes("$100"), "the page's price text isn't part of the TV feed");
  const st = (await h.call("admin", "GET", "/api/tv/settings")).body;
  assert.equal(st.advertise.price_text, "Starter: $100 a month"); assert.equal(st.breaks.rotation[0].type, "advertise");
  assert.equal(cleanAdvertise({ headline: "", body: "" }).headline, ADVERTISE_DEFAULTS.headline);
});

test("public page data: 'Contact us for rates' unless the owner sets the price text; no invented numbers anywhere in the defaults", async () => {
  const h = await setup();
  assert.deepEqual((await h.call(null, "GET", "/api/public/advertise")).body.price_text, PRICE_FALLBACK);
  await h.call("admin", "PUT", "/api/tv/advertise", { advertise: { price_text: "Call for a package" } });
  assert.equal((await h.call(null, "GET", "/api/public/advertise")).body.price_text, "Call for a package");
  const page = readFileSync(new URL("../public/advertise.html", import.meta.url), "utf8") + ADVERTISE_DEFAULTS.body + ADVERTISE_DEFAULTS.headline;
  assert.doesNotMatch(page, /\$\d|\d+\s?(%|views|viewers|people|guests|customers per)/i, "no prices, viewer counts or stats");
});

test("inquiry form: validated (name, business, type, a way to reach them, consent), cleaned, saved without any email", async () => {
  assert.throws(() => cleanInquiry({ ...good, name: "" }), /name/);
  assert.throws(() => cleanInquiry({ ...good, business: " " }), /business name/);
  assert.throws(() => cleanInquiry({ ...good, business_type: "" }), /kind of business/);
  assert.throws(() => cleanInquiry({ ...good, consent: false }), /Tick the box/);
  assert.throws(() => cleanInquiry({ ...good, email: "nope" }), /email/);
  assert.throws(() => cleanInquiry({ ...good, phone: "555" }), /10-digit/);
  assert.throws(() => cleanInquiry({ ...good, phone: "", preferred_contact: "text" }), /phone number/);
  assert.throws(() => cleanInquiry({ ...good, email: "", preferred_contact: "email" }), /email/);
  assert.throws(() => cleanInquiry({ ...good, phone: "", email: "" }), /phone|email/);
  const v = cleanInquiry({ ...good, preferred_contact: "carrier pigeon", message: "  a\n\n\n\nb  " });
  assert.equal(v.preferred_contact, "phone"); assert.equal(v.email, "pat@example.com"); assert.match(v.phone, /^\+1248555/); assert.equal(v.message, "a\n\nb");
});

test("inquiries: public submit saves a row; owners list, set status and notes, delete; employees can't; counts for the menu badge", async () => {
  const h = await setup();
  let r = await h.call(null, "POST", "/api/public/advertise/inquiry", good);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const row = await h.db.prepare("SELECT * FROM advertiser_inquiries").first();
  assert.equal(row.status, "new"); assert.equal(row.business, "Pat's Plumbing"); assert.ok(row.consent_at);
  // signed out and employees get nothing
  assert.equal((await h.call(null, "GET", "/api/advertisers/inquiries")).status, 401);
  assert.equal((await h.call("sam", "GET", "/api/advertisers/inquiries")).status, 403);
  assert.equal((await h.call("sam", "GET", "/api/advertisers/new-count")).status, 403);
  assert.equal((await h.call("sam", "PUT", `/api/advertisers/inquiries/${row.id}`, { status: "won" })).status, 403);
  assert.equal((await h.call("sam", "DELETE", `/api/advertisers/inquiries/${row.id}`)).status, 403);
  assert.equal((await h.call("admin", "GET", "/api/advertisers/new-count")).body.new, 1);
  const list = (await h.call("admin", "GET", "/api/advertisers/inquiries")).body;
  assert.equal(list.inquiries.length, 1); assert.deepEqual(list.counts, { new: 1, contacted: 0, won: 0, lost: 0 });
  assert.equal((await h.call("admin", "PUT", `/api/advertisers/inquiries/${row.id}`, { status: "bogus" })).status, 400);
  r = await h.call("admin", "PUT", `/api/advertisers/inquiries/${row.id}`, { status: "contacted", notes: "Called Tuesday" });
  assert.equal(r.status, 200); assert.deepEqual(r.body.counts, { new: 0, contacted: 1, won: 0, lost: 0 });
  assert.equal((await h.call("admin", "GET", "/api/advertisers/new-count")).body.new, 0);
  const after = (await h.call("admin", "GET", "/api/advertisers/inquiries?status=contacted")).body.inquiries[0];
  assert.equal(after.notes, "Called Tuesday"); assert.equal(after.updated_by, "Aaron");
  assert.equal((await h.call("admin", "PUT", "/api/advertisers/inquiries/9999", { status: "won" })).status, 404);
  assert.equal((await h.call("admin", "DELETE", `/api/advertisers/inquiries/${row.id}`)).status, 200);
  assert.equal((await h.call("admin", "DELETE", `/api/advertisers/inquiries/${row.id}`)).status, 404);
});

test("inquiries: honeypot saves nothing, 3 per hour per connection, no cross-site posts", async () => {
  const h = await setup();
  const hp = await h.call(null, "POST", "/api/public/advertise/inquiry", { ...good, website: "spam" });
  assert.equal(hp.status, 201);
  assert.equal((await h.db.prepare("SELECT COUNT(*) n FROM advertiser_inquiries").first()).n, 0);
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await h.call(null, "POST", "/api/public/advertise/inquiry", { ...good, name: `P${i}`, ip: "198.51.100.7" })).status);
  assert.deepEqual(codes, [201, 201, 201, 429]);
  assert.equal((await h.db.prepare("SELECT COUNT(*) n FROM advertiser_inquiries").first()).n, 3);
  const cross = await worker.fetch(new Request(ORIGIN + "/api/public/advertise/inquiry", { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: JSON.stringify(good) }), h.env);
  assert.equal(cross.status, 403);
});

test("migration 0039 is one new table only and applies cleanly on top of a copy of an existing database", () => {
  const sql = readFileSync(new URL("../migrations/0039_advertiser_inquiries.sql", import.meta.url), "utf8");
  assert.deepEqual([...sql.matchAll(/^\s*(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE)\b\s+(\w+)?\s*(\w+)?/gim)].map((m) => `${m[1].toUpperCase()} ${m[2] || ""} ${m[3] || ""}`.trim()).filter((x) => !x.startsWith("CREATE INDEX")), ["CREATE TABLE advertiser_inquiries"]);
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT); INSERT INTO settings VALUES ('tv_breaks', '{}');");
  db.exec(sql);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM settings").get().n, 1, "existing rows untouched");
  assert.throws(() => db.prepare("INSERT INTO advertiser_inquiries (name, business, consent_at, status) VALUES ('a','b',datetime('now'),'maybe')").run(), /CHECK/);
  db.prepare("INSERT INTO advertiser_inquiries (name, business, consent_at) VALUES ('a','b',datetime('now'))").run();
  assert.equal(db.prepare("SELECT status, preferred_contact FROM advertiser_inquiries").get().status, "new");
});
