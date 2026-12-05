import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { renderMarkup, cleanText, sniffImage, buildEventFeeds, timeFromText, shortWhen, publicContent } from "../src/website-cms.js";

const ORIGIN = "https://app.test";
const MANIFEST = { version: 1, sections: [{ id: "head", label: "Head" }, { id: "events", label: "Events" }], items: [{ k: "events.1", sec: "events", type: "text", label: "Heading", tag: "h2", default: "Hi {there}" }, { k: "top.3", sec: "top", type: "img", src: "img/a.webp", alt: "A" }] };
async function setup() {
  const db = makeDb();
  const env = {
    DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, BUSINESS_TZ: "America/Detroit",
    SITE: { fetch: async (req) => (new URL(req.url).pathname === "/cms-manifest.json" ? Response.json(MANIFEST) : new Response(new Uint8Array([1, 2]), { headers: { "content-type": "image/webp" } })) }
  };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { owner: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Server", "employee") };
  await db.prepare("INSERT INTO passkeys (user_id, credential_id, public_key, name) VALUES (?, 'cred', 'pk', 'iPhone')").bind(ids.owner).run();
  const tok = {}; for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload, { raw, type } = {}) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": type || "application/json", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}) }, body: raw !== undefined ? raw : payload === undefined ? undefined : JSON.stringify(payload) }), env);
    const ct = res.headers.get("content-type") || "";
    return { status: res.status, body: ct.includes("json") ? await res.json() : new Uint8Array(await res.arrayBuffer()), headers: res.headers };
  };
  return { db, env, call };
}
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20, 1, 2, 3, 4]);

test("renderMarkup escapes everything and supports {glow}, **bold**, __italic__ and line breaks", () => {
  assert.equal(renderMarkup("Get {rocked.}"), 'Get <span class="glow">rocked.</span>');
  assert.equal(renderMarkup("**Feature:** a\nb"), "<b>Feature:</b> a<br>b");
  assert.equal(renderMarkup("__x__ <script>alert(1)</script> & \"q\""), "<em>x</em> &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot;");
  assert.equal(renderMarkup('{<img src=x onerror=alert(1)>}'), '<span class="glow">&lt;img src=x onerror=alert(1)&gt;</span>');
});

test("cleanText trims, rejects empty and huge text, null means reset", () => {
  assert.equal(cleanText("  a   b \r\n c "), "a b \n c");
  assert.equal(cleanText(null), null);
  assert.throws(() => cleanText("   "), /empty/);
  assert.throws(() => cleanText("x".repeat(2001)), /2000/);
});

