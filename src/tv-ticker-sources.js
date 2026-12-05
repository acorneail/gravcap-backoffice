// Per-TV ticker source switcher. One ticker per TV, never two.
// The existing events & specials ticker (gravcap-trivia's bottom strip, from /api/public/tv-feed)
// stays the default and is unchanged. Weather and Sports are rendered on the /tv/N page instead,
// covering the game's own strip so a second ticker never appears. New sources register here.
import { HttpError, json, readJson } from "./lib/http.js";
import { clientIp, writeAudit } from "./lib/auth.js";
import { dateInTz, DEFAULT_TZ } from "./lib/time.js";
import { switcherUser, TV_COUNT } from "./tv-switcher.js";
import { buildFeed } from "./tv-feed.js";

export const TICKER_TTL_MS = 12 * 60 * 1000; // 10–15 minutes
export const TICKER_STALE_MS = 6 * 60 * 60 * 1000;
export const OXFORD_MI = { lat: 42.8247, lon: -83.2647, name: "Oxford, MI" };
export const NWS_UA = "GravCapBrewingTV/1.0 (https://gravcap-backoffice.gravcapbrewing.workers.dev)";
export const ESPN_UA = "Mozilla/5.0 (compatible; GravCapBrewingTV/1.0)";
export const WILDCATS_EVENTS_URL = "https://oxfordathletics.org/Events";
export const ESPN_SITE = "https://site.api.espn.com/apis/site/v2/sports";
const KEY = { assign: "tv_ticker", cache: "tv_ticker_cache" };
const NOSTORE = { "cache-control": "no-store" };
const TZ = DEFAULT_TZ;

export const PRO_TEAMS = [
  { id: "lions", name: "Lions", sport: "football", league: "nfl", team: "det", tag: "NFL" },
  { id: "redwings", name: "Red Wings", sport: "hockey", league: "nhl", team: "det", tag: "NHL" },
  { id: "pistons", name: "Pistons", sport: "basketball", league: "nba", team: "det", tag: "NBA" },
  { id: "tigers", name: "Tigers", sport: "baseball", league: "mlb", team: "det", tag: "MLB" }
];

const sources = new Map();
let fetchFn = globalThis.fetch.bind(globalThis);
const mem = new Map(); // key -> { at, items }

export function setTickerFetch(fn) { fetchFn = fn || globalThis.fetch.bind(globalThis); }
export function resetTickerCache() { mem.clear(); }

/** Register a ticker source. id is the value stored per TV; fetch(ctx) returns ticker items. */
export function registerTickerSource(def) {
  if (!def || !def.id) throw new Error("Ticker source needs an id.");
  sources.set(String(def.id), {
    id: String(def.id),
    label: String(def.label || def.id),
    badge: String(def.badge || def.label || def.id),
    overlay: def.overlay !== false && String(def.id) !== "events",
    mode: !!def.mode,
    fetch: typeof def.fetch === "function" ? def.fetch : async () => []
  });
  return sources.get(String(def.id));
}
/** Content sources only (not menu modes like Cycle all). Future registerTickerSource entries are included automatically. */
export function rotatingSources() {
  return [...sources.values()].filter((s) => !s.mode);
}
export function listTickerSources() {
  const rows = [...rotatingSources(), ...[...sources.values()].filter((s) => s.mode)];
  return rows.map(({ id, label, badge, overlay }) => ({ id, label, badge, overlay }));
}
export function getTickerSource(id) { return sources.get(String(id || "")) || sources.get("events"); }
export function canonTickerSource(id) {
  const s = String(id || "").trim().toLowerCase();
  return sources.has(s) ? s : "";
}

function line(v, max) { return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max); }
function itemOf({ kind, title, price = "", when = "", tag = "" }) {
  const t = line(title, 80);
  if (!t) return null;
  return { kind: line(kind, 16) || "special", title: t, price: line(price, 24), when: line(when, 40), tag: line(tag, 16) };
}

async function getJson(db, key, fallback) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  if (!r) return fallback;
  try { return JSON.parse(r.value) ?? fallback; } catch { return fallback; }
}
async function putJson(db, key, value) {
  await db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, JSON.stringify(value)).run();
}

