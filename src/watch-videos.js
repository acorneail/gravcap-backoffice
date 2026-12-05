// "Watch video" links: menu items (POS item sheet, Kitchen iPad) and brewing steps (Brew iPad, recipe book).
// Only the owner sets them (back office). Nothing shows until a link is set: no placeholder, no "coming soon".
// Videos never play by themselves; the screens open them only when someone taps "Watch video" (same sheet as the
// Prep Station's step videos). YouTube links (unlisted is fine) play inside the app; any other https link opens in a
// new tab.
import { HttpError, json, readJson } from "./lib/http.js";
import { parseYouTube, youtubeVideo } from "./stations/videos.js";
import { STEP_TYPES, STEP_TYPE_IDS, DEFAULT_CLIPS, stepTypeOf, defaultClip, clipView, isDefaultClip } from "./data/brewStepVideos.js";

export const MAX_URL = 500;

/** "" / null -> null (remove). Otherwise a clean https URL or a 400. */
export function cleanVideoUrl(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  if (s.length > MAX_URL) throw new HttpError(400, "That link is too long.");
  const yt = parseYouTube(s);
  if (yt) return `https://www.youtube.com/watch?v=${yt.id}${yt.start ? `&t=${yt.start}` : ""}`;
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : "https://" + s); } catch { throw new HttpError(400, "Paste a full video link, like https://youtu.be/…"); }
  if (u.protocol !== "https:" || !u.hostname.includes(".") || u.username || u.password) throw new HttpError(400, "Use an https:// video link (YouTube works best).");
  return u.toString();
}

/** What a screen needs to show the button and open the video. */
export function videoView(url) {
  if (!url) return null;
  const yt = parseYouTube(url);
  return yt ? { url, kind: "youtube", youtube_id: yt.id, start: yt.start || null } : { url, kind: "link" };
}

// ---------------- menu items ----------------
export async function menuVideoMaps(db) {
  const rows = (await db.prepare("SELECT item_id, item_name, video_url FROM menu_item_videos").all()).results;
  const byId = new Map(), byName = new Map();
  for (const r of rows) { const v = videoView(r.video_url); byId.set(r.item_id, v); byName.set(r.item_name.trim().toLowerCase(), v); }
  return { byId, byName };
}

/** Add `video` to menu items that have one (others are left exactly as they were). */
export async function withMenuVideos(db, items) {
  const { byId } = await menuVideoMaps(db);
  if (!byId.size) return items;
  return items.map((i) => (byId.has(i.id) ? { ...i, video: byId.get(i.id) } : i));
}

/** Kitchen tickets keep only the item name, so match by name. */
export async function withTicketVideos(db, tickets) {
  const { byName } = await menuVideoMaps(db);
  if (!byName.size) return tickets;
  return tickets.map((t) => ({ ...t, items: t.items.map((i) => { const v = byName.get(String(i.name || "").trim().toLowerCase()); return v ? { ...i, video: v } : i; }) }));
}

// ---------------- brewing steps ----------------
export async function brewStepVideos(db, recipeId) {
  const rows = (await db.prepare("SELECT step_id, video_url FROM brew_step_videos WHERE recipe_id = ?").bind(recipeId).all()).results;
  return new Map(rows.map((r) => [r.step_id, videoView(r.video_url)]));
}

