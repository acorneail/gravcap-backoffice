// Trivia nights (owner-only). Owners schedule special trivia nights: a date, start and end time (Eastern), a game format and a topic.
// Inside a night's window the bar TVs run it; at any other time they run the normal GravCap Quickfire. The trivia app reads the
// schedule from GET /api/trivia/service/nights (shared secret) and does the switching gracefully.
import { json, HttpError, readJson } from "./lib/http.js";
import { writeAudit } from "./lib/auth.js";
import { GENRES, serviceAuth } from "./trivia-questions.js";
import { DEFAULT_TZ, zonedToUtcIso, dateInTz, addDays, weekday } from "./lib/time.js";

// The game formats (mirrors gravcap-trivia's FORMATS). `pools` are the question types a format draws from, `need` the usual length.
export const FORMATS = [
  { id: "bar", name: "GravCap Quickfire", icon: "🍺", pools: ["mc", "decade"], need: 30, blurb: "The normal bar game, kept to one topic. Questions keep coming all night." },
  { id: "classic", name: "Tap Room Classic", icon: "🍻", pools: ["mc"], need: 10, blurb: "Four choices, 20 seconds, 100 points for every right answer." },
  { id: "rapid", name: "Quick Pour", icon: "⚡", pools: ["mc"], need: 10, blurb: "10 seconds a question. The faster you're right, the more you score." },
  { id: "board", name: "The Tap Wall", icon: "🔲", pools: ["mc"], need: 5, blurb: "Pick a category and a value off the board. Bigger values, tougher questions." },
  { id: "toplist", name: "Top of the Tap List", icon: "📋", pools: ["toplist"], need: 4, blurb: "Type answers that are on the list. First to name one claims it." },
  { id: "ladder", name: "The Cap Climb", icon: "🪜", pools: ["mc"], need: 12, blurb: "12 rungs, each tougher, with lifelines. Bank it any time." },
  { id: "tf", name: "True or Brew", icon: "✅", pools: ["tf"], need: 10, blurb: "True or false? A streak bonus for answers in a row." },
  { id: "closest", name: "Closest Pour", icon: "🎯", pools: ["number"], need: 6, blurb: "Guess the number. Closest gets the most points." },
  { id: "emoji", name: "Emoji Decoder", icon: "😎", pools: ["emoji"], need: 8, blurb: "Decode the emoji into a movie, song, show or dish." },
  { id: "decade", name: "Decade Draft", icon: "📅", pools: ["decade"], need: 8, blurb: "Which decade did it happen? Points plus a speed bonus." },
  { id: "timeline", name: "Vintage Order", icon: "🧭", pools: ["timeline"], need: 5, blurb: "Tap four events in order, oldest first." },
  { id: "survival", name: "Last Cap Standing", icon: "🏆", pools: ["mc"], need: 15, blurb: "Miss one and you're out. Last one standing wins." }
];
const FORMAT = Object.fromEntries(FORMATS.map((f) => [f.id, f]));
const GENRE_LABEL = Object.fromEntries(GENRES.map((g) => [g.id, g.label]));
const MAX_HOURS = 12, MIN_MINUTES = 30;

/** How many approved questions can feed this format and topic, and whether that is enough. */
export function thinCheck(format, genre, questions, tally) {
  const f = FORMAT[format]; if (!f) throw new HttpError(400, "Pick one of the game formats.");
  const topic = genre === "mixed" ? null : genre;
  const available = tally.filter((t) => f.pools.includes(t.qtype) && (!topic || t.genre === topic)).reduce((n, t) => n + t.n, 0);
  const need = format === "bar" ? f.need : Math.max(1, questions || f.need);
  const label = topic ? GENRE_LABEL[topic] : "all topics";
  if (format === "bar" && topic && available < 8) return { level: "thin", available, need: 8, message: `Only ${available} approved ${label} question${available === 1 ? "" : "s"} for Quickfire. Under 8, Quickfire uses every topic instead.` };
  if (available < need) return { level: "thin", available, need, message: `Only ${available} approved ${label} question${available === 1 ? "" : "s"} for ${f.name} (it uses ${need}). The game will repeat questions or pull in other topics.` };
  if (format === "board" && topic) return { level: "info", available, need, message: `${available} approved ${label} questions. The Tap Wall has five categories, so ${label} is one and the other four are other topics.` };
  return { level: "ok", available, need, message: `${available} approved ${label} question${available === 1 ? "" : "s"} for ${f.name}. Plenty.` };
}

