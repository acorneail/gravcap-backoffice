// TV content switcher (owner/manager only): each of the 6 TVs opens one fixed address (/tv/1 ... /tv/6) and the back office picks what
// it shows. The TV page asks /api/public/tv-assign/<n> every few seconds and swaps the screen. The owner picks on /tv-switcher, a floor map of
// the dining room with a dropdown and a small live picture over each TV. Photos (up to 3, 10 seconds each) are stored in the settings table.
// No migration: everything lives in the `settings` table (keys tv_assign, tv_photos, tv_photo_<id>).
import { HttpError, json, readJson } from "./lib/http.js";
import { getSessionUser, clientIp, writeAudit } from "./lib/auth.js";
import { isOwner, deniedPage } from "./preview.js";
import { triviaBase } from "./tv-screens.js";
import { managerPrincipal } from "./stations/core.js";

export const TV_COUNT = 6;
export const PHOTO_SECS = 10, MAX_PHOTOS = 3, MAX_PHOTO_BYTES = 1_200_000;
export const TV_VIEW_RE = /^\/tv\/([1-6]|photos)\/?$/;
export const TV_SWITCHER_RE = /^\/tv-switcher\/?$/;
// This switcher is the Main Bar TVs only. Karaoke and Party room layouts will be separate screens later.
// To add a game to the switcher and /tv/N: register it in SWITCH_GAMES below (id, name, path with room=bar).
// Do not add per-room variants here. The games themselves still accept ?room=karaoke-20|party-30 for those future layouts.
// Format ids match gravcap-trivia src/engine.js.
export const TRIVIA_FORMATS = [
  { id: "bar", name: "GravCap Quickfire", barOnly: true },
  { id: "classic", name: "Tap Room Classic" },
  { id: "rapid", name: "Quick Pour" },
  { id: "board", name: "The Tap Wall" },
  { id: "toplist", name: "Top of the Tap List" },
  { id: "ladder", name: "The Cap Climb" },
  { id: "tf", name: "True or Brew" },
  { id: "closest", name: "Closest Pour" },
  { id: "emoji", name: "Emoji Decoder" },
  { id: "decade", name: "Decade Draft" },
  { id: "timeline", name: "Vintage Order" },
  { id: "survival", name: "Last Cap Standing" }
];
export const TRIVIA_ROOMS = [
  { id: "bar", name: "Main Bar" },
  { id: "karaoke-20", name: "Karaoke Room (20)" },
  { id: "party-30", name: "Party Room (30)" }
];
// Games on this switcher. Add a new game here and it is wired for the dropdown, the preview thumbnail, and /tv/N.
export const SWITCH_GAMES = [
  { id: "kart-bar", game: "kart", name: "Grand Prix race", note: "The kart race live: every kart, selfies, standings.", path: "/kart/tv?room=bar&spectate=1" },
  { id: "bowl-bar", game: "bowl", name: "GravCap Lanes bowling", note: "The bowling game live: every lane, selfies, live scores.", path: "/bowl/tv?room=bar&spectate=1" },
  { id: "shoot-bar", game: "shoot", name: "Fair Shot gallery", note: "The shooting gallery live: rolling scenes, every player's aim, hits and scores.", path: "/shoot/tv?room=bar&spectate=1" },
  { id: "saloon-bar", game: "saloon", name: "GravCap Saloon blackjack", note: "Free play blackjack live: the dog dealer, the growing table, lock-ins and chip leaders.", path: "/saloon/tv?room=bar&spectate=1" },
  { id: "felt-bar", game: "felt", name: "GravCap 8-Ball (The Felt)", note: "Free play 8-ball live: up to 12 tables, replays of the big shots, points leaders.", path: "/felt/tv?room=bar&spectate=1" },
  { id: "cards-bar", game: "cards", name: "Card Night", note: "Hold'em, Euchre, Spades or Rummy as a house event, or a booked night started from the Card Night page.", path: "/cards/tv?room=bar&spectate=1" },
];
export const SWITCH_SCREENS = [
  ...SWITCH_GAMES,
  { id: "photos", name: "Photo slideshow", note: "Your uploaded photos, 10 seconds each.", local: true }
];
// Old stored ids from when this switcher listed every room. Still recognized, then mapped to the Main Bar game.
const LEGACY_ROOM_SCREENS = ["karaoke-20", "party-30"].flatMap((room) => SWITCH_GAMES.map((g) => ({
  id: `${g.game}-${room}`, name: g.name, path: g.path.replace("room=bar", `room=${room}`), legacy: true
})));
const ALL_SCREENS = [...SWITCH_SCREENS, ...LEGACY_ROOM_SCREENS];
const DEFAULT_SCREEN = "trivia:bar:bar";
const KEY = { assign: "tv_assign", photos: "tv_photos" };
const formatById = (id) => TRIVIA_FORMATS.find((f) => f.id === id);
const roomById = (id) => TRIVIA_ROOMS.find((r) => r.id === id);
/** Parse a stored screen id. Legacy "bar" / "karaoke-20" / "party-30" still mean that room's trivia TV. */
export function parseScreen(id) {
  const raw = String(id || "");
  const m = raw.match(/^trivia:([a-z0-9-]+):([a-z0-9]+)$/);
  if (m && roomById(m[1]) && formatById(m[2]) && !(formatById(m[2]).barOnly && m[1] !== "bar")) {
    const format = formatById(m[2]);
    return { kind: "trivia", id: `trivia:${m[1]}:${m[2]}`, room: m[1], format: m[2], name: format.name };
  }
  if (raw === "bar") return { kind: "trivia", id: "trivia:bar:bar", room: "bar", format: "bar", name: "GravCap Quickfire" };
  if (raw === "karaoke-20" || raw === "party-30") {
    const room = roomById(raw);
    return { kind: "trivia", id: raw, room: raw, format: "", name: `Trivia · ${room.name}` };
  }
  // Card Night: house events use cards-bar (started from this switcher). Booked nights may use cards-karaoke-20 or cards-party-30.
  const c = raw.match(/^cards-(bar|karaoke-20|party-30)$/);
  if (c) return { kind: "other", id: raw, room: c[1], cards: true, name: "Card Night", path: `/cards/tv?room=${c[1]}&spectate=1` };
  const s = ALL_SCREENS.find((x) => x.id === raw);
  if (s) return { kind: "other", id: s.id, name: s.name, local: !!s.local, path: s.path || "" };
  return null;
}
/** Map any stored screen (including old Karaoke/Party variants) to the Main Bar equivalent this switcher uses. */
export function canonicalScreenId(id) {
  const p = parseScreen(id);
  if (!p) return null;
  if (p.kind === "trivia") {
    const format = p.format && formatById(p.format) ? p.format : "bar";
    return `trivia:bar:${format}`;
  }
  const g = String(p.id).match(/^(kart|bowl|shoot|saloon|felt)-/);
  if (g) return `${g[1]}-bar`;
  return p.id;
}
const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const NOSTORE = { "cache-control": "no-store" };
const HTML = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
const SEC = { "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "strict-transport-security": "max-age=31536000; includeSubDomains", "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()", "cross-origin-resource-policy": "same-origin" };

async function getJson(db, key, fallback) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  if (!r) return fallback;
  try { return JSON.parse(r.value) ?? fallback; } catch { return fallback; }
}
async function putJson(db, key, value) {
  await db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, JSON.stringify(value)).run();
}
/** Trivia formats other than Quickfire get their own session (`&format=`), so two TVs in the same room can show different games. */
function triviaQs(parsed, spectate) {
  const q = new URLSearchParams({ room: parsed.room });
  if (parsed.format && parsed.format !== "bar") q.set("format", parsed.format);
  if (spectate) q.set("spectate", "1");
  return q.toString();
}
/** What a real TV shows (no spectate flag: the TV itself, with sound). */
export function liveUrl(base, parsed) {
  if (!parsed) return null;
  if (parsed.kind === "trivia") return `${base}/tv?${triviaQs(parsed, false)}`;
  if (parsed.local) return null;
  return `${base}${parsed.path.replace(/&spectate=1/, "")}`;
}
export function thumbUrl(base, parsed) {
  if (!parsed) return "/tv/photos";
  if (parsed.kind === "trivia") return `${base}/tv?${triviaQs(parsed, true)}`;
  if (parsed.local) return "/tv/photos";
  return `${base}${parsed.path}`;
}
export async function assignments(db) {
  const a = await getJson(db, KEY.assign, {});
  const out = {};
  for (let n = 1; n <= TV_COUNT; n++) { out[n] = canonicalScreenId(a[n]) || DEFAULT_SCREEN; }
  return out;
}
const photoIds = async (db) => (await getJson(db, KEY.photos, [])).filter((p) => /^[a-f0-9]{12}$/.test(p.id));

