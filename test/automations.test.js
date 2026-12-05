import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import {
  robotsAllows, parseRssEvents, parseIcsEvents, findItemPrice, diffMenu, norm, htmlToText,
  runCompetitorCheck, runLocalEvents, runFlagEmail, decideMenuChange, decideLocalEvent, signupRewardSummary,
  acceptFlagResult, flagToken, runScheduledAutomations, CRON_WEEKLY, CRON_FLAGS, pageKey
} from "../src/automations.js";
import { buildDigest } from "../src/weekly-digest.js";

const ORIGIN = "https://app.test";
function stubFetch(map) {
  const calls = [];
  const f = async (url) => {
    calls.push(String(url));
    const hit = map[String(url)];
    if (!hit) return new Response("nope", { status: 404 });
    if (hit instanceof Error) throw hit;
    return new Response(hit.body, { status: hit.status || 200, headers: { "content-type": hit.type || "text/html" } });
  };
  f.calls = calls;
  return f;
}
async function baseDb() {
  const db = makeDb();
  await db.prepare("DELETE FROM competitor_menu_items").run();
  await db.prepare("DELETE FROM competitors").run();
  await db.prepare("INSERT INTO competitors (id, name, website, menu_url, sort_order) VALUES ('hg', 'HomeGrown', 'https://www.hg.test/', 'https://www.hg.test/food', 1), ('vb', 'Victoria', 'https://vb.test/', '', 2)").run();
  const add = (c, cat, item, price, url) => db.prepare("INSERT INTO competitor_menu_items (competitor_id, category, item, price, source_url) VALUES (?, ?, ?, ?, ?)").bind(c, cat, item, price, url).run();
  await add("hg", "food", "Pretzel Bites & Beer Cheese", 13.5, "https://www.hg.test/food");
  await add("hg", "food", "Spin Dip", 14.5, "https://www.hg.test/food");
  await add("hg", "food", "Falafel", 14.5, "https://www.hg.test/food");
  await add("hg", "beer", "Oxford Ale", 7, "https://www.yelp.com/biz/hg");
  await add("vb", "food", "Walleye", 28, "https://vb.test/menu.jpg");
  await add("vb", "food", "Ribeye", 42, "https://vb.test/private/menu");
  return db;
}

test("robots.txt: groups, wildcards, $ and the 'block everyone but search engines' pattern", () => {
  const lib = "User-agent: *\nAllow: /core/*.css$\nDisallow: /admin/\n\nUser-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nAllow: /";
  assert.equal(robotsAllows(lib, "/events/feed/ical"), false);
  const wix = "User-agent: *\nAllow: /\nDisallow: *?lightbox=\n\nUser-agent: PetalBot\nDisallow: /";
  assert.equal(robotsAllows(wix, "/food"), true);
  assert.equal(robotsAllows(wix, "/food?lightbox=1"), false);
  const ch = "User-agent: *\nDisallow: /calendar/action*\nDisallow: /*?\nAllow: /*.css";
  assert.equal(robotsAllows(ch, "/events/feed/"), true);
  assert.equal(robotsAllows(ch, "/?mec-ical-feed=1"), false);
  assert.equal(robotsAllows("User-agent: GravCapBot\nDisallow: /\n\nUser-agent: *\nAllow: /", "/x"), false);
  assert.equal(robotsAllows("", "/x"), true);
  assert.equal(robotsAllows("User-agent: *\nDisallow: /a\nAllow: /a/b", "/a/b/c"), true);
});