export async function tickerMap(db) {
  const a = await getJson(db, KEY.assign, {});
  const out = {};
  for (let n = 1; n <= TV_COUNT; n++) out[n] = canonTickerSource(a[n]) || "events";
  return out;
}
export async function setTvTicker(db, n, source) {
  const id = canonTickerSource(source);
  if (!id) throw new HttpError(400, "Pick a ticker from the list.");
  const a = await tickerMap(db);
  a[n] = id;
  const stored = {};
  for (let i = 1; i <= TV_COUNT; i++) stored[i] = a[i];
  await putJson(db, KEY.assign, stored);
  return a;
}

async function cached(env, key, loader) {
  const now = Date.now();
  const hit = mem.get(key);
  if (hit && now - hit.at < TICKER_TTL_MS) return hit.items;
  try {
    const items = await loader();
    const rec = { at: now, items: Array.isArray(items) ? items : [] };
    mem.set(key, rec);
    if (env?.DB) {
      const disk = await getJson(env.DB, KEY.cache, {});
      disk[key] = rec;
      await putJson(env.DB, KEY.cache, disk).catch(() => {});
    }
    return rec.items;
  } catch (e) {
    if (hit?.items?.length) return hit.items;
    if (env?.DB) {
      const disk = (await getJson(env.DB, KEY.cache, {}))[key];
      if (disk?.items && now - (disk.at || 0) < TICKER_STALE_MS) {
        mem.set(key, { at: disk.at, items: disk.items });
        return disk.items;
      }
    }
    throw e;
  }
}

function uaFor(url) {
  try { return new URL(url).hostname === "api.weather.gov" ? NWS_UA : ESPN_UA; } catch { return ESPN_UA; }
}
async function get(url, { headers = {}, accept } = {}) {
  const res = await fetchFn(url, { headers: { accept: accept || "application/json", "user-agent": uaFor(url), ...headers } });
  if (!res.ok) throw new Error(`${url} ${res.status}`);
  const typ = (res.headers.get("content-type") || "").toLowerCase();
  if (typ.includes("json")) return res.json();
  if ((accept || "").includes("json") && !typ.includes("html") && !typ.includes("text/plain")) return res.json();
  return res.text();
}

function cToF(c) {
  if (c == null || !Number.isFinite(Number(c))) return null;
  return Math.round(Number(c) * 9 / 5 + 32);
}
function nwsValue(v) {
  if (v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "object" && v.value != null && Number.isFinite(Number(v.value))) return Number(v.value);
  return null;
}

/** Turn NWS observation + forecast JSON into ticker items. Exported for tests. */
export function weatherItems(obs, forecast, { now = new Date() } = {}) {
  const items = [];
  const p = obs?.properties || obs;
  const tempF = cToF(nwsValue(p?.temperature));
  const feelF = cToF(nwsValue(p?.windChill)) ?? cToF(nwsValue(p?.heatIndex));
  const desc = line(p?.textDescription, 40);
  if (tempF != null || desc) {
    let title = `Oxford ${tempF != null ? `${tempF}° F` : ""}`.trim();
    if (desc) title = title === "Oxford" ? `Oxford ${desc}` : `${title}, ${desc}`;
    const extra = feelF != null && tempF != null && Math.abs(feelF - tempF) >= 3 ? `Feels like ${feelF}°` : "";
    const it = itemOf({ kind: "weather", title, when: extra || "Now", tag: "Now" });
    if (it) items.push(it);
  }
  const periods = Array.isArray(forecast?.properties?.periods) ? forecast.properties.periods : (Array.isArray(forecast) ? forecast : []);
  let i = 0;
  if (periods[0] && periods[0].isDaytime === false) {
    const nite = periods[0];
    const t = nwsValue(nite.temperature);
    const it = itemOf({ kind: "weather", title: `${nite.name}: ${line(nite.shortForecast, 40)}${t != null ? `, ${t}°` : ""}`, tag: line(nite.name, 12) });
    if (it) items.push(it);
    i = 1;
  }
  let days = 0;
  for (; i < periods.length && days < 5; i++) {
    const day = periods[i];
    if (day.isDaytime === false) continue;
    const night = periods[i + 1] && periods[i + 1].isDaytime === false ? periods[i + 1] : null;
    const hi = nwsValue(day.temperature);
    const lo = niteOr(night);
    const bits = [line(day.shortForecast, 40)];
    if (hi != null) bits.push(`High ${hi}°`);
    if (lo != null) bits.push(`Low ${lo}°`);
    const it = itemOf({ kind: "weather", title: `${day.name}: ${bits.filter(Boolean).join(", ")}`, tag: line(String(day.name).split(" ")[0], 12) });
    if (it) items.push(it);
    days++;
  }
  return items;
  function niteOr(night) { return night ? nwsValue(night.temperature) : null; }
}

