import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import {
  DIGEST_TZ, digestLocalParts, isDigestSendWindow, digestWeekId, groupCompetitorEvents,
  formatDigestDay, getDigestSettings, saveDigestSettings, listDigestRecipients,
  digestReadiness, buildDigest, maybeSendWeeklyDigest, digestSections, registerDigestSection
} from "../src/weekly-digest.js";

const ORIGIN = "https://app.test";

async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN };
  const mk = async (email, name, role, { disabled = 0, passkey = true } = {}) => {
    const id = (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at, disabled) VALUES (?, ?, ?, 'x', datetime('now'), ?)").bind(email, name, role, disabled).run()).meta.last_row_id;
    if (passkey) await db.prepare("INSERT INTO passkeys (user_id, credential_id, public_key, name) VALUES (?, ?, 'pk', 'Phone')").bind(id, `cred-${id}`).run();
    return id;
  };
  const ids = {
    admin: await mk("aaron@x.com", "Aaron", "admin"),
    manager: await mk("maya@x.com", "Maya", "admin"),
    emp: await mk("erin@x.com", "Erin", "employee"),
    disabled: await mk("old@x.com", "Old", "admin", { disabled: 1 })
  };
  const tok = {
    admin: await createSession(db, ids.admin),
    manager: await createSession(db, ids.manager),
    emp: await createSession(db, ids.emp)
  };
  const call = async (who, method, path, payload) => {
    const res = await worker.fetch(new Request(ORIGIN + path, {
      method,
      headers: { origin: ORIGIN, "content-type": "application/json", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}) },
      body: payload === undefined ? undefined : JSON.stringify(payload)
    }), env);
    const text = await res.text();
    let body = null; try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status, body, text: typeof body === "string" ? body : text, headers: res.headers };
  };
  return { db, env, ids, tok, call };
}

function seedUpcoming(db, rows) {
  const sql = `INSERT INTO community_upcoming_events (url, name, category, venue, location, start_date, end_date, date_text, page_url, added_at, last_seen_at)
               VALUES (?, ?, ?, ?, '', ?, '', ?, '', ?, ?)`;
  return Promise.all(rows.map((r) => db.prepare(sql).bind(r.url, r.name, r.category, r.venue || "", r.start_date, r.date_text || "", r.added_at, r.added_at).run()));
}

test("Monday 8 AM Eastern is detected in both EST and EDT, and not at 7 AM", () => {
  // Monday Dec 7, 2026 08:00 EST = 13:00 UTC
  const est = new Date("2026-12-07T13:00:00Z");
  assert.equal(digestLocalParts(est).weekday, "Mon");
  assert.equal(digestLocalParts(est).hour, 8);
  assert.equal(isDigestSendWindow(est), true);
  assert.equal(isDigestSendWindow(new Date("2026-12-07T13:59:00Z")), true);
  assert.equal(isDigestSendWindow(new Date("2026-12-07T12:59:00Z")), false); // 7:59 AM EST
  assert.equal(isDigestSendWindow(new Date("2026-12-07T14:00:00Z")), false); // 9:00 AM EST
  // Monday Jul 6, 2026 08:00 EDT = 12:00 UTC
  const edt = new Date("2026-07-06T12:00:00Z");
  assert.equal(digestLocalParts(edt).weekday, "Mon");
  assert.equal(digestLocalParts(edt).hour, 8);
  assert.equal(isDigestSendWindow(edt), true);
  assert.equal(isDigestSendWindow(new Date("2026-07-06T13:00:00Z")), false); // 9:00 AM EDT
  assert.equal(isDigestSendWindow(new Date("2026-07-05T12:00:00Z")), false); // Sunday
  assert.equal(digestWeekId(est), "2026-12-07");
  assert.equal(DIGEST_TZ, "America/New_York");
});