test("RSS (Modern Events Calendar) and iCal parsing", () => {
  const rss = `<rss><channel><item><title>Soup and Sweet Stroll!</title><link>https://dda.test/e/1/</link><guid isPermaLink="false">https://dda.test/?p=1</guid>
    <description><![CDATA[<img src="x"> Sample soups &amp; treats.]]></description><mec:startDate>2026-12-04</mec:startDate><mec:startHour>4:30 pm</mec:startHour><mec:endDate>2026-12-04</mec:endDate></item>
    <item><title>No mec</title><link>https://dda.test/e/2/</link><pubDate>Sat, 12 Dec 2026 11:00:00 -0500</pubDate></item></channel></rss>`;
  const r = parseRssEvents(rss);
  assert.equal(r.length, 2);
  assert.deepEqual([r[0].name, r[0].start_date, r[0].start_time, r[0].summary], ["Soup and Sweet Stroll!", "2026-12-04", "16:30", "Sample soups & treats."]);
  assert.equal(r[1].start_date, "2026-12-12");
  const ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:1\r\nSUMMARY:Tree Lighting\\, Downtown\r\nDTSTART:20261205T000000Z\r\nLOCATION:Main St\r\nURL:https://x.test/e/1\r\n  23\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:2\r\nSUMMARY:All day\r\nDTSTART;VALUE=DATE:20261220\r\nEND:VEVENT\r\nEND:VCALENDAR";
  const e = parseIcsEvents(ics);
  assert.deepEqual([e[0].name, e[0].start_date, e[0].start_time, e[0].url], ["Tree Lighting, Downtown", "2026-12-04", "19:00", "https://x.test/e/1 23"]);
  assert.deepEqual([e[1].start_date, e[1].start_time], ["2026-12-20", ""]);
});

test("menu matching: price next to the name, units ignored, removals only when most items matched, AI items must be on the page", () => {
  const t = norm(htmlToText("<li>Pretzel Bites &amp; Beer Cheese <span>$14.00</span></li><li>Spin Dip 14.50</li><li>Wings 10 wings 16</li><li>Smash Burger 15</li>"));
  assert.deepEqual(findItemPrice(t, "Pretzel Bites & Beer Cheese").prices, [14]);
  assert.equal(findItemPrice(t, "Wings").prices[0], 16);
  assert.equal(findItemPrice(t, "Falafel").found, false);
  const stored = [{ id: 1, item: "Pretzel Bites & Beer Cheese", price: 13.5, category: "food" }, { id: 2, item: "Spin Dip", price: 14.5, category: "food" }, { id: 3, item: "Falafel", price: 14.5, category: "food" }];
  const d = diffMenu(stored, t, [{ item: "Smash Burger", price: 15, category: "food" }, { item: "Lobster Roll", price: 30, category: "food" }]);
  const kinds = d.changes.map((c) => `${c.change_type}:${c.item}`).sort();
  assert.deepEqual(kinds, ["new:Smash Burger", "price:Pretzel Bites & Beer Cheese", "removed:Falafel"]);
  const few = diffMenu(stored, norm("Spin Dip 14.50"), []);
  assert.equal(few.reliable, false);
  assert.equal(few.changes.length, 0);
  assert.equal(pageKey("https://x.test/menu?item=a#b"), "https://x.test/menu");
});

