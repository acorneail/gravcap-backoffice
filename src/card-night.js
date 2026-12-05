// GravCap Card Night (owners/managers): TV card games (Hold'em, Euchre, Spades, Rummy) that run in the
// trivia app (src/cards.js there, one Durable Object per room). Staff can start a booked night from the Card Night page
// (pick a published event or party-room reservation, a game, the room, optionally a bar TV, and a prize note), or start a
// house event from the TV switcher (game type + a TV, no booking). That TV switches to the Card Night screen and goes
// back to what it showed when the night ends. The booked-event start path is unchanged. Free play only: no money, no buy-ins,
// chips and points have no cash value. No migration: the live night is kept in the settings table (key card_night).
import { HttpError, json, readJson } from "./lib/http.js";
import { clientIp, writeAudit } from "./lib/auth.js";
import { triviaBase } from "./tv-screens.js";
import { assignments, TRIVIA_ROOMS, TV_COUNT } from "./tv-switcher.js";
import { dateInTz, addDays, DEFAULT_TZ } from "./lib/time.js";

export const CARD_GAMES = [
  { id: "holdem", name: "Texas Hold'em", blurb: "4 pits of 6, no-limit. Pit leaders and wild cards go to the final.", min: 2 },
  { id: "euchre", name: "Euchre", blurb: "6 pits of 4, partners across. Game to 10.", min: 4 },
  { id: "spades", name: "Spades", blurb: "6 pits of 4, partners across. 4-hand match.", min: 4 },
  { id: "rummy", name: "Rummy", blurb: "6 pits of 4. First to 100.", min: 2 }
];
const KEY = "card_night";
const NOSTORE = { "cache-control": "no-store" };
const clean = (v, n) => String(v || "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);

/** The trivia app origin. Locally (TRIVIA_URL on localhost) talk to the local trivia dev server. */
export function cardsBase(env) {
  const u = String(env.TRIVIA_URL || "");
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(u)) return u.replace(/\/$/, "");
  return triviaBase(env);
}
/** POST one staff control to the room's CardRoom. Errors come back as { ok:false, error }. */
export async function cardControl(env, room, body) {
  const token = env.TRIVIA_SERVICE_TOKEN;
  if (!token) return { ok: false, error: "The trivia link isn't set up yet." };
  const base = cardsBase(env), url = `${base}/api/cards/${encodeURIComponent(room)}/control`;
  const init = { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) };
  const local = /^https?:\/\/(localhost|127\.0\.0\.1)/.test(base);
  try {
    const res = await (!local && env.TRIVIA && env.TRIVIA.fetch ? env.TRIVIA.fetch(new Request(url, init)) : fetch(url, init));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.error || `Card Night didn't take that (${res.status}).` };
    return { ok: true, ...data };
  } catch { return { ok: false, error: "Couldn't reach the trivia app." }; }
}
export async function getCardNight(db) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(KEY).first();
  try { return r ? JSON.parse(r.value) : null; } catch { return null; }
}
const putNight = (db, v) => v
  ? db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(KEY, JSON.stringify(v)).run()
  : db.prepare("DELETE FROM settings WHERE key = ?").bind(KEY).run();
async function setTv(db, n, screen) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'tv_assign'").first();
  let a = {}; try { a = r ? JSON.parse(r.value) || {} : {}; } catch { a = {}; }
  a[n] = screen;
  await db.prepare("INSERT INTO settings (key, value) VALUES ('tv_assign', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify(a)).run();
}

/** Booked things a card night can be for: published events and held/confirmed room reservations, today through the next 7 days. */
async function bookings(db, nowMs, tz) {
  const today = dateInTz(new Date(nowMs), tz), until = addDays(today, 8);
  const ev = (await db.prepare("SELECT id, title, starts_local FROM events WHERE status = 'published' AND starts_local >= ? AND starts_local < ? ORDER BY starts_local LIMIT 30").bind(today, until).all()).results;
  const rs = (await db.prepare(`SELECT r.id, r.guest_name, r.party_size, r.starts_local, r.occasion, m.name AS room_name FROM room_reservations r JOIN rooms m ON m.id = r.room_id
    WHERE r.status IN ('held','confirmed') AND r.starts_local >= ? AND r.starts_local < ? ORDER BY r.starts_local LIMIT 30`).bind(today, until).all()).results;
  return [
    ...ev.map((e) => ({ id: `event:${e.id}`, kind: "event", title: e.title, starts_local: e.starts_local, tv_label: clean(e.title, 40) })),
    // A private party's guest name stays off the TV; the TV just says "Private party".
    ...rs.map((r) => ({ id: `res:${r.id}`, kind: "reservation", title: `${r.guest_name} · ${r.room_name}`, sub: `Party of ${r.party_size}${r.occasion ? ` · ${r.occasion}` : ""}`, starts_local: r.starts_local, tv_label: "Private party" }))
  ].sort((a, b) => a.starts_local.localeCompare(b.starts_local));
}