async function tally(db) {
  return (await db.prepare("SELECT qtype, genre, COUNT(*) AS n FROM trivia_questions WHERE status = 'approved' GROUP BY qtype, genre").all()).results;
}

/** Validate the form and work out the exact start and end moments. */
export function cleanNight(b, todayStr, tz = DEFAULT_TZ) {
  const date = String(b.date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date + "T00:00:00Z"))) throw new HttpError(400, "Pick the date.");
  if (date < todayStr) throw new HttpError(400, "That date has already passed.");
  const t = (v, what) => { const s = String(v || ""); if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw new HttpError(400, `Pick the ${what} time.`); return s; };
  const start = t(b.start, "start"), end = t(b.end, "end");
  const startUtc = zonedToUtcIso(date, start, tz);
  let endDate = date; if (end <= start) endDate = addDays(date, 1);
  const endUtc = zonedToUtcIso(endDate, end, tz);
  const mins = (Date.parse(endUtc) - Date.parse(startUtc)) / 60000;
  if (mins < MIN_MINUTES) throw new HttpError(400, "A trivia night needs to be at least 30 minutes long.");
  if (mins > MAX_HOURS * 60) throw new HttpError(400, "A trivia night can be at most 12 hours long.");
  const format = String(b.format || ""); if (!FORMAT[format]) throw new HttpError(400, "Pick a game format.");
  const genre = String(b.genre || "mixed"); if (genre !== "mixed" && !GENRE_LABEL[genre]) throw new HttpError(400, "Pick a topic.");
  let questions = null;
  if (b.questions !== undefined && b.questions !== null && b.questions !== "") {
    questions = Number(b.questions);
    if (!Number.isInteger(questions) || questions < 1 || questions > (format === "ladder" ? 12 : 30)) throw new HttpError(400, `Questions must be a whole number from 1 to ${format === "ladder" ? 12 : 30}.`);
    if (format === "bar") questions = null; // Quickfire runs all night
  }
  const name = String(b.name || "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 40) || (genre === "mixed" ? "Trivia Night" : `${GENRE_LABEL[genre]} Night`);
  return { name, date, start, end, startUtc, endUtc, format, genre, questions };
}

const fmtClock = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
export function nightView(r, nowMs, tally_) {
  const s = Date.parse(r.start_utc), e = Date.parse(r.end_utc), f = FORMAT[r.format];
  const status = nowMs >= e ? "past" : nowMs >= s ? "live" : "upcoming";
  return {
    id: r.id, name: r.name, date: r.night_date, start: r.start_time, end: r.end_time, ends_next_day: r.end_time <= r.start_time,
    when: `${fmtClock(r.start_time)} – ${fmtClock(r.end_time)}${r.end_time <= r.start_time ? " (next day)" : ""} ET`,
    format: r.format, format_name: f.name, format_icon: f.icon, genre: r.genre, genre_label: r.genre === "mixed" ? "All topics" : GENRE_LABEL[r.genre] || r.genre,
    questions: r.questions, start_utc: r.start_utc, end_utc: r.end_utc, status, updated_by_name: r.updated_by_name,
    check: status === "past" ? null : thinCheck(r.format, r.genre, r.questions, tally_)
  };
}
async function overlapping(db, startUtc, endUtc, exceptId) {
  return await db.prepare("SELECT * FROM trivia_nights WHERE start_utc < ? AND end_utc > ? AND id != ? ORDER BY start_utc LIMIT 1").bind(endUtc, startUtc, exceptId || 0).first();
}

