import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { thinCheck, cleanNight, FORMATS } from "../src/trivia-nights.js";
import { dateInTz, addDays } from "../src/lib/time.js";

const ORIGIN = "https://app.test";
const TOKEN = "svc-token-for-tests-0123456789";

async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, TRIVIA_SERVICE_TOKEN: TOKEN };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Server", "employee") };
  const tok = {}; for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload, extra = {}) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { ...(extra.noOrigin ? {} : { origin: ORIGIN }), "content-type": "application/json", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}), ...(extra.headers || {}) }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  const svc = (path, token = TOKEN) => call(null, "GET", path, undefined, { noOrigin: true, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { db, call, svc };
}
const today = () => dateInTz(new Date());
const inDays = (n) => addDays(today(), n);
const night = (o = {}) => ({ name: "Movie Night", date: inDays(3), start: "19:00", end: "22:00", format: "classic", genre: "movies", ...o });

test("cleanNight: times become exact Eastern moments, past midnight rolls to the next day, bad input is rejected", () => {
  const n = cleanNight({ date: "2026-12-04", start: "19:00", end: "22:00", format: "classic", genre: "movies" }, "2026-11-26");
  assert.equal(n.startUtc, "2026-12-05T00:00:00.000Z"); // 7 PM EST = midnight UTC
  assert.equal(n.endUtc, "2026-12-05T03:00:00.000Z");
  assert.equal(n.name, "Movies Night");
  const late = cleanNight({ date: "2026-12-04", start: "21:00", end: "01:00", format: "tf", genre: "mixed", name: " Late <b>night</b> " }, "2026-11-26");
  assert.equal(late.endUtc, "2026-12-05T06:00:00.000Z"); assert.equal(late.name, "Late bnight/b"); assert.equal(late.genre, "mixed");
  const summer = cleanNight({ date: "2027-07-10", start: "19:00", end: "22:00", format: "classic" }, "2026-11-26");
  assert.equal(summer.startUtc, "2027-07-10T23:00:00.000Z"); // daylight time: 7 PM EDT = 11 PM UTC
  const bad = (o, re) => assert.throws(() => cleanNight({ date: "2026-12-04", start: "19:00", end: "22:00", format: "classic", ...o }, "2026-11-26"), re);
  bad({ date: "2026-11-25" }, /passed/); bad({ date: "nope" }, /date/); bad({ start: "7pm" }, /start/); bad({ end: "19:20" }, /30 minutes/); bad({ end: "19:00" }, /12 hours/);
  bad({ format: "poker" }, /format/); bad({ genre: "cooking" }, /topic/); bad({ questions: 0 }, /whole number/); bad({ questions: 31 }, /1 to 30/);
  assert.equal(cleanNight({ date: "2026-12-04", start: "19:00", end: "22:00", format: "bar", questions: 5 }, "2026-11-26").questions, null);
});

test("thinCheck warns when a topic doesn't have enough approved questions for a format", () => {
  const tally = [{ qtype: "mc", genre: "movies", n: 14 }, { qtype: "mc", genre: "music", n: 3 }, { qtype: "tf", genre: "movies", n: 2 }, { qtype: "decade", genre: "movies", n: 4 }, { qtype: "mc", genre: "local", n: 40 }];
  assert.equal(thinCheck("classic", "movies", null, tally).level, "ok");
  assert.equal(thinCheck("classic", "music", null, tally).level, "thin");
  assert.match(thinCheck("classic", "music", null, tally).message, /Only 3 approved Music questions for Tap Room Classic \(it uses 10\)/);
  assert.equal(thinCheck("ladder", "movies", null, tally).level, "ok");
  assert.equal(thinCheck("ladder", "movies", 12, tally).available, 14);
  assert.equal(thinCheck("survival", "movies", null, tally).level, "thin", "14 approved, it uses 15");
  assert.equal(thinCheck("survival", "movies", 14, tally).level, "ok");
  assert.equal(thinCheck("tf", "movies", null, tally).level, "thin");
  assert.equal(thinCheck("tf", "mixed", null, tally).available, 2);
  assert.equal(thinCheck("bar", "movies", null, tally).available, 18);
  assert.equal(thinCheck("bar", "music", null, tally).level, "thin"); assert.match(thinCheck("bar", "music", null, tally).message, /every topic/);
  assert.equal(thinCheck("board", "movies", null, tally).level, "info");
  assert.equal(thinCheck("emoji", "mixed", null, []).level, "thin");
  assert.ok(FORMATS.length === 12 && new Set(FORMATS.map((f) => f.id)).size === 12);
});

test("owner schedule: create, list, edit, delete; employees are locked out", async () => {
  const h = await setup();
  assert.equal((await h.call("sam", "GET", "/api/trivia/nights")).status, 403);
  assert.equal((await h.call("sam", "POST", "/api/trivia/nights", night())).status, 403);
  assert.equal((await h.call(null, "GET", "/api/trivia/nights")).status, 401);
  const c = await h.call("admin", "POST", "/api/trivia/nights", night());
  assert.equal(c.status, 201); assert.equal(c.body.status, "upcoming"); assert.equal(c.body.format_name, "Tap Room Classic"); assert.equal(c.body.when, "7:00 PM – 10:00 PM ET");
  assert.equal(c.body.check.level, "thin", "nothing approved yet (no bank loaded): warns, still saves");
  const c2 = await h.call("admin", "POST", "/api/trivia/nights", night({ date: inDays(10), format: "bar", name: "", genre: "mixed", start: "18:00", end: "23:30" }));
  assert.equal(c2.status, 201); assert.equal(c2.body.name, "Trivia Night");
  const l = (await h.call("admin", "GET", "/api/trivia/nights")).body;
  assert.deepEqual(l.nights.map((n) => n.id), [c.body.id, c2.body.id]); assert.equal(l.live, null); assert.equal(l.formats.length, 12); assert.equal(l.genres[0].id, "mixed");
  const e = await h.call("admin", "PUT", `/api/trivia/nights/${c.body.id}`, night({ genre: "music", end: "23:00" }));
  assert.equal(e.status, 200); assert.equal(e.body.genre_label, "Music"); assert.equal(e.body.end, "23:00");
  assert.equal((await h.call("admin", "PUT", "/api/trivia/nights/9999", night())).status, 404);
  assert.equal((await h.call("admin", "DELETE", `/api/trivia/nights/${c2.body.id}`)).status, 200);
  assert.equal((await h.call("admin", "GET", "/api/trivia/nights")).body.nights.length, 1);
  assert.equal((await h.call("admin", "DELETE", `/api/trivia/nights/${c2.body.id}`)).status, 404);
});

test("owner schedule: nights can't overlap, but back-to-back is fine", async () => {
  const h = await setup();
  assert.equal((await h.call("admin", "POST", "/api/trivia/nights", night())).status, 201);
  const clash = await h.call("admin", "POST", "/api/trivia/nights", night({ start: "21:00", end: "23:00", name: "Other" }));
  assert.equal(clash.status, 409); assert.match(clash.body.error, /overlaps “Movie Night”/);
  assert.equal((await h.call("admin", "POST", "/api/trivia/nights", night({ start: "22:00", end: "23:00", name: "Next" }))).status, 201);
  const mine = (await h.call("admin", "GET", "/api/trivia/nights")).body.nights[0];
  assert.equal((await h.call("admin", "PUT", `/api/trivia/nights/${mine.id}`, night({ name: "Same slot, renamed" }))).status, 200, "editing a night doesn't clash with itself");
});

test("a night that is over can't be edited, and a live one shows as live", async () => {
  const h = await setup();
  const now = Date.now(), iso = (ms) => new Date(ms).toISOString();
  const ins = (name, s, e) => h.db.prepare("INSERT INTO trivia_nights (name, night_date, start_time, end_time, start_utc, end_utc, format, genre) VALUES (?, ?, '19:00', '22:00', ?, ?, 'classic', 'movies')").bind(name, today(), iso(s), iso(e)).run();
  const past = (await ins("Old", now - 7200e3, now - 3600e3)).meta.last_row_id; await ins("Now", now - 600e3, now + 3600e3);
  assert.equal((await h.call("admin", "PUT", `/api/trivia/nights/${past}`, night())).status, 400);
  const l = (await h.call("admin", "GET", "/api/trivia/nights")).body;
  assert.equal(l.live.name, "Now"); assert.equal(l.nights.find((n) => n.name === "Old").status, "past"); assert.equal(l.nights.find((n) => n.name === "Old").check, null);
});

test("service endpoint: shared secret only, absolute times, only nights that haven't long ended", async () => {
  const h = await setup();
  const c = (await h.call("admin", "POST", "/api/trivia/nights", night({ format: "ladder", questions: 12 }))).body;
  assert.equal((await h.svc("/api/trivia/service/nights", null)).status, 401);
  assert.equal((await h.svc("/api/trivia/service/nights", "wrong-token-wrong-token-wrong!")).status, 401);
  assert.equal((await h.call("admin", "GET", "/api/trivia/service/nights", undefined, { noOrigin: true })).status, 401, "a login isn't enough");
  const r = await h.svc("/api/trivia/service/nights");
  assert.equal(r.status, 200); assert.ok(r.body.now > 0);
  assert.deepEqual(r.body.nights.map((n) => ({ ...n, start_ms: typeof n.start_ms, end_ms: typeof n.end_ms })), [{ id: String(c.id), name: "Movie Night", format: "ladder", genre: "movies", questions: 12, start_ms: "number", end_ms: "number" }]);
  assert.equal(r.body.nights[0].end_ms - r.body.nights[0].start_ms, 3 * 3600e3);
  await h.db.prepare("INSERT INTO trivia_nights (name, night_date, start_time, end_time, start_utc, end_utc, format) VALUES ('Ancient', '2020-01-01', '19:00', '22:00', '2020-01-01T00:00:00.000Z', '2020-01-01T03:00:00.000Z', 'tf')").run();
  assert.equal((await h.svc("/api/trivia/service/nights")).body.nights.length, 1);
});

test("check endpoint reports the live count from approved questions", async () => {
  const h = await setup();
  assert.equal((await h.call("admin", "POST", "/api/trivia/import")).status, 200);
  const ok = await h.call("admin", "GET", "/api/trivia/nights/check?format=classic&genre=movies");
  assert.equal(ok.status, 200); assert.ok(ok.body.available > 0); assert.ok(["ok", "thin"].includes(ok.body.level));
  assert.equal((await h.call("admin", "GET", "/api/trivia/nights/check?format=classic&genre=zzz")).status, 400);
  assert.equal((await h.call("admin", "GET", "/api/trivia/nights/check?format=zzz")).status, 400);
});

import { cleanHoursInput, hoursWindows, SUGGESTED_HOURS } from "../src/trivia-nights.js";
const week = (o = {}) => Array.from({ length: 7 }, (_, i) => o[i] === undefined ? { open: "16:00", close: "23:00" } : o[i]);

test("bar hours: validation and exact Eastern windows (including after-midnight closes and daylight time)", () => {
  assert.equal(cleanHoursInput({ days: week({ 1: null }) })[1], null);
  assert.deepEqual(cleanHoursInput({ days: week() })[0], { open: "16:00", close: "23:00" });
  const bad = (days, re) => assert.throws(() => cleanHoursInput({ days }), re);
  bad(null, /seven days/); bad(week().slice(0, 6), /seven days/); bad(week({ 2: { open: "4pm", close: "23:00" } }), /Tuesday/);
  bad(week({ 5: { open: "16:00", close: "16:00" } }), /same/); bad(week({ 5: { open: "16:00", close: "16:30" } }), /at least an hour/);
  // 2026-12-04 is a Friday; Friday 4 PM to 2 AM = 21:00Z to 07:00Z next day (EST)
  const w = hoursWindows(week({ 5: { open: "16:00", close: "02:00" }, 6: null }), "2026-12-04");
  const fri = w.find((x) => x.start_ms === Date.parse("2026-12-04T21:00:00.000Z"));
  assert.equal(fri.end_ms, Date.parse("2026-12-05T07:00:00.000Z"));
  assert.ok(!w.some((x) => new Date(x.start_ms).toISOString().startsWith("2026-12-05T21")), "Saturday is closed");
  assert.ok(w.some((x) => x.start_ms === Date.parse("2026-12-03T21:00:00.000Z")), "yesterday's window is included, so a bar open past midnight is still known");
  const summer = hoursWindows(week(), "2027-07-10").find((x) => x.start_ms === Date.parse("2027-07-10T20:00:00.000Z")); // 4 PM EDT
  assert.ok(summer);
  assert.equal(SUGGESTED_HOURS.length, 7);
});

test("bar hours: owner sets, reads and clears them; the trivia app gets absolute windows; unset means always on", async () => {
  const h = await setup();
  assert.equal((await h.call("sam", "GET", "/api/trivia/hours")).status, 403);
  assert.equal((await h.call("sam", "PUT", "/api/trivia/hours", { days: week() })).status, 403);
  const g0 = (await h.call("admin", "GET", "/api/trivia/hours")).body;
  assert.equal(g0.configured, false); assert.equal(g0.open_now, true); assert.equal(g0.suggested.length, 7);
  assert.equal((await h.svc("/api/trivia/service/nights")).body.hours, null, "unset: the trivia app runs Quickfire all the time");
  assert.equal((await h.call("admin", "PUT", "/api/trivia/hours", { days: week({ 3: { open: "9", close: "x" } }) })).status, 400);
  const set = await h.call("admin", "PUT", "/api/trivia/hours", { days: week({ 0: null }) });
  assert.equal(set.status, 200); assert.equal(set.body.configured, true); assert.equal(set.body.days[0], null); assert.deepEqual(set.body.days[2], { open: "16:00", close: "23:00" });
  const svc = (await h.svc("/api/trivia/service/nights")).body;
  assert.ok(Array.isArray(svc.hours.windows) && svc.hours.windows.length >= 7 && svc.hours.windows.every((w) => w.end_ms > w.start_ms));
  const allDay = await h.call("admin", "PUT", "/api/trivia/hours", { days: week({ 0: { open: "00:00", close: "23:59" }, 1: { open: "00:00", close: "23:59" }, 2: { open: "00:00", close: "23:59" }, 3: { open: "00:00", close: "23:59" }, 4: { open: "00:00", close: "23:59" }, 5: { open: "00:00", close: "23:59" }, 6: { open: "00:00", close: "23:59" } }) });
  assert.equal(allDay.body.open_now, true, "open round the clock"); assert.ok(allDay.body.closes_ms > Date.now());
  const closed = await h.call("admin", "PUT", "/api/trivia/hours", { days: week({ 0: null, 1: null, 2: null, 3: null, 4: null, 5: null, 6: null }) });
  assert.equal(closed.body.open_now, false); assert.equal(closed.body.next_open_ms, null);
  const cleared = await h.call("admin", "DELETE", "/api/trivia/hours");
  assert.equal(cleared.body.configured, false); assert.equal((await h.svc("/api/trivia/service/nights")).body.hours, null);
});