// ---------------- pages ----------------
const frameCsp = (base) => `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src ${base} 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'`;

function switcherPage(fromStation) {
  const actions = fromStation
    ? `<a class="btn btn-outline btn-sm" href="/station/manager">Manager iPad</a>`
    : `<a class="btn btn-outline btn-sm" href="/tv-ticker.html#photos">Photos &amp; videos</a><a class="btn btn-outline btn-sm" href="/">Back office</a>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>TV switcher · Gravcap Brewing</title><link rel="icon" href="/assets/gravcap-logo.png"><link rel="stylesheet" href="/css/styles.css"><link rel="stylesheet" href="/css/tv-switcher.css"></head>
<body class="tsw-page"><header class="emp-topbar"><div class="emp-topbar-left"><div class="emp-topbar-logo"><img src="/assets/gravcap-logo.png" alt="" width="206" height="240" /></div>
<div><div class="topbar-eyebrow">GRAVCAP BREWING · OWNERS &amp; MANAGERS</div><h1 class="emp-topbar-title">TV switcher</h1></div></div>
<div class="row-actions">${actions}</div></header>
<div class="tsw-note">This layout is the Main Bar TVs. Pick what each TV shows. The preview and the TV both update within a couple of seconds, even if you leave this page open. Each TV also has a Music menu and a Ticker menu (Events &amp; specials, Weather, or Sports — one ticker per TV). Click a TV's picture to watch it live, full size (previews stay silent). In the popup, tap “Tap to hear this TV” once to hear that TV's music and game sound; sound stops when you close it. Every TV opens its own fixed address, listed below the map. Card Night can be started here as a house event (pick the game, no booking needed); booked events still start from the Card Night page. Karaoke and Party room TVs will get their own layouts later.</div>
<main class="tsw-main"><section class="tsw-scenes card" id="tswScenes"></section>
<section class="tsw-scenes card tsw-crossfade" id="tswCrossfadeBox">
  <div class="tsw-scenes-row">
    <h2>Crossfade</h2>
    <label>Crossfade <select id="tswCrossfade" aria-label="Crossfade"><option value="on" selected>On</option><option value="off">Off</option></select></label>
    <label id="tswFadeWrap">Fade length <select id="tswFadeSeconds" aria-label="Fade length">
      <option value="3">3 seconds</option>
      <option value="4">4 seconds</option>
      <option value="5" selected>5 seconds</option>
      <option value="6">6 seconds</option>
      <option value="7">7 seconds</option>
      <option value="8">8 seconds</option>
    </select></label>
    <span class="muted">Applies to every TV. When it is on, the next song fades in as the current one fades out.</span>
  </div>
</section>
<div id="tswMap" class="tsw-map" aria-label="GravCap Brewing dining room floor plan"><p class="muted" style="padding:16px">Loading…</p></div>
<section class="tsw-urls card" id="tswUrls"></section></main>
<div class="tsw-modal" id="tswModal" hidden role="dialog" aria-modal="true" aria-label="Live TV"><div class="tsw-modal-box" id="tswModalBox"><header><b id="tswModalT"></b><div class="tsw-modal-actions"><button type="button" class="btn btn-outline btn-sm tsw-modal-snd" id="tswModalSnd" aria-pressed="false"><span aria-hidden="true">🔇</span> Tap to hear this TV</button><button type="button" class="btn btn-outline btn-sm" id="tswModalFs" aria-pressed="false">Full screen</button><button type="button" class="btn btn-outline btn-sm" id="tswModalX">Close</button></div></header><p class="tsw-modal-now" id="tswModalNow" hidden></p><div class="tsw-modal-stage" id="tswModalS"></div></div></div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script type="module" src="/js/tv-switcher.js"></script></body></html>`;
}
function viewPage() {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>GravCap TV</title>
<link rel="icon" href="/assets/gravcap-logo.png"><link rel="stylesheet" href="/css/tv-switcher.css"></head><body class="tv-view"><div id="tvRoot"><div class="tv-wait"><img src="/assets/gravcap-logo.png" alt="" width="206" height="240"></div></div><script type="module" src="/js/tv-view.js"></script></body></html>`;
}
const pageHeaders = (base, extra = {}) => ({ ...HTML, ...SEC, "content-security-policy": frameCsp(base), ...extra });

/** Owners/managers signed into the back office, or a manager signed in on the Manager iPad. */
export async function switcherUser(env, request, { touch = false } = {}) {
  const user = await getSessionUser(env.DB, request);
  if (isOwner(user)) return user;
  try { return await managerPrincipal(env.DB, request, { touch }); } catch { /* not a signed-in station manager */ }
  return null;
}

/** /tv-switcher: owners and managers (admin role) and the Manager iPad. */
export async function tvSwitcherPage(request, env) {
  const user = await switcherUser(env, request, { touch: true });
  if (!user) {
    const signed = await getSessionUser(env.DB, request);
    if (!signed) return deniedPage(401, "Sign in to the back office as an owner or manager to use the TV switcher.");
    return deniedPage(403, "The TV switcher is for owners and managers only.");
  }
  const fromStation = new URL(request.url).searchParams.get("from") === "station" || !!user.station;
  return new Response(switcherPage(fromStation), { headers: pageHeaders(triviaBase(env), { "x-frame-options": "DENY", "content-security-policy": frameCsp(triviaBase(env)).replace("frame-ancestors 'self'", "frame-ancestors 'none'") }) });
}
/** /tv/1 ... /tv/6 (the TVs, no login) and /tv/photos (the slideshow by itself). */
export const tvViewPage = (env) => new Response(viewPage(), { headers: pageHeaders(triviaBase(env), { "x-frame-options": "SAMEORIGIN" }) });

// ---------------- photos ----------------
const b64 = (buf) => { let s = ""; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };

/** Ask the trivia app to set this format on the room. Failures are returned, not thrown: the TV still switches to that room. */
export async function requestFormat(env, room, format) {
  const token = env.TRIVIA_SERVICE_TOKEN;
  if (!token) return { ok: false, error: "The trivia link isn't set up yet." };
  try {
    const base = triviaBase(env);
    const side = format && format !== "bar";
    const url = side
      ? `${base}/api/control/${encodeURIComponent(room)}/${encodeURIComponent(format)}`
      : `${base}/api/control/${encodeURIComponent(room)}`;
    const init = { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ format }) };
    // On Cloudflare, a Worker fetch() to this account's public *.workers.dev URL does not reach it, so use the TRIVIA service binding.
    // Locally (localhost) the binding is not connected; call the local trivia app directly.
    const local = /^(https?:\/\/)?(localhost|127\.0\.0\.1)[:/]/i.test(base);
    let res;
    try { res = await (!local && env.TRIVIA && env.TRIVIA.fetch ? env.TRIVIA.fetch(new Request(url, init)) : fetch(url, init)); }
    catch (e) { if (!local && env.TRIVIA && env.TRIVIA.fetch) res = await fetch(url, init); else throw e; }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.error || `Trivia didn't take the change (${res.status}).` };
    return { ok: true, phase: data.phase, format: data.format };
  } catch {
    return { ok: false, error: "Couldn't reach the trivia app." };
  }
}