async function fetchWeather(env) {
  return cached(env, "weather", async () => {
    const points = await get(`https://api.weather.gov/points/${OXFORD_MI.lat},${OXFORD_MI.lon}`, { accept: "application/geo+json" });
    const forecastUrl = points?.properties?.forecast;
    const stationsUrl = points?.properties?.observationStations;
    if (!forecastUrl) throw new Error("NWS forecast URL missing.");
    const forecast = await get(forecastUrl, { accept: "application/geo+json" });
    let obs = null;
    if (stationsUrl) {
      try {
        const list = await get(stationsUrl, { accept: "application/geo+json" });
        const id = list?.features?.[0]?.properties?.stationIdentifier;
        if (id) obs = await get(`https://api.weather.gov/stations/${id}/observations/latest`, { accept: "application/geo+json" });
      } catch { /* current conditions optional; still show the 5-day */ }
    }
    return weatherItems(obs, forecast);
  });
}

function espnScore(c) {
  const s = c?.score;
  if (s == null || s === "") return "";
  if (typeof s === "object") return String(s.displayValue ?? (Number.isFinite(Number(s.value)) ? Math.round(Number(s.value)) : "")).trim();
  return String(s).trim();
}
function competitorName(c) {
  return line(c?.team?.nickname || c?.team?.shortDisplayName || c?.team?.abbreviation || c?.team?.displayName, 24);
}
function eventState(ev) {
  const c = (ev?.competitions || ev?.competition || [])[0] || ev?.competitions || {};
  const typ = c?.status?.type || ev?.status?.type || {};
  return { comp: c, typ, state: typ.state || "", completed: typ.completed === true, detail: typ.shortDetail || typ.detail || typ.description || typ.name || "" };
}

export function formatGameWhen(iso, { now = new Date(), timeValid = true, tz = TZ } = {}) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  const today = dateInTz(now, tz);
  const day = dateInTz(d, tz);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(d);
  const [y, m, dd] = today.split("-").map(Number);
  const tmr = new Date(Date.UTC(y, m - 1, dd + 1)).toISOString().slice(0, 10);
  const clock = timeValid !== false
    ? new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(d)
    : "";
  const dayLabel = day === today ? "Today" : day === tmr ? "Tomorrow" : weekday;
  return clock ? `${dayLabel} ${clock}` : dayLabel;
}

/** One ESPN schedule event -> a ticker item, or null. */
export function sportsEventItem(ev, team, { now = new Date() } = {}) {
  const { comp, typ, state, completed, detail } = eventState(ev);
  const comps = comp?.competitors || [];
  if (!comps.length) return null;
  const us = comps.find((c) => String(c.team?.abbreviation || "").toLowerCase() === "det" || String(c.team?.id) === String(team.espnId || "")) || comps.find((c) => (c.team?.displayName || "").toLowerCase().includes(team.name.toLowerCase().split(" ").pop())) || comps[0];
  const them = comps.find((c) => c !== us) || comps[1] || comps[0];
  const usName = team.name;
  const themName = competitorName(them) || "Opponent";
  const usScore = espnScore(us);
  const themScore = espnScore(them);
  const away = us?.homeAway === "away";
  const vs = away ? `${usName} at ${themName}` : `${usName} vs ${themName}`;
  if (state === "in" && (usScore || themScore || detail)) {
    return itemOf({ kind: "score", title: usScore || themScore ? `${usName} ${usScore || "0"}, ${themName} ${themScore || "0"}` : vs, when: detail || "Live", tag: team.tag });
  }
  if (completed && (usScore || themScore)) {
    return itemOf({ kind: "score", title: `${usName} ${usScore || "0"}, ${themName} ${themScore || "0"}`, when: detail || "Final", tag: team.tag });
  }
  if (state === "pre" || (!completed && !usScore && !themScore)) {
    const when = formatGameWhen(ev.date || comp?.date, { now, timeValid: ev.timeValid !== false });
    return itemOf({ kind: "score", title: vs, when, tag: team.tag });
  }
  return null;
}