// ---------------- bar hours ----------------
// While the bar is open the TVs run Quickfire all the time; outside the hours they show the GravCap idle screen and no questions run.
// Not set = Quickfire runs all the time (the way it was). One open/close per weekday (index 0 = Sunday), Eastern time; a close at or
// before the open means after midnight.
export const HOURS_KEY = "trivia_bar_hours";
export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const SUGGESTED_HOURS = DAY_NAMES.map(() => ({ open: "16:00", close: "23:00" }));
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export function cleanHoursInput(b) {
  const days = Array.isArray(b?.days) ? b.days : null;
  if (!days || days.length !== 7) throw new HttpError(400, "Send opening hours for all seven days.");
  const out = days.map((d, i) => {
    if (d == null || d.open === null || d.closed === true) return null;
    const open = String(d.open || ""), close = String(d.close || "");
    if (!HHMM.test(open) || !HHMM.test(close)) throw new HttpError(400, `Pick the opening and closing time for ${DAY_NAMES[i]}.`);
    if (open === close) throw new HttpError(400, `${DAY_NAMES[i]}: opening and closing time can't be the same.`);
    const mins = ((Number(close.slice(0, 2)) * 60 + Number(close.slice(3))) - (Number(open.slice(0, 2)) * 60 + Number(open.slice(3))) + 1440) % 1440;
    if (mins < 60) throw new HttpError(400, `${DAY_NAMES[i]}: the bar has to be open at least an hour.`);
    return { open, close };
  });
  return out;
}
/** Open windows (UTC ms) from yesterday through the next week, so the trivia app needs no time-zone maths. */
export function hoursWindows(days, todayStr, tz = DEFAULT_TZ) {
  const out = [];
  for (let off = -1; off <= 8; off++) {
    const date = addDays(todayStr, off), d = days[weekday(date)]; if (!d) continue;
    const start = Date.parse(zonedToUtcIso(date, d.open, tz)), end = Date.parse(zonedToUtcIso(d.close <= d.open ? addDays(date, 1) : date, d.close, tz));
    out.push({ start_ms: start, end_ms: end });
  }
  return out;
}
async function loadHours(db) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(HOURS_KEY).first();
  if (!r) return null; try { const j = JSON.parse(r.value); return Array.isArray(j?.days) && j.days.length === 7 ? j.days : null; } catch { return null; }
}
async function hoursView(db, nowMs) {
  const days = await loadHours(db);
  const view = { configured: !!days, days: days || SUGGESTED_HOURS.map(() => null), suggested: SUGGESTED_HOURS, day_names: DAY_NAMES, open_now: true, next_open_ms: null, closes_ms: null };
  if (days) {
    const w = hoursWindows(days, dateInTz(new Date(nowMs)));
    const cur = w.find((x) => nowMs >= x.start_ms && nowMs < x.end_ms);
    view.open_now = !!cur; view.closes_ms = cur ? cur.end_ms : null; view.next_open_ms = cur ? null : (w.find((x) => x.start_ms > nowMs)?.start_ms ?? null);
  }
  return view;
}

