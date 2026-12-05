// Website editor (owners only: Aaron and Michelle) for the public GravCap site (Worker gravcap-site).
//   Public (read-only, used by gravcap-site over its BACKOFFICE service binding):
//     GET /api/public/website/content     the owners' edits + live events, as small JSON (v: 1)
//     GET /api/public/website/img/:id     an uploaded photo (immutable)
//   Owners:
//     GET    /api/website/cms                       manifest (from the site) + every saved edit + events preview
//     GET    /api/website/cms/site-asset?p=img/x.webp  a default site photo, for the editor's thumbnails
//     PUT    /api/website/cms/text    { key, value }      value null = back to the site's original text
//     PUT    /api/website/cms/alt     { key, value }
//     PUT    /api/website/cms/section { id, hidden }
//     PUT    /api/website/cms/option  { name, value }    events_weekly | events_upcoming ("1" / "0")
//     POST   /api/website/cms/image/:key  raw image body (WebP/JPEG/PNG, resized on the phone first)
//     DELETE /api/website/cms/image/:key  back to the site's original photo
// Edits publish right away: the site re-reads this content every few seconds, so no deploy is needed.
import { json, HttpError, readJson } from "./lib/http.js";
import { writeAudit, clientIp } from "./lib/auth.js";
import { isOwner } from "./preview.js";
import { dateInTz, addDays } from "./lib/time.js";

const SITE_ORIGIN = "https://gravcap-site.gravcapbrewing.workers.dev";
const KEY_RE = /^[a-z0-9-]+\.[a-z0-9]+$/;
const SEC_RE = /^[a-z0-9-]{1,40}$/;
const MAX_TEXT = 2000;
const MAX_IMG = 1_500_000;
const OPTIONS = { events_weekly: "0", events_upcoming: "1" };
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function requireOwner(user) {
  if (!isOwner(user)) throw new HttpError(403, "Only the owners can edit the website.", "owner_only");
}

/** Owner text -> safe HTML. {glow}, **bold**, __italic__, newline = <br>. Everything else is escaped. */
export function renderMarkup(s) {
  let h = esc(String(s ?? "").replace(/\r\n?/g, "\n"));
  h = h.replace(/\{([^{}\n]+)\}/g, '<span class="glow">$1</span>');
  h = h.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  h = h.replace(/__([^_\n]+)__/g, "<em>$1</em>");
  return h.replace(/\n/g, "<br>");
}

export function cleanText(v) {
  if (v === null) return null;
  if (typeof v !== "string") throw new HttpError(400, "Text must be text.");
  const t = v.replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (!t) throw new HttpError(400, "Text can't be empty. Hide the section instead, or use Reset.");
  if (t.length > MAX_TEXT) throw new HttpError(400, `Keep it under ${MAX_TEXT} characters.`);
  return t;
}

/** Image type from its first bytes (never trust the header alone). */
export function sniffImage(b) {
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  return null;
}

async function hexId(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(d.slice(0, 16), (x) => x.toString(16).padStart(2, "0")).join("");
}

// ---------------- events feed (own events -> website Events section) ----------------
function hm12(hhmm) {
  const [h, m] = String(hhmm).split(":").map(Number);
  if (!Number.isFinite(h)) return "";
  const ap = h >= 12 ? "PM" : "AM", h12 = h % 12 || 12;
  return m ? `${h12}:${String(m).padStart(2, "0")} ${ap}` : `${h12} ${ap}`;
}
function timeRange(start, end) {
  const a = hm12(start), b = end ? hm12(end) : "";
  if (!b) return a;
  const [an, ap] = a.split(" "), [bn, bp] = b.split(" ");
  return ap === bp ? `${an}–${bn} ${bp}` : `${a}–${b}`;
}
const dowOf = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();
export function shortWhen(date, time) {
  const [, mo, d] = date.split("-").map(Number);
  return `${DAYS[dowOf(date)]} · ${MONTHS[mo - 1]} ${d}${time ? ` · ${hm12(time)}` : ""}`;
}
/** "Sat, Dec 12 at 1 PM" -> "13:00" (Facebook-style date_text on community_upcoming_events). */
export function timeFromText(t) {
  const m = String(t || "").match(/\bat (\d{1,2})(?::(\d{2}))?\s*(AM|PM)\b/i);
  if (!m) return "";
  let h = Number(m[1]) % 12; if (/pm/i.test(m[3])) h += 12;
  return `${String(h).padStart(2, "0")}:${m[2] || "00"}`;
}