test("competitor buckets include newly found (7 days) and upcoming (14 days), grouped, excluding GravCap and DDA", async () => {
  const { db } = await setup();
  const now = new Date("2026-12-02T16:00:00Z"); // Wed Dec 2, 2026 late morning ET
  await db.prepare("DELETE FROM community_upcoming_events").run();
  await seedUpcoming(db, [
    { url: "https://www.facebook.com/events/111/", name: "Karaoke Fridays!!", category: "Competition", venue: "Sullivan's", start_date: "2026-12-04", date_text: "Fri, Dec 4 at 9 PM", added_at: "2026-12-02T19:00:00-05:00" },
    { url: "https://www.facebook.com/events/111/?event_time_id=2", name: "Karaoke Fridays!!", category: "Competition", venue: "Sullivan's", start_date: "2026-12-11", date_text: "Fri, Dec 11 at 9 PM", added_at: "2026-12-02T19:00:00-05:00" },
    { url: "https://www.facebook.com/events/111/?event_time_id=3", name: "Karaoke Fridays!!", category: "Competition", venue: "Sullivan's", start_date: "2026-12-25", date_text: "Fri, Dec 25 at 9 PM", added_at: "2026-12-02T19:00:00-05:00" },
    { url: "https://www.facebook.com/events/222/", name: "Old trivia night", category: "Competition", venue: "HomeGrown", start_date: "2026-12-08", added_at: "2026-11-01T12:00:00-05:00" },
    { url: "https://www.facebook.com/events/333/", name: "New Year's far out", category: "Competition", venue: "Sullivan's", start_date: "2026-12-31", added_at: "2026-12-01T12:00:00-05:00" },
    { url: "https://www.facebook.com/events/444/", name: "Bar Trivia", category: "GravCap", venue: "GravCap", start_date: "2026-12-03", added_at: "2026-12-02T19:00:00-05:00" },
    { url: "https://www.facebook.com/events/555/", name: "DDA something", category: "DDA", venue: "Downtown", start_date: "2026-12-05", added_at: "2026-12-02T19:00:00-05:00" },
    { url: "https://www.facebook.com/events/666/", name: "Already happened", category: "Competition", venue: "Tap", start_date: "2026-11-30", added_at: "2026-11-20T12:00:00-05:00" }
  ]);
  const digest = await buildDigest({ DB: db, APP_BASE_URL: ORIGIN }, { now });
  const ids = digest.sections.map((s) => s.id);
  assert.deepEqual(ids, ["competitor-events"]);
  assert.match(digest.html, /Karaoke Fridays/);
  assert.match(digest.html, /New Year/); // new this week, even if after 14 days
  assert.match(digest.html, /Old trivia night/); // upcoming in 14 days, not new
  assert.doesNotMatch(digest.html, /Bar Trivia/);
  assert.doesNotMatch(digest.html, /DDA something/);
  assert.doesNotMatch(digest.html, /Already happened/);
  assert.doesNotMatch(digest.html, /pour stats/i);
  assert.doesNotMatch(digest.html, /inventory/i);
  assert.doesNotMatch(digest.html, /sales analytics/i);
  assert.doesNotMatch(digest.html, /expenses/i);
  assert.doesNotMatch(digest.html, /coming soon/i);
  assert.doesNotMatch(digest.html, /placeholder/i);
  // Karaoke is grouped: one listing, multiple dates in the new section
  assert.equal([...digest.html.matchAll(/Karaoke Fridays/g)].length, 2); // once in newly found, once in upcoming
  const grouped = groupCompetitorEvents([
    { url: "https://www.facebook.com/events/111/", name: "K", category: "Competition", start_date: "2026-12-04", added_at: "a" },
    { url: "https://www.facebook.com/events/111/?event_time_id=2", name: "K", category: "Competition", start_date: "2026-12-11", added_at: "b" }
  ]);
  assert.equal(grouped.length, 1);
  assert.deepEqual(grouped[0].dates, ["2026-12-04", "2026-12-11"]);
  assert.equal(formatDigestDay("2026-12-04"), "Fri, Dec 4");
});

test("recipients are enabled admins only, and sender settings default then save", async () => {
  const { db } = await setup();
  const rec = await listDigestRecipients(db);
  assert.deepEqual(rec.map((r) => r.email).sort(), ["aaron@x.com", "maya@x.com"]);
  const d = await getDigestSettings(db);
  assert.equal(d.from_name, "GravCap Brewing");
  assert.equal(d.from_email, "");
  assert.equal(d.reply_to, "you@example.com");
  const saved = await saveDigestSettings(db, { from_name: "GravCap", from_email: "digest@example.com", reply_to: "you@example.com" });
  assert.equal(saved.from_email, "digest@example.com");
  assert.equal((await getDigestSettings(db)).from_name, "GravCap");
  await assert.rejects(() => saveDigestSettings(db, { reply_to: "not-an-email" }), /valid Reply-To/);
});

