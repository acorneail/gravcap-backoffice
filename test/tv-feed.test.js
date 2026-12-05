import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { cleanSpecial, specialShowing, cleanBreaks, cleanVideoLink, birthdayMMDD, buildFeed, DEFAULT_BENEFITS } from "../src/tv-feed.js";
import { utcToLocal, zonedToUtcIso } from "../src/lib/time.js";

const ORIGIN = "https://app.test";

async function setup(extra = {}) {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, EVENT_TICKETS: "0", BUSINESS_TZ: "America/Detroit", ...extra };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Server", "employee") };
  const tok = {}; for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload, headers = {}) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}), ...headers }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body, headers: res.headers };
  };
  return { db, env, call };
}
const inDays = (d) => { const iso = new Date(Date.now() + d * 86400000).toISOString(); return { iso, local: utcToLocal(iso) }; };
async function addEvent(db, { title, days, free = 0, status = "published", sample = 0, series = null, edit = "follows" }) {
  const t = inDays(days);
  return (await db.prepare("INSERT INTO events (slug, title, starts_local, starts_at, status, is_free, is_sample, series_id, series_edit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(title.toLowerCase().replace(/\W+/g, "-") + days, title, t.local, t.iso, status, free, sample, series, edit).run()).meta.last_row_id;
}

test("specials: cleaned, and shown only on their days until their window ends (overnight windows belong to the day they start)", () => {
  const s = cleanSpecial({ title: "  Taco   Tuesday ", price: "$3 tacos", kind: "food", days: [2, 2, 9], start: "16:00", end: "21:00" });
  assert.equal(s.title, "Taco Tuesday"); assert.deepEqual(s.days, [2]); assert.equal(s.active, true); assert.match(s.id, /^[a-f0-9]{12}$/);
  assert.throws(() => cleanSpecial({ title: "" }), /name/);
  assert.throws(() => cleanSpecial({ title: "X", start: "16:00" }), /both/);
  assert.throws(() => cleanSpecial({ title: "X", start: "4pm", end: "6pm" }), /16:00/);
  assert.deepEqual(cleanSpecial({ title: "Daily", days: [0, 1, 2, 3, 4, 5, 6] }).days, []);
  // 2026-12-01 is a Tuesday
  assert.equal(specialShowing(s, { date: "2026-12-01", hhmm: "12:00" }), true);
  assert.equal(specialShowing(s, { date: "2026-12-01", hhmm: "21:00" }), false);
  assert.equal(specialShowing(s, { date: "2026-12-02", hhmm: "12:00" }), false);
  assert.equal(specialShowing({ ...s, active: false }, { date: "2026-12-01", hhmm: "12:00" }), false);
  const late = cleanSpecial({ title: "Late night", days: [5], start: "21:00", end: "01:00" }); // Friday night into Saturday
  assert.equal(specialShowing(late, { date: "2026-12-04", hhmm: "22:00" }), true);
  assert.equal(specialShowing(late, { date: "2026-12-05", hhmm: "00:30" }), true);
  assert.equal(specialShowing(late, { date: "2026-12-05", hhmm: "02:00" }), false);
});

test("breaks: clamped settings; video links must be playable https files, not YouTube pages", () => {
  const b = cleanBreaks({ enabled: 1, every_mode: "minutes", every: 500, secs: 3, videos: [{ title: "Ad", url: "https://cdn.example.com/a.mp4", secs: 999, sound: 1 }] }, { APP_BASE_URL: ORIGIN });
  assert.equal(b.enabled, true); assert.equal(b.every, 60); assert.equal(b.secs, 10);
  assert.equal(b.videos[0].secs, 180); assert.equal(b.videos[0].sound, true); assert.equal(b.videos[0].active, true); assert.equal(b.videos[0].key, null);
  assert.equal(cleanBreaks({}).every_mode, "questions");
  assert.equal(cleanBreaks({ every: 1 }).every, 3);
  assert.throws(() => cleanVideoLink("https://youtu.be/abc", {}), /YouTube/);
  assert.throws(() => cleanVideoLink("http://x.com/a.mp4", {}), /https/);
  assert.throws(() => cleanVideoLink("", {}), /link/);
  assert.equal(cleanVideoLink("/api/public/tv-media/tvmedia/abcdef123456.mp4", { APP_BASE_URL: ORIGIN }), ORIGIN + "/api/public/tv-media/tvmedia/abcdef123456.mp4");
  assert.equal(birthdayMMDD("2", "29"), "02-29"); assert.equal(birthdayMMDD("", ""), null);
  assert.throws(() => birthdayMMDD("4", "31"), /birthday/); assert.throws(() => birthdayMMDD("4", ""), /birthday/);
});

test("feed: free events show, paid events stay hidden with sales off unless the owner puts them on TV; drafts, skipped, canceled and samples never", async () => {
  const h = await setup();
  const free = await addEvent(h.db, { title: "Open Mic", days: 2, free: 1 });
  const paid = await addEvent(h.db, { title: "Comedy Night", days: 3 });
  await addEvent(h.db, { title: "Draft Thing", days: 4, free: 1, status: "draft" });
  await addEvent(h.db, { title: "Canceled Thing", days: 4, free: 1, status: "canceled" });
  await addEvent(h.db, { title: "Sample Thing", days: 4, free: 1, sample: 1 });
  await addEvent(h.db, { title: "Far Away", days: 45, free: 1 });
  let feed = (await h.call(null, "GET", "/api/public/tv-feed")).body;
  assert.deepEqual(feed.ticker.items.filter((i) => i.kind === "event").map((i) => i.title), ["Open Mic"]);
  assert.equal(feed.ticker.items[0].tag, "", "events show title and when only, no Free tag");
  assert.ok(!JSON.stringify(feed).includes("Comedy"), "a paid event hidden from the public page doesn't leak");
  assert.equal(feed.breaks.enabled, false);
  assert.equal(feed.rewards.join_url, ORIGIN + "/rewards");
  assert.deepEqual(feed.rewards.benefits, DEFAULT_BENEFITS, "no amounts until real ones are configured (sample Square tiers are never used)");
  // employees can't change TV settings; owners can put the paid event on TV
  assert.equal((await h.call("sam", "PUT", "/api/tv/show-on-tv", { events: [paid] })).status, 403);
  const st = (await h.call("admin", "GET", "/api/tv/settings")).body;
  assert.deepEqual(st.hidden_events.map((e) => e.title), ["Comedy Night"]);
  assert.equal((await h.call("admin", "PUT", "/api/tv/show-on-tv", { events: [paid, "x", -1] })).body.show_on_tv.events.length, 1);
  feed = (await h.call(null, "GET", "/api/public/tv-feed")).body;
  assert.deepEqual(feed.ticker.items.map((i) => i.title), ["Open Mic", "Comedy Night"]);
  assert.deepEqual(feed.ticker.items.map((i) => i.tag), ["", ""], "neither free nor paid events get a Free tag");
  assert.ok(free > 0);
});

test("feed: ticker only shows events in the next 14 days, Eastern time (from today through that 14th day)", async () => {
  const h = await setup();
  const tz = "America/Detroit";
  const now = new Date("2026-11-26T22:48:00-05:00"); // Thursday evening
  const add = async (title, local) => {
    const iso = zonedToUtcIso(local.slice(0, 10), local.slice(11, 16), tz);
    await h.db.prepare(
      "INSERT INTO events (slug, title, starts_local, starts_at, status, is_free, is_sample) VALUES (?, ?, ?, ?, 'published', 1, 0)"
    ).bind(title.toLowerCase().replace(/\W+/g, "-") + local, title, local, iso).run();
  };
  await add("Tomorrow night", "2026-11-27T17:00");
  await add("On day 14", "2026-12-10T19:00");
  await add("Just after the window", "2026-12-11T00:30");
  await add("Twenty days out", "2026-12-16T19:00"); // would have shown under the old 30-day window
  const feed = await buildFeed(h.env, { now });
  assert.deepEqual(feed.ticker.items.filter((i) => i.kind === "event").map((i) => i.title), ["Tomorrow night", "On day 14"]);
});

test("feed: a paid series ticked once shows every night; with live ticket sales paid events show by themselves", async () => {
  const h = await setup();
  const start = inDays(1).local;
  const sid = (await h.db.prepare("INSERT INTO event_series (freq, weekday, dtstart_local, until_local, title, status) VALUES ('weekly', 1, ?, ?, 'Trivia', 'published')").bind(start, start.slice(0, 10)).run()).meta.last_row_id;
  await addEvent(h.db, { title: "Trivia", days: 1, series: sid });
  await addEvent(h.db, { title: "Trivia", days: 8, series: sid });
  await addEvent(h.db, { title: "Trivia", days: 15, series: sid, edit: "skipped" });
  let feed = await buildFeed(h.env);
  assert.equal(feed.ticker.items.length, 0, "paid series hidden while sales are off");
  await h.call("admin", "PUT", "/api/tv/show-on-tv", { series: [sid] });
  feed = await buildFeed(h.env);
  const shown = (await h.db.prepare("SELECT COUNT(*) n FROM events WHERE series_id = ? AND series_edit != 'skipped' AND status = 'published'").bind(sid).first()).n;
  assert.ok(shown >= 2);
  assert.equal(feed.ticker.items.filter((i) => i.title === "Trivia").length, Math.min(8, shown), "every night but the skipped one");
  const live = await setup({ EVENT_TICKETS: "1" });
  await addEvent(live.db, { title: "Paid Show", days: 2 });
  assert.deepEqual((await buildFeed(live.env)).ticker.items.map((i) => i.title), ["Paid Show"]);
});

test("owner settings round-trip: specials (only today's on the ticker), breaks with videos, rewards ad text", async () => {
  const h = await setup();
  const r = await h.call("admin", "PUT", "/api/tv/specials", { specials: [{ title: "Pint Night", price: "$4 pints", kind: "drink" }, { title: "Off one", active: false }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let feed = (await h.call(null, "GET", "/api/public/tv-feed")).body;
  assert.deepEqual(feed.ticker.items.map((i) => [i.kind, i.title, i.price, i.when]), [["drink", "Pint Night", "$4 pints", "Today"]]);
  assert.equal((await h.call("admin", "PUT", "/api/tv/specials", { specials: [{ title: "" }] })).status, 400);
  const b = await h.call("admin", "PUT", "/api/tv/breaks", { breaks: { enabled: true, every: 8, secs: 25, videos: [{ title: "Holiday ad", url: "https://cdn.example.com/holiday.mp4", secs: 15 }, { title: "Old", url: "https://cdn.example.com/old.mp4", active: false }] } });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  feed = (await h.call(null, "GET", "/api/public/tv-feed")).body;
  const vid0 = b.body.breaks.videos[0].id;
  assert.deepEqual(feed.breaks, { enabled: true, every_mode: "questions", every: 8, secs: 25, rotation: ["video", "rewards", "advertise"], videos: [{ id: vid0, title: "Holiday ad", url: "https://cdn.example.com/holiday.mp4", secs: 15, sound: true }], mode: "rotate", rotate_every: 1,
    schedule: [{ id: `v-${vid0}`, type: "video", freq: "30m", title: "Holiday ad", url: "https://cdn.example.com/holiday.mp4", secs: 15, sound: true }, { id: "rewards", type: "rewards", freq: "1h" }, { id: "advertise", type: "advertise", freq: "2h" }] });
  // per-item frequencies and the picking mode round-trip; junk falls back to the defaults
  const f2 = await h.call("admin", "PUT", "/api/tv/breaks", { breaks: { enabled: true, mode: "timed", rotate_every: 3, freqs: { rewards: "day", advertise: "bogus" }, rotation: [{ type: "video", on: true }, { type: "rewards", on: true }, { type: "advertise", on: false }], videos: [{ title: "A", url: "https://cdn.example.com/a.mp4", freq: "10m" }, { title: "B", url: "https://cdn.example.com/b.mp4", freq: "weekly?" }, { title: "C", url: "https://cdn.example.com/c.mp4", freq: "week", active: false }] } });
  assert.equal(f2.status, 200, JSON.stringify(f2.body));
  feed = (await h.call(null, "GET", "/api/public/tv-feed")).body;
  assert.equal(feed.breaks.mode, "timed"); assert.equal(feed.breaks.rotate_every, 3);
  assert.deepEqual(feed.breaks.schedule.map((x) => [x.type, x.freq]), [["video", "10m"], ["video", "30m"], ["rewards", "day"]]);
  const ed = (await h.call("admin", "GET", "/api/tv/settings")).body.breaks; assert.equal(ed.freqs.advertise, "2h"); assert.deepEqual(ed.videos.map((v) => v.freq), ["10m", "30m", "week"]);
  assert.equal((await h.call("admin", "PUT", "/api/tv/breaks", { breaks: { enabled: true, rotate_every: 99, mode: "weird" } })).body.breaks.rotate_every, 6);
  await h.call("admin", "PUT", "/api/tv/breaks", { breaks: { enabled: true, every: 8, secs: 25, videos: [{ title: "Holiday ad", url: "https://cdn.example.com/holiday.mp4", secs: 15 }, { title: "Old", url: "https://cdn.example.com/old.mp4", active: false }] } });
  assert.equal((await h.call("admin", "PUT", "/api/tv/breaks", { breaks: { videos: [{ url: "https://www.youtube.com/watch?v=x" }] } })).status, 400);
  const rw = await h.call("admin", "PUT", "/api/tv/rewards", { rewards: { headline: "Join GravCap Rewards", benefits: ["$10 off on your birthday", "", "Points on every pint"] } });
  assert.equal(rw.status, 200);
  feed = (await h.call(null, "GET", "/api/public/tv-feed")).body;
  assert.equal(feed.rewards.headline, "Join GravCap Rewards");
  assert.deepEqual(feed.rewards.benefits, ["$10 off on your birthday", "Points on every pint"]);
  assert.equal((await h.call("admin", "PUT", "/api/tv/rewards", { rewards: { join_url: "javascript:alert(1)" } })).status, 400);
  // uploads need R2: without the bucket binding it says so
  const up = await h.call("admin", "POST", "/api/tv/videos/upload", undefined, { "content-type": "video/mp4", "content-length": "10" });
  assert.equal(up.status, 409); assert.match(up.body.error, /R2/);
});

test("uploads with an R2 bucket: stored, served with range support to the trivia TV's origin, deleted when removed", async () => {
  const store = new Map();
  const TV_MEDIA = {
    put: async (k, body, o) => { store.set(k, { bytes: new Uint8Array(await new Response(body).arrayBuffer()), o }); },
    get: async (k, o) => { const s = store.get(k); if (!s) return null; const r = o?.range ? { offset: 2, length: 3 } : null; const bytes = r ? s.bytes.slice(2, 5) : s.bytes; return { body: new Blob([bytes]).stream(), size: s.bytes.length, range: r, httpEtag: '"e"', httpMetadata: s.o.httpMetadata }; },
    delete: async (k) => { store.delete(k); }
  };
  const h = await setup({ TV_MEDIA });
  const res = await worker.fetch(new Request(ORIGIN + "/api/tv/videos/upload", { method: "POST", headers: { origin: ORIGIN, "content-type": "video/mp4", "content-length": "8", cookie: `gc_session=${await createSession(h.db, 1)}` }, body: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) }), h.env);
  const up = await res.json();
  assert.equal(res.status, 201, JSON.stringify(up));
  assert.match(up.key, /^tvmedia\/[a-f0-9]{12}\.mp4$/);
  const path = new URL(up.url).pathname;
  const full = await worker.fetch(new Request(ORIGIN + path), h.env);
  assert.equal(full.status, 200); assert.equal(full.headers.get("cross-origin-resource-policy"), "cross-origin");
  const part = await worker.fetch(new Request(ORIGIN + path, { headers: { range: "bytes=2-4" } }), h.env);
  assert.equal(part.status, 206); assert.equal(part.headers.get("content-range"), "bytes 2-4/8");
  assert.equal((await h.call("admin", "PUT", "/api/tv/breaks", { breaks: { enabled: true, videos: [{ title: "Up", url: up.url, key: up.key }] } })).status, 200);
  assert.equal(store.size, 1);
  await h.call("admin", "PUT", "/api/tv/breaks", { breaks: { enabled: true, videos: [] } });
  assert.equal(store.size, 0, "removed upload is deleted from the bucket");
  assert.equal((await worker.fetch(new Request(ORIGIN + "/api/public/tv-media/tvmedia/../../x"), h.env)).status, 404);
});

test("Rewards Club sign-up (sample Square): joins, says 'already' the second time, validates, honeypot and rate limit", async () => {
  const h = await setup();
  const info = (await h.call(null, "GET", "/api/public/rewards")).body;
  assert.equal(info.sample, true); assert.deepEqual(info.benefits, DEFAULT_BENEFITS);
  assert.equal((await h.call(null, "POST", "/api/public/rewards/join", { first_name: "Jo", phone: "248555", agree: true })).status, 400);
  assert.equal((await h.call(null, "POST", "/api/public/rewards/join", { first_name: "Jo", phone: "2485550199" })).status, 400, "must tick the box");
  assert.equal((await h.call(null, "POST", "/api/public/rewards/join", { first_name: "Jo", phone: "2485550199", agree: true, birthday_month: "13", birthday_day: "1" })).status, 400);
  const j = await h.call(null, "POST", "/api/public/rewards/join", { first_name: "Jo", last_name: "Doe", phone: "(248) 555-0199", agree: true, birthday_month: "7", birthday_day: "4" });
  assert.equal(j.status, 200, JSON.stringify(j.body));
  assert.deepEqual(j.body, { ok: true, already: false, sample: true, program: true });
  const row = await h.db.prepare("SELECT * FROM pos_customers WHERE phone_digits = '2485550199'").first();
  assert.equal(row.member, 1); assert.equal(row.is_example, 1);
  const again = await h.call(null, "POST", "/api/public/rewards/join", { first_name: "Jo", phone: "2485550199", agree: true });
  assert.equal(again.body.already, true);
  const hp = await h.call(null, "POST", "/api/public/rewards/join", { first_name: "Bot", phone: "2485550111", agree: true, website: "spam" });
  assert.equal(hp.status, 200);
  assert.equal(await h.db.prepare("SELECT 1 x FROM pos_customers WHERE phone_digits = '2485550111'").first(), null);
  // 5 tries an hour per connection (two used above count, plus the three that passed validation)
  let last;
  for (let i = 0; i < 5; i++) last = await h.call(null, "POST", "/api/public/rewards/join", { first_name: "Al", phone: `24855502${10 + i}`, agree: true });
  assert.equal(last.status, 429);
});

test("feed: events carry the info the phone ticker's sheet needs; with ticket sales off there is no price and no ticket link", async () => {
  const h = await setup();
  const id = await addEvent(h.db, { title: "Dueling Pianos", days: 2, free: 1 });
  await h.db.prepare("UPDATE events SET description = ?, ends_local = ?, doors_local = ? WHERE id = ?").bind("Two pianos,   one stage.\n Request a song!", inDays(2).local.slice(0, 11) + "23:00", inDays(2).local.slice(0, 11) + "16:30", id).run();
  const ev = (await buildFeed(h.env)).ticker.items.find((i) => i.title === "Dueling Pianos");
  assert.equal(ev.info.id, id);
  assert.equal(ev.info.desc, "Two pianos, one stage. Request a song!");
  assert.match(ev.info.when_long, /^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, \w{3} \d+ · \d+(:\d\d)? (AM|PM) – 11 PM$/);
  assert.equal(ev.info.doors, "4:30 PM");
  assert.equal(ev.info.price, undefined, "tickets off: no price"); assert.equal(ev.info.url, undefined, "tickets off: no buy link");
  assert.equal(ev.tag, "");
  // add to calendar
  const row = await h.db.prepare("SELECT starts_at, ends_at FROM events WHERE id = ?").bind(id).first();
  assert.equal(ev.info.start, new Date(row.starts_at).toISOString()); assert.equal(ev.info.end, new Date(row.ends_at ? Date.parse(row.ends_at) : Date.parse(row.starts_at) + 2 * 3600000).toISOString());
  assert.match(ev.info.place, /^GravCap Brewing, .*Oxford, MI/);
  assert.ok(ev.info.google.startsWith("https://calendar.google.com/calendar/render?action=TEMPLATE") && ev.info.google.includes("Dueling+Pianos") && ev.info.google.includes("Oxford"));
  assert.ok(!ev.info.google.includes("/tickets/event"), "tickets off: no buy link in the calendar details");
  const live = await setup({ EVENT_TICKETS: "1" });
  const pid = await addEvent(live.db, { title: "Paid Show", days: 2 });
  await live.db.prepare("INSERT INTO event_ticket_types (event_id, name, price_cents, qty) VALUES (?, 'GA', 1500, 50), (?, 'VIP', 4000, 5)").bind(pid, pid).run();
  const paidEv = (await buildFeed(live.env)).ticker.items.find((i) => i.title === "Paid Show");
  assert.equal(paidEv.info.price, "From $15"); assert.match(paidEv.info.url, /\/tickets\/event\?e=paid-show2$/);
  const pr = await live.db.prepare("SELECT starts_at, ends_at FROM events WHERE id = ?").bind(pid).first();
  assert.equal(Date.parse(paidEv.info.end) - Date.parse(paidEv.info.start), pr.ends_at ? Date.parse(pr.ends_at) - Date.parse(pr.starts_at) : 2 * 3600000, "no end time = 2 hours");
  assert.ok(decodeURIComponent(paidEv.info.google).includes("/tickets/event?e=paid-show2"), "tickets on: the event page is in the calendar details");
});