export async function buildEventFeeds(env, opts, now = new Date()) {
  const tz = env.BUSINESS_TZ || "America/Detroit";
  const today = dateInTz(now, tz);
  const out = { weekly: null, upcoming: null, note: null, weekly_rows: [], upcoming_rows: [] };
  const series = (await env.DB.prepare(
    "SELECT id, title, description, weekday, dtstart_local, until_local FROM event_series WHERE status = 'published' AND is_sample = 0 AND freq = 'weekly' AND (until_local IS NULL OR until_local = '' OR until_local >= ?) ORDER BY weekday, dtstart_local"
  ).bind(today).all()).results || [];
  const seriesTitles = new Set(((await env.DB.prepare("SELECT title FROM event_series WHERE status = 'published'").all()).results || []).map((r) => r.title.trim().toLowerCase()));
  for (const s of series) {
    const next = await env.DB.prepare("SELECT starts_local, ends_local FROM events WHERE series_id = ? AND status = 'published' ORDER BY starts_local LIMIT 1").bind(s.id).first();
    const start = String(s.dtstart_local || "").slice(11, 16);
    const end = next?.ends_local ? String(next.ends_local).slice(11, 16) : "";
    out.weekly_rows.push({ day: DAYS[s.weekday] || "", title: s.title, when: `Every ${DAY_NAMES[s.weekday] || ""} · ${timeRange(start, end)}`, description: s.description || "" });
  }
  const horizon = addDays(today, 90);
  const own = (await env.DB.prepare(
    "SELECT title, starts_local FROM events WHERE status = 'published' AND is_sample = 0 AND series_id IS NULL AND substr(starts_local, 1, 10) >= ? AND substr(starts_local, 1, 10) <= ? ORDER BY starts_local LIMIT 20"
  ).bind(today, horizon).all()).results || [];
  const cue = (await env.DB.prepare(
    "SELECT name, start_date, date_text FROM community_upcoming_events WHERE category = 'GravCap' AND start_date >= ? AND start_date <= ? ORDER BY start_date, name LIMIT 60"
  ).bind(today, horizon).all()).results || [];
  const seen = new Set(), rows = [];
  const add = (title, date, time) => {
    const k = `${title.trim().toLowerCase()}|${date}`;
    if (seen.has(k) || seriesTitles.has(title.trim().toLowerCase())) return;
    seen.add(k); rows.push({ title: title.trim(), date, time });
  };
  for (const e of own) add(e.title, e.starts_local.slice(0, 10), e.starts_local.slice(11, 16));
  // A name with 3+ dates in the window is a recurring night (it belongs in the weekly cards), not a one-off.
  const perName = new Map();
  for (const e of cue) { const k = e.name.trim().toLowerCase(); perName.set(k, (perName.get(k) || new Set()).add(e.start_date)); }
  for (const e of cue) if (perName.get(e.name.trim().toLowerCase()).size < 3) add(e.name, e.start_date, timeFromText(e.date_text));
  rows.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  out.upcoming_rows = rows.slice(0, 6);
  if (opts.events_weekly === "1" && out.weekly_rows.length) {
    out.weekly = out.weekly_rows.map((r) => `<article class="night reveal"><span class="day">${esc(r.day)}</span><div><h3>${esc(r.title)}</h3><p class="when">${esc(r.when)}</p>${r.description ? `<p>${esc(r.description)}</p>` : ""}</div></article>`).join("");
  }
  if (opts.events_upcoming === "1" && out.upcoming_rows.length) {
    out.upcoming = out.upcoming_rows.map((r) => `<li><time datetime="${esc(r.date)}${r.time ? `T${esc(r.time)}` : ""}">${esc(shortWhen(r.date, r.time))}</time><b>${esc(r.title)}</b></li>`).join("");
  }
  if (out.weekly || out.upcoming) out.note = "From the GravCap events calendar. Dates can change.";
  return out;
}

// ---------------- content ----------------
async function loadRows(db) {
  return (await db.prepare("SELECT key, kind, value, updated_by, updated_at FROM website_content").all()).results || [];
}
export function optionsFrom(rows) {
  const o = { ...OPTIONS };
  for (const r of rows) if (r.kind === "opt" && r.key in OPTIONS) o[r.key] = r.value === "1" ? "1" : "0";
  return o;
}