/** Pick the live game, else the latest final plus the next scheduled game. */
export function pickTeamGames(events, team, { now = new Date() } = {}) {
  const list = Array.isArray(events) ? events : [];
  const parsed = list.map((ev) => ({ ev, ...eventState(ev), at: Date.parse(ev?.date || ev?.competitions?.[0]?.date || "") }));
  const live = parsed.find((p) => p.state === "in");
  const done = parsed.filter((p) => p.completed).sort((a, b) => (b.at || 0) - (a.at || 0));
  const upcoming = parsed.filter((p) => !p.completed && p.state !== "in" && (p.state === "pre" || Number.isFinite(p.at))).sort((a, b) => (a.at || 0) - (b.at || 0));
  const out = [];
  if (live) out.push(sportsEventItem(live.ev, team, { now }));
  else if (done[0]) out.push(sportsEventItem(done[0].ev, team, { now }));
  if (upcoming[0]) out.push(sportsEventItem(upcoming[0].ev, team, { now }));
  return out.filter(Boolean);
}

export function newsItems(payload, team, { limit = 1 } = {}) {
  const arts = Array.isArray(payload?.articles) ? payload.articles : [];
  const items = [];
  for (const a of arts) {
    if (items.length >= limit) break;
    const title = line(a?.headline || a?.title, 80);
    if (!title) continue;
    items.push(itemOf({ kind: "news", title, tag: team.name }));
  }
  return items.filter(Boolean);
}

function mergeEvents(schedule, board) {
  const byId = new Map();
  const noId = [];
  for (const ev of schedule || []) {
    if (ev?.id != null && ev.id !== "") byId.set(String(ev.id), ev);
    else if (ev) noId.push(ev);
  }
  for (const ev of board || []) {
    if (ev?.id == null || ev.id === "") { if (ev) noId.push(ev); continue; }
    const prev = byId.get(String(ev.id));
    byId.set(String(ev.id), prev ? { ...prev, ...ev, competitions: ev.competitions || prev.competitions } : ev);
  }
  return [...byId.values(), ...noId];
}
async function fetchProTeam(team) {
  const base = `${ESPN_SITE}/${team.sport}/${team.league}/teams/${team.team}`;
  const [sched, board, news] = await Promise.all([
    get(`${base}/schedule`).catch(() => null),
    get(`${ESPN_SITE}/${team.sport}/${team.league}/scoreboard`).catch(() => null),
    get(`${ESPN_SITE}/${team.sport}/${team.league}/news?team=${team.team}&limit=5`).catch(() => null)
  ]);
  const events = mergeEvents(sched?.events || [], board?.events || []);
  const items = pickTeamGames(events, team);
  const raw = Array.isArray(news?.articles) ? news.articles : [];
  const named = raw.filter((a) => {
    const t = `${a?.headline || ""} ${a?.description || ""}`.toLowerCase();
    return t.includes(team.name.toLowerCase()) || t.includes("detroit");
  });
  items.push(...newsItems({ articles: named.length ? named : [] }, team, { limit: 1 }));
  return items;
}

const MS_RE = /7th grade|8th grade|middle school|\(ms\)|\bms\b|msvma|curriculum night|performing arts|powerlifting practice/i;
const SPORT_RE = /baseball|basketball|bowling|cheer|cross country|football|golf|hockey|lacrosse|soccer|softball|swim|tennis|track|volleyball|wrestling|\bski\b/i;