test("competitor recheck: own site only, robots respected, photos flagged, changes pending until accepted", async () => {
  const db = await baseDb();
  const fetchStub = stubFetch({
    "https://www.hg.test/robots.txt": { body: "User-agent: *\nAllow: /", type: "text/plain" },
    "https://www.hg.test/food": { body: "<h1>Food</h1>" + "<p>Starters and more menu words here for length.</p>".repeat(6) + "<li>Pretzel Bites &amp; Beer Cheese $14.00</li><li>Spin Dip $14.50</li><li>Falafel $14.50</li><li>Smash Burger $15.00</li>" },
    "https://vb.test/robots.txt": { body: "User-agent: *\nDisallow: /private/", type: "text/plain" },
    "https://vb.test/menu.jpg": { body: "jpg", type: "image/jpeg" }
  });
  const env = { DB: db, AUTOMATION_FETCH: fetchStub, AI: { run: async () => ({ response: { items: [{ item: "Smash Burger", price: 15, category: "food" }, { item: "Made Up Item", price: 9 }] } }) } };
  const r = await runCompetitorCheck(env, { via: "manual" });
  assert.ok(!fetchStub.calls.some((u) => u.includes("yelp")), "never fetches platform pages");
  assert.ok(!fetchStub.calls.includes("https://vb.test/private/menu"), "robots-disallowed page not fetched");
  const pages = r.competitors.flatMap((c) => c.pages.map((p) => `${p.status}`)).sort();
  assert.deepEqual(pages, ["changed", "image", "not_own_site", "robots_blocked"]);
  const ch = (await db.prepare("SELECT change_type, item, old_price, new_price, status FROM competitor_menu_changes ORDER BY item").all()).results;
  assert.deepEqual(ch.map((c) => `${c.change_type}:${c.item}:${c.new_price}`), ["price:Pretzel Bites & Beer Cheese:14", "new:Smash Burger:15"]);
  const flags = (await db.prepare("SELECT kind, ref, url FROM automation_flags ORDER BY url").all()).results;
  assert.deepEqual(flags.map((f) => f.url), ["https://vb.test/menu.jpg", "https://vb.test/private/menu"]);
  // second run: no duplicate pending changes or flags
  await runCompetitorCheck(env, { via: "manual" });
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM competitor_menu_changes").first()).n, 2);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM automation_flags").first()).n, 2);
  const price = await db.prepare("SELECT id FROM competitor_menu_changes WHERE change_type = 'price'").first();
  await decideMenuChange(env, { name: "Aaron" }, price.id, "accept");
  assert.equal((await db.prepare("SELECT price FROM competitor_menu_items WHERE item = 'Pretzel Bites & Beer Cheese'").first()).price, 14);
  const nw = await db.prepare("SELECT id FROM competitor_menu_changes WHERE change_type = 'new'").first();
  await decideMenuChange(env, { name: "Aaron" }, nw.id, "accept");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM competitor_menu_items WHERE item = 'Smash Burger'").first()).n, 1);
  await assert.rejects(decideMenuChange(env, { name: "Aaron" }, nw.id, "accept"), /Already reviewed/);
});

test("local events: feeds into a pending list; approve copies into Community events (Local)", async () => {
  const db = makeDb();
  const rss = `<rss><channel><item><title>Soup Stroll</title><link>https://downtownoxford.info/events/soup/</link><guid>g1</guid><mec:startDate>2026-12-04</mec:startDate><mec:startHour>4:30 pm</mec:startHour></item>
    <item><title>Past</title><link>https://downtownoxford.info/events/past/</link><guid>g0</guid><mec:startDate>2026-11-01</mec:startDate></item></channel></rss>`;
  const env = { DB: db, AUTOMATION_FETCH: stubFetch({
    "https://downtownoxford.info/robots.txt": { body: "User-agent: *\nCrawl-Delay: 20", type: "text/plain" },
    "https://downtownoxford.info/events/feed/": { body: rss, type: "application/rss+xml" },
    "https://downtownlakeorion.org/robots.txt": { body: "User-agent: *\nDisallow: /wp-admin/", type: "text/plain" },
    "https://downtownlakeorion.org/events/feed/": { body: "<rss><channel></channel></rss>", type: "application/rss+xml" },
    "https://lapeerareachamber.org/robots.txt": { body: "User-agent: *\nDisallow: /events/", type: "text/plain" }
  }) };
  const now = new Date("2026-12-03T17:00:00Z");
  const r = await runLocalEvents(env, { via: "manual", now });
  const by = Object.fromEntries(r.sources.map((s) => [s.town, s]));
  assert.equal(by.Oxford.new_pending, 1);
  assert.equal(by["Lake Orion"].upcoming, 0);
  assert.equal(by.Lapeer.status, "robots_blocked");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM automation_flags WHERE kind = 'event_source'").first()).n, 1);
  await runLocalEvents(env, { via: "manual", now });
  const pend = (await db.prepare("SELECT * FROM local_event_candidates WHERE status = 'pending'").all()).results;
  assert.equal(pend.length, 1);
  assert.equal(pend[0].start_time, "16:30");
  await decideLocalEvent(env, { name: "Aaron" }, pend[0].uid, "approve");
  const cue = await db.prepare("SELECT * FROM community_upcoming_events WHERE category = 'Local'").first();
  assert.equal(cue.name, "Soup Stroll");
  assert.equal(cue.date_text, "Fri, Dec 4 at 4:30 PM");
  assert.equal(cue.location, "Oxford");
});