export function shapePublic(rows, feeds) {
  const texts = {}, imgs = {}, hidden = [], head = {};
  let updated = "";
  for (const r of rows) {
    if (r.updated_at > updated) updated = r.updated_at;
    if (r.kind === "text") {
      if (r.key === "head.title") head.title = r.value;
      else if (r.key === "head.desc") head.desc = r.value;
      else texts[r.key] = renderMarkup(r.value);
    } else if (r.kind === "img") (imgs[r.key] ||= {}).src = `/cms/img/${r.value}`;
    else if (r.kind === "alt") (imgs[r.key] ||= {}).alt = r.value;
    else if (r.kind === "sec" && r.value === "1") hidden.push(r.key);
  }
  return { v: 1, updated_at: updated, texts, imgs, hidden, head, feeds: { weekly: feeds.weekly, upcoming: feeds.upcoming, note: feeds.note } };
}

export async function publicContent(env, now = new Date()) {
  const rows = await loadRows(env.DB);
  const feeds = await buildEventFeeds(env, optionsFrom(rows), now);
  return shapePublic(rows, feeds);
}

async function upsert(env, user, kind, key, value) {
  await env.DB.prepare(
    "INSERT INTO website_content (key, kind, value, updated_by, updated_at) VALUES (?, ?, ?, ?, datetime('now')) ON CONFLICT(kind, key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at"
  ).bind(key, kind, value, user.name || user.email || "").run();
}
async function remove(env, kind, key) {
  await env.DB.prepare("DELETE FROM website_content WHERE kind = ? AND key = ?").bind(kind, key).run();
}
async function audit(env, user, request, detail) {
  await writeAudit(env.DB, { actor: user, action: "website_edit", detail, ip: clientIp(request) }).catch(() => {});
}

async function siteFetch(env, path) {
  if (!env.SITE) throw new HttpError(503, "The website link (SITE service binding) isn't set up.");
  return env.SITE.fetch(new Request(`${SITE_ORIGIN}${path}`));
}