export async function ensureBrewStepTypeVideos(db) {
  const have = new Set((await db.prepare("SELECT step_type FROM brew_step_type_videos").all()).results.map((r) => r.step_type));
  for (const t of STEP_TYPES) {
    if (have.has(t.id)) continue;
    const d = DEFAULT_CLIPS[t.id];
    if (!d) continue;
    await db.prepare("INSERT OR IGNORE INTO brew_step_type_videos (step_type, youtube_id, title, channel, start_s, end_s) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(t.id, d.youtube_id, d.title, d.channel, d.start, d.end).run();
  }
}

export async function sharedStepVideos(db) {
  await ensureBrewStepTypeVideos(db);
  const rows = (await db.prepare("SELECT step_type, youtube_id, title, channel, start_s, end_s FROM brew_step_type_videos").all()).results;
  const m = new Map();
  for (const t of STEP_TYPES) {
    const row = rows.find((r) => r.step_type === t.id);
    const v = row ? clipView(t.id, row, isDefaultClip(t.id, row)) : defaultClip(t.id);
    if (v) m.set(t.id, v);
  }
  return m;
}

export async function publicBrewVideos(db) {
  const shared = await sharedStepVideos(db);
  return STEP_TYPES.map((t) => {
    const v = shared.get(t.id);
    if (!v) return null;
    return { type: t.id, label: t.label, description: t.description || "", title: v.title, channel: v.channel, youtube_id: v.youtube_id, url: v.url, start: v.start, end: v.end };
  }).filter(Boolean);
}

export async function withStepVideos(db, recipeId, steps) {
  const overrides = await brewStepVideos(db, recipeId);
  const shared = await sharedStepVideos(db);
  return (steps || []).map((s) => {
    const type = stepTypeOf(s);
    const video = overrides.get(s.id) || shared.get(type) || null;
    return video ? { ...s, step_type: type, video: { ...video, step_type: type } } : { ...s, step_type: type };
  });
}

/** Seconds from a number, "90", or "1:30" / "1:02:03". */
export function parseClock(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const s = String(raw).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.max(0, Math.min(36000, Math.round(+s)));
  const m = s.match(/^(\d+):([0-5]?\d)(?::([0-5]?\d))?$/);
  if (!m) throw new HttpError(400, "Start and end times should be seconds or mm:ss.");
  const sec = m[3] !== undefined ? (+m[1] * 3600 + +m[2] * 60 + +m[3]) : (+m[1] * 60 + +m[2]);
  return Math.max(0, Math.min(36000, sec));
}


/** Use stored title/channel for a YouTube id we already trust; only new links go out to oEmbed. */
function knownYouTubeFetch(input) {
  const p = parseYouTube(input);
  const known = p && Object.values(DEFAULT_CLIPS).find((d) => d.youtube_id === p.id);
  if (!known) return fetch;
  return async (url) => {
    if (String(url).startsWith("https://www.youtube.com/oembed")) return Response.json({ title: known.title, author_name: known.channel });
    return fetch(url);
  };
}

// ---------------- routes (owner) ----------------
export function registerWatchVideoRoutes(route) {
  // Menu items with their links, for the owner's list in POS Tools.
  route("GET", "/api/menu-videos", "admin", async ({ env }) => {
    const { getMenu } = await import("./pos.js");
    const menu = await getMenu(env);
    const rows = (await env.DB.prepare("SELECT item_id, item_name, video_url, updated_by_name, updated_at FROM menu_item_videos").all()).results;
    const set = new Map(rows.map((r) => [r.item_id, r]));
    const items = menu.items.map((i) => ({ id: i.id, name: i.name, category: i.category, video_url: set.get(i.id)?.video_url || "", updated_by: set.get(i.id)?.updated_by_name || null }));
    return json({ example: !!menu.example, items });
  });
  route("PUT", "/api/menu-videos/:id", "admin", async ({ env, user, params, request }) => {
    const b = await readJson(request);
    const id = String(params.id || "").slice(0, 100);
    if (!id) throw new HttpError(400, "Pick a menu item.");
    const url = cleanVideoUrl(b.video_url);
    if (!url) { await env.DB.prepare("DELETE FROM menu_item_videos WHERE item_id = ?").bind(id).run(); return json({ id, video_url: "", video: null }); }
    const { getMenu } = await import("./pos.js");
    const item = (await getMenu(env)).items.find((i) => i.id === id);
    if (!item) throw new HttpError(404, "That item isn't on the menu.");
    await env.DB.prepare(`INSERT INTO menu_item_videos (item_id, item_name, video_url, updated_by_name, updated_at) VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(item_id) DO UPDATE SET item_name = excluded.item_name, video_url = excluded.video_url, updated_by_name = excluded.updated_by_name, updated_at = excluded.updated_at`)
      .bind(id, item.name, url, user.name).run();
    return json({ id, video_url: url, video: videoView(url) });
  });
  // A brewing step's link (applies to every batch of that recipe, including ones in progress).
  route("PUT", "/api/recipes/:id/step-videos/:stepId", "admin", async ({ env, user, params, request }) => {
    const b = await readJson(request);
    const r = await env.DB.prepare("SELECT id, book, current_version FROM recipes WHERE id = ?").bind(+params.id).first();
    if (!r || r.book !== "brewing") throw new HttpError(404, "That brewing recipe doesn't exist.");
    const v = await env.DB.prepare("SELECT data FROM recipe_versions WHERE recipe_id = ? AND version = ?").bind(r.id, r.current_version).first();
    const stepId = String(params.stepId || "");
    if (!(JSON.parse(v.data).steps || []).some((s) => s.id === stepId)) throw new HttpError(404, "That step isn't in this recipe.");
    const url = cleanVideoUrl(b.video_url);
    if (!url) await env.DB.prepare("DELETE FROM brew_step_videos WHERE recipe_id = ? AND step_id = ?").bind(r.id, stepId).run();
    else await env.DB.prepare(`INSERT INTO brew_step_videos (recipe_id, step_id, video_url, updated_by_name, updated_at) VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(recipe_id, step_id) DO UPDATE SET video_url = excluded.video_url, updated_by_name = excluded.updated_by_name, updated_at = excluded.updated_at`).bind(r.id, stepId, url, user.name).run();
    return json({ step_id: stepId, video_url: url || "", video: videoView(url) });
  });
  // Public list of shared step clips for the no-login brewer page. No recipe data.
  route("GET", "/api/brew-videos", null, async ({ env }) => json({ steps: await publicBrewVideos(env.DB) }));
  // Owner: change the shared clip for a step type (every recipe uses it).
  route("PUT", "/api/brew-step-types/:type", "admin", async ({ env, user, params, request }) => {
    const type = String(params.type || "");
    if (!STEP_TYPE_IDS.has(type)) throw new HttpError(404, "That brew step isn't in the list.");
    await ensureBrewStepTypeVideos(env.DB);
    const b = await readJson(request);
    if (b.reset) {
      const d = DEFAULT_CLIPS[type];
      await env.DB.prepare("UPDATE brew_step_type_videos SET youtube_id = ?, title = ?, channel = ?, start_s = ?, end_s = ?, updated_by_name = ?, updated_at = datetime('now') WHERE step_type = ?")
        .bind(d.youtube_id, d.title, d.channel, d.start, d.end, user.name, type).run();
      return json({ type, video: defaultClip(type) });
    }
    const start = parseClock(b.start), end = parseClock(b.end);
    const yt = await youtubeVideo(b.url || b.video_url, { start, end }, knownYouTubeFetch(b.url || b.video_url));
    await env.DB.prepare("UPDATE brew_step_type_videos SET youtube_id = ?, title = ?, channel = ?, start_s = ?, end_s = ?, updated_by_name = ?, updated_at = datetime('now') WHERE step_type = ?")
      .bind(yt.youtube_id, yt.title, yt.channel, yt.start, yt.end, user.name, type).run();
    return json({ type, video: clipView(type, yt, isDefaultClip(type, yt)) });
  });
}