export function registerTvSwitcherRoutes(route) {
  // Auth is checked inside (back-office owner/manager or a manager signed in on the Manager iPad). Role is left open so the iPad's station cookie is not blocked.
  route("GET", "/api/tv/switcher", null, async ({ env, request }) => {
    if (!(await switcherUser(env, request))) throw new HttpError(401, "Please sign in.");
    const base = triviaBase(env), a = await assignments(env.DB);
    const { getCardNight, CARD_GAMES } = await import("./card-night.js");
    const night = await getCardNight(env.DB);
    return json({
      tvs: Object.entries(a).map(([n, screen]) => {
        const p = parseScreen(screen);
        const card_game = p.cards && night && night.room === p.room ? night.game : null;
        const name = p.cards && card_game ? `Card Night · ${CARD_GAMES.find((g) => g.id === card_game)?.name || card_game}` : p.name;
        return { n: +n, screen: p.id, name, room: p.room || null, format: p.format || null, card_game, url: `${String(env.APP_BASE_URL || "").replace(/\/$/, "")}/tv/${n}`, thumb: thumbUrl(base, p) };
      }),
      // Card Night is a regular choice (house event). A booked night started in the karaoke or party room still appears if that TV is on it.
      screens: [...SWITCH_SCREENS, ...[...new Set(Object.values(a))].map(parseScreen).filter((p) => p && p.cards && p.id !== "cards-bar").map((p) => ({ id: p.id, name: p.name, note: "A booked Card Night is running. Ending it on the Card Night page puts this TV back.", path: p.path }))]
        .map((s) => ({ id: s.id, name: s.name, note: s.note, thumb: thumbUrl(base, parseScreen(s.id)) })),
      formats: TRIVIA_FORMATS,
      card_games: CARD_GAMES.map((g) => ({ id: g.id, name: g.name })),
      card_night: night ? { game: night.game, room: night.room, booking: night.booking, title: night.booking_title || "" } : null,
      trivia: triviaBase(env),
      photos: (await photoIds(env.DB)).length
    }, 200, NOSTORE);
  });
  route("PUT", "/api/tv/switcher", null, async ({ env, request }) => {
    const user = await switcherUser(env, request, { touch: true });
    if (!user) throw new HttpError(401, "Please sign in.");
    const b = await readJson(request, 1000);
    const n = Number(b.tv);
    if (!Number.isInteger(n) || n < 1 || n > TV_COUNT) throw new HttpError(400, "Pick TV 1 to 6.");
    let id = String(b.screen || "");
    if (id === "trivia") {
      // This switcher is Main Bar only; the room field is ignored if sent.
      const format = formatById(b.format);
      if (!format) throw new HttpError(400, "Pick a trivia game.");
      id = `trivia:bar:${format.id}`;
    }
    let startedHouse = null;
    // House event: start (or join) Card Night on the Main Bar. A booked night already on cards-karaoke-20 / cards-party-30 is only assigned, not restarted.
    if (id === "cards" || id === "cards-bar") {
      const { ensureHouseCardNight } = await import("./card-night.js");
      const aNow = await assignments(env.DB);
      const r = await ensureHouseCardNight(env, user, { game: b.game, tv: n, prev: aNow[n], ip: clientIp(request) });
      if (!r.ok) throw new HttpError(r.status || 409, r.error);
      id = "cards-bar";
      startedHouse = r;
    }
    if (!canonicalScreenId(id)) throw new HttpError(400, "Pick one of the listed screens.");
    id = canonicalScreenId(id);
    const p = parseScreen(id);
    const a = await assignments(env.DB); a[n] = p.id;
    await putJson(env.DB, KEY.assign, a);
    let started = startedHouse || null;
    if (p.kind === "trivia" && p.format && p.format !== "bar") started = await requestFormat(env, p.room, p.format);
    await writeAudit(env.DB, { actor: user, action: "tv_switched", detail: `TV ${n} → ${p.name}`, ip: clientIp(request) }).catch(() => {});
    let name = p.name;
    if (p.cards && started && started.night && started.night.game) {
      const { CARD_GAMES } = await import("./card-night.js");
      const gn = CARD_GAMES.find((g) => g.id === started.night.game)?.name;
      if (gn) name = `Card Night · ${gn}`;
    }
    return json({ ok: true, tv: n, screen: p.id, name, started, card_game: (started && started.night && started.night.game) || null }, 200, NOSTORE);
  });
  // What one TV should show right now. No login (the TV can't sign in); it only says which public TV page to open.
  route("GET", "/api/public/tv-assign/:n", null, async ({ env, params }) => {
    const n = Number(params.n);
    if (!Number.isInteger(n) || n < 1 || n > TV_COUNT) throw new HttpError(404, "Not found.");
    const id = (await assignments(env.DB))[n], p = parseScreen(id);
    return json({ tv: n, screen: p.id, name: p.name, url: liveUrl(triviaBase(env), p) }, 200, NOSTORE);
  });
  // ---- photos ----
  route("GET", "/api/tv/photos", "admin", async ({ env }) => json({ photos: await photoIds(env.DB), max: MAX_PHOTOS, secs: PHOTO_SECS }, 200, NOSTORE));
  route("POST", "/api/tv/photos", "admin", async ({ env, request, user }) => {
    const type = String(request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (type !== "image/jpeg") throw new HttpError(415, "Upload a photo (it is saved as a JPEG).");
    const list = await photoIds(env.DB);
    if (list.length >= MAX_PHOTOS) throw new HttpError(409, `Up to ${MAX_PHOTOS} photos. Remove one first.`);
    const buf = await request.arrayBuffer();
    if (!buf.byteLength) throw new HttpError(411, "The upload was empty.");
    if (buf.byteLength > MAX_PHOTO_BYTES) throw new HttpError(413, "That photo is too large. Try a smaller one.");
    const id = rid();
    await putJson(env.DB, `tv_photo_${id}`, { type, data: b64(buf) });
    const name = String(request.headers.get("x-photo-name") || "Photo").replace(/[^\w .-]/g, "").slice(0, 60) || "Photo";
    list.push({ id, name, at: new Date().toISOString() });
    await putJson(env.DB, KEY.photos, list);
    await writeAudit(env.DB, { actor: user, action: "tv_photo_added", detail: name, ip: clientIp(request) }).catch(() => {});
    return json({ photos: list }, 201, NOSTORE);
  });
  route("DELETE", "/api/tv/photos/:id", "admin", async ({ env, params, request, user }) => {
    if (!/^[a-f0-9]{12}$/.test(params.id)) throw new HttpError(404, "Not found.");
    const list = (await photoIds(env.DB)).filter((p) => p.id !== params.id);
    await putJson(env.DB, KEY.photos, list);
    await env.DB.prepare("DELETE FROM settings WHERE key = ?").bind(`tv_photo_${params.id}`).run();
    await writeAudit(env.DB, { actor: user, action: "tv_photo_removed", detail: params.id, ip: clientIp(request) }).catch(() => {});
    return json({ photos: list }, 200, NOSTORE);
  });
  route("GET", "/api/public/tv-photos", null, async ({ env }) => json({ ids: (await photoIds(env.DB)).map((p) => p.id), secs: PHOTO_SECS }, 200, NOSTORE));
  route("GET", "/api/public/tv-photo/:id", null, async ({ env, params }) => {
    if (!/^[a-f0-9]{12}$/.test(params.id)) throw new HttpError(404, "Not found.");
    const p = await getJson(env.DB, `tv_photo_${params.id}`, null);
    if (!p?.data) throw new HttpError(404, "Not found.");
    const bin = atob(p.data), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new Response(u, { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=3600", "x-gc-corp": "cross-origin" } });
  });
}