export function isHighSchoolSport(calendar) {
  const s = String(calendar || "");
  if (!s || MS_RE.test(s)) return false;
  return SPORT_RE.test(s);
}
export function sportLabel(calendar) {
  const raw = decodeHtml(calendar);
  const m = raw.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (!m) return raw;
  const sport = m[1].replace(/^Competitive\s+/i, "").replace(/\s*&\s*Diving/i, "").trim();
  const bits = m[2].trim().split(/\s+/);
  let lvl = "";
  if (/^(V|JV|F)$/i.test(bits[bits.length - 1])) lvl = bits.pop();
  const who = bits.join(" ");
  const lvlWord = { V: "", JV: "JV", F: "freshman" }[lvl.toUpperCase()] ?? lvl;
  return [who, lvlWord, sport.toLowerCase()].filter(Boolean).join(" ");
}
function decodeHtml(s) {
  return String(s || "")
    .replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, "\"")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
}
function stripTags(s) { return decodeHtml(String(s || "").replace(/<[^>]+>/g, " ")); }
function shortSchool(name) {
  return stripTags(name)
    .replace(/\s*\((H|A)\)\s*$/i, "")
    .replace(/\s+(Community\s+)?High School\b/i, "")
    .replace(/\s+Junior High School\b/i, "")
    .trim();
}

/** Parse the public EventLink table on oxfordathletics.org/Events. No scores are on that page. */
export function parseWildcatsEvents(html, { now = new Date(), limit = 8 } = {}) {
  const body = String(html || "").match(/<tbody[\s\S]*?<\/tbody>/i);
  if (!body) return [];
  const rows = body[0].match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
  const items = [];
  for (const row of rows) {
    if (items.length >= limit) break;
    const tds = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    if (tds.length < 3) continue;
    const calendar = stripTags(tds[0].match(/<h4\b[^>]*>([\s\S]*?)<\/h4>/i)?.[1] || tds[0]);
    if (!isHighSchoolSport(calendar)) continue;
    const eventHtml = tds[1];
    const ha = /title="Away Game"|\(A\)/i.test(eventHtml) ? "A" : /title="Home Game"|\(H\)/i.test(eventHtml) ? "H" : "";
    const opponent = shortSchool(eventHtml.match(/<p class="my-0">([\s\S]*?)<\/p>/i)?.[1] || eventHtml);
    const extra = stripTags((eventHtml.match(/<p class="my-0">[\s\S]*?<\/p>\s*<p class="my-0">([\s\S]*?)<\/p>/i) || [])[1] || "");
    const dateLine = stripTags((tds[2].match(/<p class="m-0">([\s\S]*?)<\/p>/i) || [])[1] || tds[2]);
    const timeLine = stripTags((tds[2].match(/<p class="m-0">[\s\S]*?<\/p>\s*<p class="m-0">([\s\S]*?)<\/p>/i) || [])[1] || "");
    if (!opponent && !calendar) continue;
    const when = formatWildcatsWhen(dateLine, timeLine, now);
    if (when === null) continue; // already over
    const vs = ha === "A" ? `at ${opponent}` : ha === "H" ? `vs ${opponent}` : opponent;
    const title = [`Wildcats ${sportLabel(calendar)}`, vs, extra && !/^(H|A)$/i.test(extra) ? extra : ""].filter(Boolean).join(" ").replace(/\s+/g, " ");
    const it = itemOf({ kind: "wildcats", title, when, tag: "Wildcats" });
    if (it) items.push(it);
  }
  return items;
}

export function formatWildcatsWhen(dateLine, timeLine, now = new Date()) {
  const date = stripTags(dateLine).replace(/\./g, "");
  const timeRaw = stripTags(timeLine);
  const tbd = !timeRaw || /^TBD$/i.test(timeRaw);
  const zone = (timeRaw.match(/\b(EST|EDT|ET)\b/i) || [])[1] || "EST";
  const clock = tbd ? "" : timeRaw.replace(/\s*(EST|EDT|ET)\b/i, "").trim();
  const parsed = Date.parse(tbd ? `${date} 11:59 PM ${zone}` : `${date} ${clock} ${zone}`);
  if (!Number.isFinite(parsed)) {
    // still show a date we can read, even if the clock didn't parse
    return line(clock ? `${date} ${clock}` : date, 40) || "";
  }
  const end = tbd ? parsed : parsed + 3 * 3600 * 1000; // assume a ~3 hour game if we have a start
  if (end < now.getTime() - 15 * 60 * 1000) return null;
  return formatGameWhen(new Date(tbd ? Date.parse(`${date} 12:00 PM ${zone}`) : parsed).toISOString(), { now, timeValid: !tbd });
}