test("signup + reward summary, and both show up in the weekly digest", async () => {
  const db = makeDb();
  await db.prepare("INSERT INTO website_signups (form, email, source) VALUES ('newsletter', 'pat@x.com', 'website')").run();
  await db.prepare("INSERT INTO guest_accounts (phone_digits, first_name, points) VALUES ('2485551234', 'Jo', 140), ('2485550000', 'Al', 20), ('2485559999', 'Ex', 145)").run();
  await db.prepare("UPDATE guest_accounts SET is_example = 1 WHERE first_name = 'Ex'").run();
  const s = await signupRewardSummary(db);
  assert.equal(s.new_count, 1);
  assert.deepEqual(s.close_to_reward.map((g) => [g.first_name, g.phone_last4, g.gap, g.next_reward]), [["Jo", "1234", 10, "Fries + a soft drink"]]);
  const d = await buildDigest({ DB: db, APP_BASE_URL: ORIGIN });
  const ids = d.sections.map((x) => x.id);
  assert.ok(ids.includes("website-signups") && ids.includes("rewards-close"), ids.join(","));
});

test("flag email: queued until email is set up, one batched email, switch turns it off; signed result link", async () => {
  const db = makeDb();
  await db.prepare("INSERT INTO automation_flags (kind, ref, title, url, reason) VALUES ('competitor_menu', 'homegrown', 'HomeGrown menu (PDF)', 'https://x.test/m.pdf', 'PDF')").run();
  await db.prepare("INSERT INTO automation_flags (kind, ref, title, url, reason) VALUES ('event_source', 'lapeer-chamber', 'Lapeer events', 'https://x.test/e', 'blocked')").run();
  const sent = [];
  const env = { DB: db, APP_BASE_URL: ORIGIN, TOKEN_ENC_KEY: "k", EMAIL_FETCH: async (u, init) => { sent.push(JSON.parse(init.body)); return Response.json({ messageId: "m1" }); } };
  const r1 = await runFlagEmail(env, { via: "manual" });
  assert.equal(r1.skipped, "email-not-set-up");
  assert.equal(r1.queued, 2);
  env.BREVO_API_KEY = "x";
  await db.prepare("UPDATE settings SET value = 'bot@gravcap.test' WHERE key = 'digest_from_email'").run();
  const r2 = await runFlagEmail(env, { via: "cron", period: "2026-12-07" });
  assert.equal(r2.flags, 2);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to[0].email, "you@example.com");
  assert.match(sent[0].textContent, /\/api\/public\/automation\/flags\/1\?t=[a-f0-9]{32}/);
  assert.equal((await runFlagEmail(env, { via: "cron" })).skipped, "nothing-flagged");
  await db.prepare("UPDATE settings SET value = '0' WHERE key = 'flag_email_enabled'").run();
  assert.equal((await runFlagEmail(env, {})).skipped, "turned-off");

  await db.prepare("INSERT INTO competitors (id, name) VALUES ('homegrown', 'HG') ON CONFLICT DO NOTHING").run();
  const f = await db.prepare("SELECT * FROM automation_flags WHERE id = 1").first();
  await assert.rejects(acceptFlagResult(env, 1, "bad", { items: [] }), /isn't valid/);
  const t = await flagToken(env, f);
  const ok = await acceptFlagResult(env, 1, t, { items: [{ item: "Brand New Nachos", price: 12, category: "food" }] });
  assert.equal(ok.queued, 1);
  assert.equal((await db.prepare("SELECT source_kind, status FROM competitor_menu_changes WHERE item = 'Brand New Nachos'").first()).source_kind, "bot");
  await assert.rejects(acceptFlagResult(env, 1, t, { resolve: "again" }), /Already handled/);
  const f2 = await db.prepare("SELECT * FROM automation_flags WHERE id = 2").first();
  const ev = await acceptFlagResult(env, 2, await flagToken(env, f2), { events: [{ name: "Christmas Parade", start_date: "2026-12-04", start_time: "18:00" }] });
  assert.equal(ev.queued, 1);
  assert.equal((await db.prepare("SELECT town FROM local_event_candidates WHERE name = 'Christmas Parade'").first()).town, "Lapeer");
});