export function registerTriviaNightRoutes(route) {
  route("GET", "/api/trivia/hours", "admin", async ({ env }) => json(await hoursView(env.DB, Date.now())));
  route("PUT", "/api/trivia/hours", "admin", async ({ env, user, request }) => {
    const days = cleanHoursInput(await readJson(request));
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(HOURS_KEY, JSON.stringify({ days })).run();
    await writeAudit(env.DB, { actor: user, action: "trivia_hours_set", detail: days.map((d, i) => `${DAY_NAMES[i].slice(0, 3)} ${d ? `${d.open}-${d.close}` : "closed"}`).join(", ") });
    return json(await hoursView(env.DB, Date.now()));
  });
  route("DELETE", "/api/trivia/hours", "admin", async ({ env, user }) => {
    await env.DB.prepare("DELETE FROM settings WHERE key = ?").bind(HOURS_KEY).run();
    await writeAudit(env.DB, { actor: user, action: "trivia_hours_clear", detail: "always on" });
    return json(await hoursView(env.DB, Date.now()));
  });
  const today = () => dateInTz(new Date());
  route("GET", "/api/trivia/nights", "admin", async ({ env }) => {
    const now = Date.now(), t = await tally(env.DB);
    const rows = (await env.DB.prepare("SELECT * FROM trivia_nights WHERE end_utc >= ? ORDER BY start_utc").bind(new Date(now - 14 * 86400000).toISOString()).all()).results;
    const nights = rows.map((r) => nightView(r, now, t));
    return json({ today: today(), formats: FORMATS, genres: [{ id: "mixed", label: "All topics" }, ...GENRES], live: nights.find((n) => n.status === "live") || null, nights });
  });
  route("GET", "/api/trivia/nights/check", "admin", async ({ env, url }) => {
    const q = url.searchParams, q2 = q.get("questions");
    const genre = q.get("genre") || "mixed"; if (genre !== "mixed" && !GENRE_LABEL[genre]) throw new HttpError(400, "Pick a topic.");
    return json(thinCheck(q.get("format") || "", genre, q2 ? Number(q2) || null : null, await tally(env.DB)));
  });
  const save = async (env, user, b, id) => {
    const n = cleanNight(b, today());
    const clash = await overlapping(env.DB, n.startUtc, n.endUtc, id);
    if (clash) throw new HttpError(409, `That overlaps “${clash.name}” (${nightView(clash, 0, []).when} on ${clash.night_date}). Nights can't overlap.`);
    if (id) {
      await env.DB.prepare("UPDATE trivia_nights SET name=?, night_date=?, start_time=?, end_time=?, start_utc=?, end_utc=?, format=?, genre=?, questions=?, updated_by_name=?, updated_at=datetime('now') WHERE id=?")
        .bind(n.name, n.date, n.start, n.end, n.startUtc, n.endUtc, n.format, n.genre, n.questions, user.name, id).run();
      return id;
    }
    const r = await env.DB.prepare("INSERT INTO trivia_nights (name, night_date, start_time, end_time, start_utc, end_utc, format, genre, questions, updated_by_name) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .bind(n.name, n.date, n.start, n.end, n.startUtc, n.endUtc, n.format, n.genre, n.questions, user.name).run();
    return r.meta.last_row_id;
  };
  const view = async (env, id) => nightView(await env.DB.prepare("SELECT * FROM trivia_nights WHERE id = ?").bind(id).first(), Date.now(), await tally(env.DB));
  route("POST", "/api/trivia/nights", "admin", async ({ env, user, request }) => {
    const id = await save(env, user, await readJson(request), null);
    await writeAudit(env.DB, { actor: user, action: "trivia_night_create", detail: String(id) });
    return json(await view(env, id), 201);
  });
  route("PUT", "/api/trivia/nights/:id", "admin", async ({ env, user, params, request }) => {
    const cur = await env.DB.prepare("SELECT * FROM trivia_nights WHERE id = ?").bind(Number(params.id)).first();
    if (!cur) throw new HttpError(404, "That night isn't there any more.");
    if (Date.parse(cur.end_utc) <= Date.now()) throw new HttpError(400, "That night is over. Schedule a new one instead.");
    const id = await save(env, user, await readJson(request), cur.id);
    await writeAudit(env.DB, { actor: user, action: "trivia_night_edit", detail: String(id) });
    return json(await view(env, id));
  });
  route("DELETE", "/api/trivia/nights/:id", "admin", async ({ env, user, params }) => {
    const cur = await env.DB.prepare("SELECT * FROM trivia_nights WHERE id = ?").bind(Number(params.id)).first();
    if (!cur) throw new HttpError(404, "That night isn't there any more.");
    await env.DB.prepare("DELETE FROM trivia_nights WHERE id = ?").bind(cur.id).run();
    await writeAudit(env.DB, { actor: user, action: "trivia_night_delete", detail: `${cur.id} ${cur.name}` });
    return json({ ok: true });
  });
  // The trivia app: every night that hasn't ended (plus the last day, so a night that just ended is still known). Times in ms.
  route("GET", "/api/trivia/service/nights", null, async ({ env, request }) => {
    serviceAuth(request, env);
    const now = Date.now();
    const rows = (await env.DB.prepare("SELECT * FROM trivia_nights WHERE end_utc >= ? AND start_utc <= ? ORDER BY start_utc LIMIT 60")
      .bind(new Date(now - 86400000).toISOString(), new Date(now + 45 * 86400000).toISOString()).all()).results;
    const days = await loadHours(env.DB);
    return json({ now, hours: days ? { windows: hoursWindows(days, dateInTz(new Date(now))) } : null, nights: rows.map((r) => ({ id: String(r.id), name: r.name, format: r.format, genre: r.genre, questions: r.questions, start_ms: Date.parse(r.start_utc), end_ms: Date.parse(r.end_utc) })) });
  });
}
