import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import {
  canonTickerSource, listTickerSources, registerTickerSource, getTickerSource,
  weatherItems, pickTeamGames, sportsEventItem, newsItems,
  isHighSchoolSport, sportLabel, parseWildcatsEvents, formatWildcatsWhen, formatGameWhen,
  setTickerFetch, resetTickerCache, TICKER_TTL_MS, OXFORD_MI, WILDCATS_EVENTS_URL, ESPN_SITE, NWS_UA, PRO_TEAMS
} from "../src/tv-ticker-sources.js";

const ORIGIN = "https://app.test";

async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, BUSINESS_TZ: "America/Detroit" };
  const id = (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind("a@x.com", "Aaron", "admin").run()).meta.last_row_id;
  const sam = (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind("sam@x.com", "Sam", "employee").run()).meta.last_row_id;
  await db.prepare("INSERT INTO passkeys (user_id, credential_id, public_key, name) VALUES (?, 'cred', 'pk', 'iPhone')").bind(id).run();
  const tok = { admin: await createSession(db, id), sam: await createSession(db, sam) };
  const call = async (who, method, path, payload) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}) }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  return { db, env, call };
}

test("registry lists events, weather, and sports, and accepts a new source", () => {
  const ids = listTickerSources().map((s) => s.id);
  assert.deepEqual(ids.slice(0, 3), ["events", "weather", "sports"]);
  assert.equal(getTickerSource("events").overlay, false);
  assert.equal(getTickerSource("weather").overlay, true);
  assert.equal(canonTickerSource("Weather"), "weather");
  assert.equal(canonTickerSource("nope"), "");
  registerTickerSource({ id: "testsrc", label: "Test", badge: "Test", fetch: async () => [] });
  const ids2 = listTickerSources().map((s) => s.id);
  assert.equal(ids2.includes("testsrc"), true);
  assert.equal(ids2.includes("cycle"), true);
  assert.ok(ids2.indexOf("cycle") > ids2.indexOf("sports"), "Cycle all sits after the content sources");
  assert.equal(ids2.indexOf("testsrc") < ids2.indexOf("cycle"), true, "a newly registered source is included in the cycle list");
});