test("owner-only automation routes; public result route needs a valid signature", async () => {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, TOKEN_ENC_KEY: "k" };
  const sam = (await db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES ('s@x.com', 'Sam', 'employee', 'x')").run()).meta.last_row_id;
  const own = (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES ('a@x.com', 'Aaron', 'admin', 'x', datetime('now'))").run()).meta.last_row_id;
  await db.prepare("INSERT INTO passkeys (user_id, credential_id, public_key, name) VALUES (?, 'c', 'p', 'iPhone')").bind(own).run();
  const call = async (uid, method, path, body, headers = {}) => {
    const cookie = uid ? `gc_session=${await createSession(db, uid)}` : "";
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { "content-type": "application/json", ...(headers.noOrigin ? {} : { origin: ORIGIN }), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined }), env);
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  assert.equal((await call(sam, "GET", "/api/automation/overview")).status, 403);
  assert.equal((await call(sam, "PUT", "/api/automation/settings", { flag_email_enabled: false })).status, 403);
  assert.equal((await call(sam, "POST", "/api/automation/run/competitors")).status, 403);
  const ov = await call(own, "GET", "/api/automation/overview");
  assert.equal(ov.status, 200, JSON.stringify(ov.body));
  assert.equal(ov.body.flag_email.to, "you@example.com");
  assert.equal(ov.body.sources.length, 3);
  assert.equal((await call(own, "PUT", "/api/automation/settings", { flag_email_enabled: false })).status, 200);
  await db.prepare("INSERT INTO automation_flags (kind, ref, title, url, reason) VALUES ('competitor_menu', 'homegrown', 'x', 'u', 'r')").run();
  assert.equal((await call(null, "POST", "/api/public/automation/flags/1?t=nope", { resolve: "x" }, { noOrigin: true })).status, 403);
});

test("weekly cron runs each job once per week; other crons untouched", async () => {
  const db = makeDb();
  const env = { DB: db, AUTOMATION_FETCH: stubFetch({}) };
  const now = new Date("2026-12-07T11:00:00Z");
  const a = await runScheduledAutomations(env, CRON_WEEKLY, now);
  assert.ok(a.competitors.run_id && a.local_events.run_id);
  const b = await runScheduledAutomations(env, CRON_WEEKLY, now);
  assert.equal(b.competitors.skipped, "already-ran");
  assert.equal(b.local_events.skipped, "already-ran");
  assert.equal((await runScheduledAutomations(env, CRON_FLAGS, now)).flag_email.skipped !== undefined, true);
  assert.equal(await runScheduledAutomations(env, "* * * * *", now), null);
});

test("price diff: a bare count after the name ('5 courses') isn't read as a new price; '$5' or a close number is", async () => {
  const { diffMenu, norm } = await import("../src/automations.js");
  const stored = [{ id: 1, item: "Beer Pairing Dinner", price: 85, category: "special" }];
  assert.equal(diffMenu(stored, norm("Beer Pairing Dinner 5 chef-created courses"), []).changes.length, 0);
  assert.equal(diffMenu(stored, norm("Beer Pairing Dinner $95 per person"), [])[ "changes"][0].new_price, 95);
  assert.equal(diffMenu(stored, norm("Beer Pairing Dinner 90 per person"), []).changes[0].new_price, 90);
});