test("sniffImage trusts bytes, not headers", () => {
  assert.equal(sniffImage(WEBP), "image/webp");
  assert.equal(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(sniffImage(new TextEncoder().encode("<svg onload=alert(1)>")), null);
});

test("owner-only: employees and signed-out callers can't read or change the editor", async () => {
  const h = await setup();
  assert.equal((await h.call(null, "GET", "/api/website/cms")).status, 401);
  assert.equal((await h.call("sam", "GET", "/api/website/cms")).status, 403);
  assert.equal((await h.call("sam", "PUT", "/api/website/cms/text", { key: "events.1", value: "x" })).status, 403);
  assert.equal((await h.call("sam", "POST", "/api/website/cms/image/top.3", undefined, { raw: WEBP, type: "image/webp" })).status, 403);
  const ok = await h.call("owner", "GET", "/api/website/cms");
  assert.equal(ok.status, 200);
  assert.equal(ok.body.manifest.items.length, 2);
});

test("text edits publish to the public content endpoint right away; reset removes them", async () => {
  const h = await setup();
  const r = await h.call("owner", "PUT", "/api/website/cms/text", { key: "events.1", value: "Hello {Oxford}" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await h.call("owner", "PUT", "/api/website/cms/text", { key: "head.title", value: "GravCap <Oxford>" });
  const pub = await h.call(null, "GET", "/api/public/website/content");
  assert.equal(pub.status, 200);
  assert.equal(pub.body.v, 1);
  assert.equal(pub.body.texts["events.1"], 'Hello <span class="glow">Oxford</span>');
  assert.equal(pub.body.head.title, "GravCap <Oxford>"); // plain text: the site sets it as text, not HTML
  await h.call("owner", "PUT", "/api/website/cms/text", { key: "events.1", value: null });
  assert.equal((await h.call(null, "GET", "/api/public/website/content")).body.texts["events.1"], undefined);
  assert.equal((await h.call("owner", "PUT", "/api/website/cms/text", { key: "../etc", value: "x" })).status, 400);
});

test("sections can be hidden and shown; head/page can't be hidden", async () => {
  const h = await setup();
  await h.call("owner", "PUT", "/api/website/cms/section", { id: "singles", hidden: true });
  assert.deepEqual((await h.call(null, "GET", "/api/public/website/content")).body.hidden, ["singles"]);
  await h.call("owner", "PUT", "/api/website/cms/section", { id: "singles", hidden: false });
  assert.deepEqual((await h.call(null, "GET", "/api/public/website/content")).body.hidden, []);
  assert.equal((await h.call("owner", "PUT", "/api/website/cms/section", { id: "head", hidden: true })).status, 400);
});

test("photo upload: bytes sniffed, stored once, served immutable, reset cleans up", async () => {
  const h = await setup();
  const bad = await h.call("owner", "POST", "/api/website/cms/image/top.3", undefined, { raw: new TextEncoder().encode("<svg/>"), type: "image/webp" });
  assert.equal(bad.status, 415);
  const up = await h.call("owner", "POST", "/api/website/cms/image/top.3?w=1600&h=1200", undefined, { raw: WEBP, type: "image/webp" });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  await h.call("owner", "PUT", "/api/website/cms/alt", { key: "top.3", value: "New burger" });
  const pub = (await h.call(null, "GET", "/api/public/website/content")).body;
  assert.deepEqual(pub.imgs["top.3"], { src: `/cms/img/${up.body.id}`, alt: "New burger" });
  const img = await h.call(null, "GET", `/api/public/website/img/${up.body.id}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/webp");
  assert.match(img.headers.get("cache-control"), /immutable/);
  assert.deepEqual([...img.body], [...WEBP]);
  await h.call("owner", "DELETE", "/api/website/cms/image/top.3");
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM website_images").first()).n, 0);
  assert.equal((await h.call(null, "GET", `/api/public/website/img/${up.body.id}`)).status, 404);
});

test("events feed: one-time events + GravCap upcoming (minus weekly nights); weekly cards only when switched on", async () => {
  const h = await setup();
  const db = h.db;
  await db.prepare("DELETE FROM community_upcoming_events").run();
  await db.prepare("INSERT INTO event_series (id, freq, interval, weekday, dtstart_local, until_local, title, description, status, is_sample) VALUES (1, 'weekly', 1, 2, '2026-12-01T19:00', NULL, 'Euchre Tuesdays', '$10 buy-in.', 'published', 0)").run();
  await db.prepare("INSERT INTO events (slug, title, starts_local, starts_at, ends_local, status, series_id) VALUES ('e1', 'Euchre Tuesdays', '2026-12-08T19:00', '2026-12-09T00:00:00Z', '2026-12-08T22:00', 'published', 1)").run();
  await db.prepare("INSERT INTO events (slug, title, starts_local, starts_at, status) VALUES ('e2', 'Dueling Pianos', '2026-12-19T20:00', '2026-12-20T01:00:00Z', 'published')").run();
  for (const [url, name, d, t] of [["u1", "Cookie Decorating", "2026-12-12", "Sat, Dec 12 at 1 PM"], ["u2", "Euchre Tuesdays", "2026-12-08", "Tue, Dec 8 at 7 PM"], ["u3", "Old thing", "2026-11-01", "x"]]) {
    await db.prepare("INSERT INTO community_upcoming_events (url, name, category, start_date, date_text, added_at, last_seen_at) VALUES (?, ?, 'GravCap', ?, ?, 'x', 'x')").bind(url, name, d, t).run();
  }
  const now = new Date("2026-12-03T17:00:00Z");
  const f = await buildEventFeeds(h.env, { events_upcoming: "1", events_weekly: "0" }, now);
  assert.deepEqual(f.upcoming_rows.map((r) => r.title), ["Cookie Decorating", "Dueling Pianos"]);
  assert.match(f.upcoming, /<time datetime="2026-12-12T13:00">Sat · Dec 12 · 1 PM<\/time><b>Cookie Decorating<\/b>/);
  assert.equal(f.weekly, null);
  assert.equal(f.weekly_rows[0].when, "Every Tuesday · 7–10 PM");
  const on = await buildEventFeeds(h.env, { events_upcoming: "0", events_weekly: "1" }, now);
  assert.equal(on.upcoming, null);
  assert.match(on.weekly, /<span class="day">Tue<\/span><div><h3>Euchre Tuesdays<\/h3><p class="when">Every Tuesday · 7–10 PM<\/p><p>\$10 buy-in.<\/p>/);
  const pub = await publicContent(h.env, now);
  assert.ok(pub.feeds.upcoming && pub.feeds.note);
});

test("time helpers", () => {
  assert.equal(timeFromText("Sat, Dec 12 at 1 PM"), "13:00");
  assert.equal(timeFromText("Fri at 7:30 pm"), "19:30");
  assert.equal(timeFromText("Today"), "");
  assert.equal(shortWhen("2027-01-03", "12:00"), "Sun · Jan 3 · 12 PM");
});