test("default ticker is events; only owners/managers can change it; public feed follows the TV", async () => {
  resetTickerCache();
  setTickerFetch(async () => new Response("no", { status: 500 }));
  const h = await setup();
  const pub = await h.call(null, "GET", "/api/public/tv-ticker/1");
  assert.equal(pub.status, 200);
  assert.equal(pub.body.source, "events");
  assert.equal(pub.body.overlay, false);
  assert.deepEqual(pub.body.items, []);
  assert.equal((await h.call(null, "GET", "/api/tv/ticker")).status, 401);
  assert.equal((await h.call("sam", "PUT", "/api/tv/ticker", { tv: 2, source: "weather" })).status, 401);
  const bad = await h.call("admin", "PUT", "/api/tv/ticker", { tv: 2, source: "radio" });
  assert.equal(bad.status, 400);
  const ok = await h.call("admin", "PUT", "/api/tv/ticker", { tv: 2, source: "weather" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.source, "weather");
  const list = await h.call("admin", "GET", "/api/tv/ticker");
  assert.equal(list.status, 200);
  assert.equal(list.body.tvs.find((t) => t.n === 2).source, "weather");
  assert.equal(list.body.tvs.find((t) => t.n === 1).source, "events");
  const w = await h.call(null, "GET", "/api/public/tv-ticker/2");
  assert.equal(w.body.source, "weather");
  assert.equal(w.body.overlay, true);
  assert.equal(w.body.badge, "Weather");
  assert.deepEqual(w.body.items, [], "failed weather fetch shows nothing, not invented items");
  assert.equal((await h.call(null, "GET", "/api/public/tv-ticker/9")).status, 404);
});

test("weatherItems: current conditions plus a 5-day outlook, no invented fields", () => {
  const obs = { properties: { textDescription: "Clear", temperature: { value: 7, unitCode: "wmoUnit:degC" }, windChill: { value: 5.6 }, heatIndex: { value: null } } };
  const forecast = { properties: { periods: [
    { name: "Tonight", isDaytime: false, temperature: 37, shortForecast: "Mostly Cloudy" },
    { name: "Thursday", isDaytime: true, temperature: 55, shortForecast: "Mostly Cloudy" },
    { name: "Thursday Night", isDaytime: false, temperature: 41, shortForecast: "Mostly Cloudy" },
    { name: "Friday", isDaytime: true, temperature: 55, shortForecast: "Light Rain" },
    { name: "Friday Night", isDaytime: false, temperature: 45, shortForecast: "Light Rain" },
    { name: "Saturday", isDaytime: true, temperature: 52, shortForecast: "Cloudy" },
    { name: "Saturday Night", isDaytime: false, temperature: 38, shortForecast: "Cloudy" },
    { name: "Sunday", isDaytime: true, temperature: 49, shortForecast: "Light Rain" },
    { name: "Sunday Night", isDaytime: false, temperature: 37, shortForecast: "Light Rain" },
    { name: "Monday", isDaytime: true, temperature: 43, shortForecast: "Chance Light Rain" },
    { name: "Monday Night", isDaytime: false, temperature: 27, shortForecast: "Mostly Cloudy" }
  ] } };
  const items = weatherItems(obs, forecast);
  assert.equal(items[0].title, "Oxford 45° F, Clear");
  assert.match(items[0].when, /Feels like 42°/);
  assert.equal(items[1].title, "Tonight: Mostly Cloudy, 37°");
  const days = items.filter((i) => /High /.test(i.title));
  assert.equal(days.length, 5);
  assert.match(days[0].title, /Thursday: Mostly Cloudy, High 55°, Low 41°/);
  assert.match(days[4].title, /Monday: Chance Light Rain, High 43°, Low 27°/);
  assert.deepEqual(weatherItems(null, { properties: { periods: [] } }), []);
});

function ev({ date, state, completed, home, away, homeScore, awayScore, shortDetail, timeValid = true }) {
  return {
    date, timeValid, shortName: `${away} @ ${home}`,
    competitions: [{
      date,
      status: { type: { state, completed, shortDetail, description: completed ? "Final" : (state === "in" ? "In Progress" : "Scheduled") } },
      competitors: [
        { homeAway: "home", team: { abbreviation: home, nickname: home === "DET" ? "Lions" : home, displayName: home }, score: homeScore == null ? null : { value: homeScore, displayValue: String(homeScore) } },
        { homeAway: "away", team: { abbreviation: away, nickname: away === "DET" ? "Lions" : away, displayName: away }, score: awayScore == null ? null : { value: awayScore, displayValue: String(awayScore) } }
      ]
    }]
  };
}
const lions = PRO_TEAMS[0];

test("pickTeamGames: live score, otherwise last final plus next kickoff; no fake scores", () => {
  const now = new Date("2026-12-02T20:00:00-05:00");
  const final = ev({ date: "2026-11-26T18:00Z", state: "post", completed: true, home: "DET", away: "CHI", homeScore: 35, awayScore: 39, shortDetail: "Final" });
  const next = ev({ date: "2026-12-06T18:00Z", state: "pre", completed: false, home: "ATL", away: "DET", shortDetail: "12/6 - 1:00 PM EST" });
  const picked = pickTeamGames([final, next], lions, { now });
  assert.equal(picked[0].title, "Lions 35, CHI 39");
  assert.equal(picked[0].when, "Final");
  assert.equal(picked[0].tag, "NFL");
  assert.equal(picked[1].title, "Lions at ATL");
  assert.match(picked[1].when, /Sun 1:00 PM/);
  const live = ev({ date: "2026-12-06T18:00Z", state: "in", completed: false, home: "ATL", away: "DET", homeScore: 10, awayScore: 14, shortDetail: "Q3 5:42" });
  const onlyLive = pickTeamGames([final, live], lions, { now });
  assert.equal(onlyLive.length, 1);
  assert.equal(onlyLive[0].title, "Lions 14, ATL 10");
  assert.equal(onlyLive[0].when, "Q3 5:42");
  const blank = ev({ date: "2026-11-26T18:00Z", state: "post", completed: true, home: "DET", away: "CHI" });
  assert.equal(sportsEventItem(blank, lions), null, "a final with no score is omitted, not invented");
});

test("newsItems keeps real headlines and drops empties", () => {
  const items = newsItems({ articles: [{ headline: "Jahmyr Gibbs making case for MVP" }, { title: "" }, { headline: "Wagner brings veteran presence" }] }, lions, { limit: 2 });
  assert.deepEqual(items.map((i) => i.title), ["Jahmyr Gibbs making case for MVP", "Wagner brings veteran presence"]);
  assert.equal(items[0].tag, "Lions");
  assert.deepEqual(newsItems({ articles: [] }, lions), []);
});

test("Wildcats parser keeps high-school events and skips middle school; past games with a start time drop off", () => {
  assert.equal(isHighSchoolSport("Basketball (Boys V)"), true);
  assert.equal(isHighSchoolSport("Basketball (Boys F)"), true);
  assert.equal(isHighSchoolSport("Basketball (Boys 7th Grade - Gold)"), false);
  assert.equal(isHighSchoolSport("Wrestling (MS)"), false);
  assert.equal(sportLabel("Basketball (Boys V)"), "Boys basketball");
  assert.equal(sportLabel("Basketball (Boys JV)"), "Boys JV basketball");
  assert.equal(sportLabel("Hockey (Boys V)"), "Boys hockey");
  const html = `<table><tbody>
    <tr><td><h4 class="fw-bold my-auto">Wrestling (Boys V)</h4></td>
      <td><p class="my-0">John Glenn High School <span data-bs-toggle="tooltip" title="Away Game">(A)</span></p><p class="my-0">Quad</p></td>
      <td><p class="m-0">Wed, Dec. 2 2026</p><p class="m-0">12:00 PM EST</p></td><td><p class="my-0">John Glenn High School</p></td></tr>
    <tr><td><h4 class="fw-bold my-auto">Basketball (Boys V)</h4></td>
      <td><p class="my-0">Wylie E Groves High School <span data-bs-toggle="tooltip" title="Away Game">(A)</span></p></td>
      <td><p class="m-0">Wed, Dec. 2 2026</p><p class="m-0">7:00 PM EST</p></td><td></td></tr>
    <tr><td><h4 class="fw-bold my-auto">Basketball (Boys 7th Grade - Gold)</h4></td>
      <td><p class="my-0">Clarkston Junior High School (Gold) <span title="Home Game">(H)</span></p></td>
      <td><p class="m-0">Wed, Dec. 2 2026</p><p class="m-0">4:00 PM EST</p></td><td></td></tr>
    <tr><td><h4 class="fw-bold my-auto">Bowling (Girls V)</h4></td>
      <td><p class="my-0">Southfield HS for the Arts &amp; Technology <span title="Home Game">(H)</span></p><p class="my-0">Match</p></td>
      <td><p class="m-0">Thu, Dec. 3 2026</p><p class="m-0">3:30 PM EST</p></td><td></td></tr>
    <tr><td><h4 class="fw-bold my-auto">Basketball (Boys V)</h4></td>
      <td><p class="my-0">Port Huron Northern High School <span title="Away Game">(A)</span></p></td>
      <td><p class="m-0">Sat, Dec. 5 2026</p><p class="m-0">TBD</p></td><td></td></tr>
  </tbody></table>`;
  const now = new Date("2026-12-02T20:00:00-05:00"); // 8 PM ET: noon wrestling is over, 7 PM basketball is live/recent
  const items = parseWildcatsEvents(html, { now });
  const titles = items.map((i) => i.title);
  assert.equal(titles.some((t) => /7th Grade|Clarkston/.test(t)), false);
  assert.equal(titles.some((t) => /John Glenn/.test(t)), false, "the noon wrestling match has already ended");
  assert.ok(titles.some((t) => /Boys basketball at Wylie E Groves/.test(t)));
  assert.ok(titles.some((t) => /Girls bowling vs Southfield/.test(t)));
  assert.ok(titles.some((t) => /Port Huron Northern/.test(t)));
  assert.equal(formatWildcatsWhen("Wed, Dec. 2 2026", "12:00 PM EST", now), null);
  assert.ok(formatGameWhen("2026-12-06T18:00:00Z", { now }).includes("Sun"));
});

test("public sports ticker uses ESPN and the Wildcats schedule, and caches the result", async () => {
  resetTickerCache();
  let hits = 0;
  const nowIso = "2026-12-02T20:00:00-05:00";
  setTickerFetch(async (url, opts) => {
    hits++;
    const u = String(url);
    const ua = opts?.headers?.["user-agent"];
    if (u.includes("api.weather.gov")) assert.equal(ua, NWS_UA);
    if (u.includes("site.api.espn.com")) assert.match(ua, /GravCapBrewingTV/);
    if (u.includes("/football/nfl/teams/det/schedule")) {
      return json({ events: [
        ev({ date: "2026-11-26T18:00Z", state: "post", completed: true, home: "DET", away: "CHI", homeScore: 35, awayScore: 39, shortDetail: "Final" }),
        ev({ date: "2026-12-06T18:00Z", state: "pre", completed: false, home: "ATL", away: "DET" })
      ] });
    }
    if (u.includes("/news")) return json({ articles: [{ headline: "Lions ready for Atlanta" }] });
    if (u.includes("/teams/") && u.includes("/schedule")) return json({ events: [] });
    if (u === WILDCATS_EVENTS_URL || u.includes("oxfordathletics.org")) {
      return new Response(`<table><tbody><tr><td><h4>Hockey (Boys V)</h4></td><td><p class="my-0">Cap City <span title="Away Game">(A)</span></p></td><td><p class="m-0">Fri, Dec. 4 2026</p><p class="m-0">7:30 PM EST</p></td><td></td></tr></tbody></table>`, { headers: { "content-type": "text/html" } });
    }
    return new Response("no", { status: 404 });
  });
  const h = await setup();
  await h.call("admin", "PUT", "/api/tv/ticker", { tv: 3, source: "sports" });
  const a = await h.call(null, "GET", "/api/public/tv-ticker/3");
  assert.equal(a.body.source, "sports");
  assert.ok(a.body.items.some((i) => i.title === "Lions 35, CHI 39"));
  assert.ok(a.body.items.some((i) => i.title === "Lions at ATL"));
  assert.ok(a.body.items.some((i) => /Lions ready for Atlanta/.test(i.title)));
  assert.ok(a.body.items.some((i) => /wildcats boys hockey at cap city/i.test(i.title)));
  const before = hits;
  const b = await h.call(null, "GET", "/api/public/tv-ticker/3");
  assert.deepEqual(b.body.items, a.body.items);
  assert.equal(hits, before, "second read is served from the 12-minute cache");
  assert.ok(TICKER_TTL_MS >= 10 * 60 * 1000 && TICKER_TTL_MS <= 15 * 60 * 1000);
  assert.equal(OXFORD_MI.name, "Oxford, MI");
  assert.ok(ESPN_SITE.includes("site.api.espn.com"));
});

test("Cycle all is a valid per-TV choice and returns every rotating source; empty feeds stay listed for the TV to skip", async () => {
  resetTickerCache();
  setTickerFetch(async (url) => {
    const u = String(url);
    if (u.includes("oxfordathletics.org")) return new Response("<table><tbody></tbody></table>", { headers: { "content-type": "text/html" } });
    return new Response("no", { status: 500 });
  });
  const h = await setup();
  const ok = await h.call("admin", "PUT", "/api/tv/ticker", { tv: 4, source: "cycle" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.source, "cycle");
  assert.equal(ok.body.label, "Cycle all");
  const pub = await h.call(null, "GET", "/api/public/tv-ticker/4");
  assert.equal(pub.status, 200);
  assert.equal(pub.body.source, "cycle");
  assert.equal(pub.body.cycle, true);
  assert.equal(pub.body.overlay, true);
  const ids = (pub.body.feeds || []).map((f) => f.id);
  assert.ok(ids.includes("events") && ids.includes("weather") && ids.includes("sports"));
  assert.equal(ids.includes("cycle"), false, "Cycle all is a mode, not a source in the rotation");
  assert.ok(ids.includes("testsrc"), "sources registered later are included automatically");
  assert.equal((await h.call("admin", "GET", "/api/tv/ticker")).body.tvs.find((t) => t.n === 4).source, "cycle");
});

function json(obj) { return new Response(JSON.stringify(obj), { headers: { "content-type": "application/json" } }); }