export function registerWebsiteCmsRoutes(route) {
  route("GET", "/api/public/website/content", null, async ({ env }) => json(await publicContent(env)));
  route("GET", "/api/public/website/img/:id", null, async ({ env, params }) => {
    if (!/^[a-f0-9]{32}$/.test(params.id)) throw new HttpError(404, "Not found.");
    const r = await env.DB.prepare("SELECT mime, bytes FROM website_images WHERE id = ?").bind(params.id).first();
    if (!r) throw new HttpError(404, "Not found.");
    const d = r.bytes;
    const body = d instanceof Uint8Array ? d : d instanceof ArrayBuffer ? new Uint8Array(d) : Uint8Array.from(d);
    return new Response(body, { headers: { "content-type": r.mime, "cache-control": "public, max-age=31536000, immutable" } });
  });

  route("GET", "/api/website/cms", "admin", async ({ env, user }) => {
    requireOwner(user);
    let manifest = null, manifestError = "";
    try {
      const res = await siteFetch(env, "/cms-manifest.json");
      if (!res.ok) throw new Error(`the website answered ${res.status}`);
      manifest = await res.json();
    } catch (e) { manifestError = `Couldn't load the website's list of text and photos (${e.message}).`; }
    const rows = await loadRows(env.DB);
    const opts = optionsFrom(rows);
    const feeds = await buildEventFeeds(env, opts);
    return json({
      site_url: SITE_ORIGIN, manifest, manifest_error: manifestError, options: opts,
      edits: rows.filter((r) => r.kind !== "opt").map((r) => ({ key: r.key, kind: r.kind, value: r.value, updated_by: r.updated_by, updated_at: r.updated_at })),
      events: { weekly: feeds.weekly_rows, upcoming: feeds.upcoming_rows }
    });
  });

  route("GET", "/api/website/cms/site-asset", "admin", async ({ env, user, url }) => {
    requireOwner(user);
    const p = url.searchParams.get("p") || "";
    if (!/^img\/[a-z0-9/_-]+\.(webp|png|jpg|jpeg)$/i.test(p) || p.includes("..")) throw new HttpError(404, "Not found.");
    const res = await siteFetch(env, `/${p}`);
    if (!res.ok) throw new HttpError(404, "Not found.");
    return new Response(res.body, { headers: { "content-type": res.headers.get("content-type") || "image/webp", "cache-control": "private, max-age=3600" } });
  });

  route("PUT", "/api/website/cms/text", "admin", async ({ env, user, request }) => {
    requireOwner(user);
    const b = await readJson(request, 20_000);
    if (!KEY_RE.test(String(b.key || ""))) throw new HttpError(400, "Unknown text block.");
    const v = cleanText(b.value);
    if (v === null) await remove(env, "text", b.key); else await upsert(env, user, "text", b.key, v);
    await audit(env, user, request, `text ${b.key}${v === null ? " reset" : ""}`);
    return json({ ok: true, key: b.key, value: v, html: v === null ? null : renderMarkup(v) });
  });

  route("PUT", "/api/website/cms/alt", "admin", async ({ env, user, request }) => {
    requireOwner(user);
    const b = await readJson(request, 5_000);
    if (!KEY_RE.test(String(b.key || ""))) throw new HttpError(400, "Unknown photo.");
    if (b.value === null) await remove(env, "alt", b.key);
    else {
      const v = String(b.value ?? "").replace(/\s+/g, " ").trim();
      if (v.length > 300) throw new HttpError(400, "Keep the photo description under 300 characters.");
      await upsert(env, user, "alt", b.key, v);
    }
    await audit(env, user, request, `alt ${b.key}`);
    return json({ ok: true });
  });

  route("PUT", "/api/website/cms/section", "admin", async ({ env, user, request }) => {
    requireOwner(user);
    const b = await readJson(request, 2_000);
    if (!SEC_RE.test(String(b.id || "")) || b.id === "head" || b.id === "page") throw new HttpError(400, "That part of the page can't be hidden.");
    if (b.hidden) await upsert(env, user, "sec", b.id, "1"); else await remove(env, "sec", b.id);
    await audit(env, user, request, `section ${b.id} ${b.hidden ? "hidden" : "shown"}`);
    return json({ ok: true, id: b.id, hidden: !!b.hidden });
  });

  route("PUT", "/api/website/cms/option", "admin", async ({ env, user, request }) => {
    requireOwner(user);
    const b = await readJson(request, 2_000);
    if (!(b.name in OPTIONS)) throw new HttpError(400, "Unknown option.");
    await upsert(env, user, "opt", b.name, b.value === "1" || b.value === true ? "1" : "0");
    await audit(env, user, request, `option ${b.name}`);
    return json({ ok: true });
  });

  route("POST", "/api/website/cms/image/:key", "admin", async ({ env, user, request, params, url }) => {
    requireOwner(user);
    if (!KEY_RE.test(params.key)) throw new HttpError(400, "Unknown photo.");
    const len = Number(request.headers.get("content-length") || 0);
    if (len > MAX_IMG) throw new HttpError(413, "That photo is too big even after shrinking. Try another one.");
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (!bytes.length) throw new HttpError(400, "No photo received.");
    if (bytes.length > MAX_IMG) throw new HttpError(413, "That photo is too big even after shrinking. Try another one.");
    const mime = sniffImage(bytes);
    if (!mime) throw new HttpError(415, "Send a JPEG, PNG or WebP photo.");
    const id = await hexId(bytes);
    const w = Math.max(0, Math.min(10000, Number(url.searchParams.get("w")) || 0)) || null;
    const h = Math.max(0, Math.min(10000, Number(url.searchParams.get("h")) || 0)) || null;
    await env.DB.prepare("INSERT OR IGNORE INTO website_images (id, mime, bytes, size, width, height, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, mime, bytes, bytes.length, w, h, user.name || user.email || "").run();
    await upsert(env, user, "img", params.key, id);
    await env.DB.prepare("DELETE FROM website_images WHERE id NOT IN (SELECT value FROM website_content WHERE kind = 'img')").run();
    await audit(env, user, request, `photo ${params.key}`);
    return json({ ok: true, key: params.key, id, src: `/api/public/website/img/${id}`, size: bytes.length, mime }, 201);
  });

  route("DELETE", "/api/website/cms/image/:key", "admin", async ({ env, user, request, params }) => {
    requireOwner(user);
    if (!KEY_RE.test(params.key)) throw new HttpError(400, "Unknown photo.");
    await remove(env, "img", params.key);
    await env.DB.prepare("DELETE FROM website_images WHERE id NOT IN (SELECT value FROM website_content WHERE kind = 'img')").run();
    await audit(env, user, request, `photo ${params.key} reset`);
    return json({ ok: true });
  });
}