test("preview page and API are owners and managers only", async () => {
  const { call } = await setup();
  assert.equal((await call(null, "GET", "/weekly-digest")).status, 401);
  assert.equal((await call("emp", "GET", "/weekly-digest")).status, 403);
  const page = await call("admin", "GET", "/weekly-digest");
  assert.equal(page.status, 200);
  assert.match(page.text, /Weekly digest/);
  assert.match(page.text, /Sender/);
  const mgr = await call("manager", "GET", "/weekly-digest/email");
  assert.equal(mgr.status, 200);
  assert.match(mgr.text, /Competitor events/);
  const api = await call("admin", "GET", "/api/weekly-digest");
  assert.equal(api.status, 200);
  assert.equal(api.body.settings.reply_to, "you@example.com");
  assert.deepEqual(api.body.sections, ["competitor-events"]);
  assert.equal(api.body.readiness.live, false);
  const empApi = await call("emp", "GET", "/api/weekly-digest");
  assert.equal(empApi.status, 403);
  const saved = await call("admin", "PUT", "/api/weekly-digest/settings", { from_name: "GravCap Brewing", from_email: "", reply_to: "aaron@x.com" });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.settings.reply_to, "aaron@x.com");
});

test("test send is refused until Brevo and From are set, then uses Brevo", async () => {
  const { env, call } = await setup();
  const no = await call("admin", "POST", "/api/weekly-digest/test", {});
  assert.equal(no.status, 409);
  assert.match(no.body.error, /BREVO_API_KEY|From address|isn't set up/i);
  env.BREVO_API_KEY = "xkeysib-test";
  await saveDigestSettings(env.DB, { from_email: "digest@example.com" });
  const sends = [];
  env.EMAIL_FETCH = async (url, init) => {
    sends.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ messageId: "<m1@brevo>" }), { status: 201 });
  };
  const yes = await call("admin", "POST", "/api/weekly-digest/test", {});
  assert.equal(yes.status, 200);
  assert.equal(yes.body.to, "aaron@x.com");
  assert.match(yes.body.subject, /^\[TEST\] GravCap weekly digest/);
  assert.equal(sends.length, 1);
  assert.equal(sends[0].url, "https://api.brevo.com/v3/smtp/email");
  assert.equal(sends[0].body.sender.email, "digest@example.com");
  assert.equal(sends[0].body.replyTo.email, "you@example.com");
  assert.equal(sends[0].body.to[0].email, "aaron@x.com");
});

test("cron sends once per Monday 8 AM window, and does nothing when not configured", async () => {
  const { env } = await setup();
  const monday8est = new Date("2026-12-07T13:05:00Z");
  const skipCfg = await maybeSendWeeklyDigest(env, monday8est);
  assert.equal(skipCfg.skipped, "not-configured");
  env.BREVO_API_KEY = "k";
  await saveDigestSettings(env.DB, { from_email: "digest@example.com" });
  const sends = [];
  env.EMAIL_FETCH = async (_u, init) => {
    sends.push(JSON.parse(init.body).to[0].email);
    return new Response(JSON.stringify({ messageId: `<m${sends.length}@brevo>` }), { status: 201 });
  };
  const first = await maybeSendWeeklyDigest(env, monday8est);
  assert.equal(first.status, "sent");
  assert.equal(first.sent, 2);
  assert.deepEqual(sends.sort(), ["aaron@x.com", "maya@x.com"]);
  const again = await maybeSendWeeklyDigest(env, new Date("2026-12-07T13:20:00Z"));
  assert.equal(again.skipped, "already-sent");
  assert.equal(sends.length, 2);
  const midweek = await maybeSendWeeklyDigest(env, new Date("2026-12-08T13:05:00Z"));
  assert.equal(midweek.skipped, "not-window");
});

test("section registry only includes registered sections that return content", async () => {
  const { db } = await setup();
  const start = digestSections.length;
  let built = 0;
  registerDigestSection({
    id: "test-only-empty",
    title: "Should not appear",
    build: async () => { built++; return null; }
  });
  const digest = await buildDigest({ DB: db, APP_BASE_URL: ORIGIN }, { now: new Date("2026-12-02T16:00:00Z") });
  assert.equal(built, 1);
  assert.ok(!digest.sections.some((s) => s.id === "test-only-empty"));
  assert.ok(!digest.html.includes("Should not appear"));
  assert.equal(digestSections.length, start + 1);
  digestSections.pop(); // don't leak the test section into later tests
});