async function fetchWildcats(env) {
  return cached(env, "wildcats", async () => {
    const html = await get(WILDCATS_EVENTS_URL, { accept: "text/html", headers: { accept: "text/html" } });
    if (typeof html !== "string") throw new Error("Wildcats schedule was not HTML.");
    return parseWildcatsEvents(html);
  });
}

async function fetchSports(env) {
  const groups = await Promise.all([
    cached(env, "sports-pro", async () => {
      const results = await Promise.all(PRO_TEAMS.map(async (t) => {
        try { return { ok: true, items: await fetchProTeam(t) }; }
        catch (e) { console.error("sports ticker", t.id, e && e.message); return { ok: false, items: [] }; }
      }));
      const items = results.flatMap((r) => r.items);
      if (!items.length && results.every((r) => !r.ok)) throw new Error("pro sports unavailable");
      return items;
    }).catch(() => []),
    fetchWildcats(env).catch(() => [])
  ]);
  return groups.flat();
}

async function fetchEvents(env) {
  try {
    const feed = await buildFeed(env);
    return Array.isArray(feed?.ticker?.items) ? feed.ticker.items : [];
  } catch { return []; }
}

async function itemsFor(env, sourceId) {
  const src = getTickerSource(sourceId);
  if (!src || src.mode) return [];
  if (src.id === "events") return fetchEvents(env);
  try { return await src.fetch(env); } catch { return []; }
}

export async function tickerPayload(env, n) {
  const source = (await tickerMap(env.DB))[n] || "events";
  const src = getTickerSource(source);
  if (src.mode || src.id === "cycle") {
    const feeds = [];
    for (const s of rotatingSources()) {
      const items = await itemsFor(env, s.id).catch(() => []);
      feeds.push({ id: s.id, label: s.label, badge: s.badge, items });
    }
    return { tv: n, source: src.id, label: src.label, badge: src.badge, overlay: true, cycle: true, feeds, items: [] };
  }
  // Events & specials stay on the game's own strip; the parent only needs items when overlaying.
  const items = src.id === "events" ? [] : await itemsFor(env, source);
  return { tv: n, source: src.id, label: src.label, badge: src.badge, overlay: !!src.overlay, items };
}

registerTickerSource({
  id: "events",
  label: "Events & specials",
  badge: "GravCap",
  overlay: false,
  fetch: async () => []
});
registerTickerSource({
  id: "weather",
  label: "Weather",
  badge: "Weather",
  overlay: true,
  fetch: fetchWeather
});
registerTickerSource({
  id: "sports",
  label: "Sports",
  badge: "Sports",
  overlay: true,
  fetch: fetchSports
});
registerTickerSource({
  id: "cycle",
  label: "Cycle all",
  badge: "GravCap",
  overlay: true,
  mode: true,
  fetch: async () => []
});

export function registerTvTickerRoutes(route) {
  route("GET", "/api/tv/ticker", null, async ({ env, request }) => {
    if (!(await switcherUser(env, request))) throw new HttpError(401, "Please sign in.");
    const a = await tickerMap(env.DB);
    return json({ sources: listTickerSources(), tvs: Object.entries(a).map(([n, source]) => ({ n: +n, source })) }, 200, NOSTORE);
  });
  route("PUT", "/api/tv/ticker", null, async ({ env, request }) => {
    const user = await switcherUser(env, request, { touch: true });
    if (!user) throw new HttpError(401, "Please sign in.");
    const b = await readJson(request, 1000);
    const n = Number(b.tv);
    if (!Number.isInteger(n) || n < 1 || n > TV_COUNT) throw new HttpError(400, "Pick TV 1 to 6.");
    const a = await setTvTicker(env.DB, n, b.source);
    const src = getTickerSource(a[n]);
    await writeAudit(env.DB, { actor: user, action: "tv_ticker_set", detail: `TV ${n} → ${src.label}`, ip: clientIp(request) }).catch(() => {});
    return json({ ok: true, tv: n, source: src.id, label: src.label }, 200, NOSTORE);
  });
  route("GET", "/api/public/tv-ticker/:n", null, async ({ env, params }) => {
    const n = Number(params.n);
    if (!Number.isInteger(n) || n < 1 || n > TV_COUNT) throw new HttpError(404, "Not found.");
    return json(await tickerPayload(env, n), 200, NOSTORE);
  });
}