/** Start a house-event Card Night from the TV switcher (no booking). If one is already running on the Main Bar, just point this TV at it. */
export async function ensureHouseCardNight(env, user, { game, tv, prev, ip } = {}) {
  const g = CARD_GAMES.find((x) => x.id === game) || null;
  const night = await getCardNight(env.DB);
  if (night) {
    if (night.room !== "bar") return { ok: false, status: 409, error: "A Card Night is already running in another room. End it first from the Card Night page." };
    if (g && night.game && night.game !== g.id) {
      const running = CARD_GAMES.find((x) => x.id === night.game)?.name || night.game;
      return { ok: false, status: 409, error: `Card Night is already running as ${running}. End it first from the Card Night page to start a different game.` };
    }
    return { ok: true, night, started: false };
  }
  if (!g) return { ok: false, status: 400, error: "Pick Texas Hold'em, Euchre, Spades or Rummy." };
  const r = await cardControl(env, "bar", { action: "setup", game: g.id, prize: "", event: "House event", heatMin: 15 });
  if (!r.ok) return { ok: false, status: 502, error: r.error };
  const row = { room: "bar", game: g.id, booking: "house", booking_title: "House event", tv, prev: prev ?? null, prize: "", heatMin: 15, by: user?.name || user?.email || "", at: new Date().toISOString() };
  await putNight(env.DB, row);
  await writeAudit(env.DB, { actor: user, action: "card_night_started", detail: `${g.name} · House event${tv ? ` · TV ${tv}` : ""}`, ip: ip || null }).catch(() => {});
  return { ok: true, night: row, started: true };
}

export function registerCardNightRoutes(route) {
  route("GET", "/api/card-night", "admin", async ({ env }) => {
    const night = await getCardNight(env.DB);
    const live = night ? await cardControl(env, night.room, { action: "status" }) : null;
    return json({
      games: CARD_GAMES, rooms: TRIVIA_ROOMS, tvs: Array.from({ length: TV_COUNT }, (_, i) => i + 1), assign: await assignments(env.DB),
      bookings: await bookings(env.DB, Date.now(), env.BUSINESS_TZ || DEFAULT_TZ),
      night, live: live && live.ok ? live : null, live_error: live && !live.ok ? live.error : null,
      tv_url: night ? `${cardsBase(env)}/cards/tv?room=${encodeURIComponent(night.room)}` : null
    }, 200, NOSTORE);
  });
  route("POST", "/api/card-night/start", "admin", async ({ env, request, user }) => {
    const b = await readJson(request, 2000);
    if (await getCardNight(env.DB)) throw new HttpError(409, "A card night is already running. End it first.");
    const game = CARD_GAMES.find((g) => g.id === b.game); if (!game) throw new HttpError(400, "Pick a game.");
    const room = TRIVIA_ROOMS.find((r) => r.id === b.room); if (!room) throw new HttpError(400, "Pick the room the game is in.");
    const list = await bookings(env.DB, Date.now(), env.BUSINESS_TZ || DEFAULT_TZ);
    const bk = list.find((x) => x.id === b.booking); if (!bk) throw new HttpError(400, "Card Night is for booked events and party-room reservations. Pick one.");
    const tv = b.tv === "" || b.tv == null ? null : Number(b.tv);
    if (tv !== null && !(Number.isInteger(tv) && tv >= 1 && tv <= TV_COUNT)) throw new HttpError(400, "Pick TV 1 to 6, or no bar TV.");
    const heatMin = Math.max(5, Math.min(30, Number(b.heatMin) || 15));
    const prize = clean(b.prize, 60);
    const r = await cardControl(env, room.id, { action: "setup", game: game.id, prize, event: bk.tv_label, heatMin });
    if (!r.ok) throw new HttpError(502, r.error);
    const prev = tv ? (await assignments(env.DB))[tv] : null;
    if (tv) await setTv(env.DB, tv, `cards-${room.id}`);
    const night = { room: room.id, game: game.id, booking: bk.id, booking_title: bk.title, tv, prev, prize, heatMin, by: user.name || user.email || "", at: new Date().toISOString() };
    await putNight(env.DB, night);
    await writeAudit(env.DB, { actor: user, action: "card_night_started", detail: `${game.name} · ${bk.title}${tv ? ` · TV ${tv}` : ""}`, ip: clientIp(request) }).catch(() => {});
    return json({ ok: true, night }, 200, NOSTORE);
  });
  route("POST", "/api/card-night/control", "admin", async ({ env, request }) => {
    const b = await readJson(request, 500);
    const night = await getCardNight(env.DB); if (!night) throw new HttpError(409, "No card night is running.");
    if (!["start", "pause", "resume", "skip"].includes(b.action)) throw new HttpError(400, "Unknown action.");
    const r = await cardControl(env, night.room, b.action === "skip" ? { action: "skip", pit: Number(b.pit) } : { action: b.action });
    if (!r.ok) throw new HttpError(409, r.error);
    return json(r, 200, NOSTORE);
  });
  route("POST", "/api/card-night/end", "admin", async ({ env, request, user }) => {
    const night = await getCardNight(env.DB); if (!night) throw new HttpError(409, "No card night is running.");
    const r = await cardControl(env, night.room, { action: "end" });
    if (night.tv && (await assignments(env.DB))[night.tv] === `cards-${night.room}`) await setTv(env.DB, night.tv, night.prev || "trivia:bar:bar");
    await putNight(env.DB, null);
    await writeAudit(env.DB, { actor: user, action: "card_night_ended", detail: `${night.game} · ${night.booking_title}`, ip: clientIp(request) }).catch(() => {});
    return json({ ok: true, restored: night.tv ? { tv: night.tv, screen: night.prev } : null, trivia: r.ok ? "ended" : r.error }, 200, NOSTORE);
  });
}
