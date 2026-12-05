// How-to video attached to a cook recipe (one per dish). Seeded dishes start with a
// YouTube how-to, same pattern as prep (data/cookSeed.js COOK_DEFAULT_VIDEOS). The
// owner can replace it with another YouTube link or an uploaded clip, or restore the default.
import { HttpError, json, readJson } from "./lib/http.js";
import { playable, youtubeVideo, normalizeStepVideo, streamVideo, streamAssetFile } from "./stations/videos.js";
import { COOK_RECIPES, defaultCookVideo } from "./data/cookSeed.js";

const KNOWN = new Set(COOK_RECIPES.map((r) => r.slug));

export { defaultCookVideo };

function rowToVideo(row) {
  if (!row) return null;
  if (row.kind === "asset") return { kind: "asset", asset_key: row.asset_key, title: row.title, is_default: !!row.is_default };
  if (row.kind === "youtube") return playable({ kind: "youtube", youtube_id: row.youtube_id, title: row.youtube_title || row.title, channel: row.youtube_channel, start: row.start_s, end: row.end_s, is_default: !!row.is_default });
  if (row.kind === "upload") return playable({ kind: "upload", video_id: row.video_id, title: row.title });
  return null;
}

export async function ensureCookVideos(db) {
  const { ensureCookSeeded } = await import("./cookRecipes.js");
  await ensureCookSeeded(db);
  // Table is created by migration 0040; skip quietly if a very old local DB is opened without it.
  try { await db.prepare("SELECT 1 FROM cook_recipe_videos LIMIT 1").first(); } catch { return; }
  const recipes = (await db.prepare("SELECT id, slug, title FROM cook_recipes").all()).results;
  const rows = (await db.prepare("SELECT * FROM cook_recipe_videos").all()).results;
  const byId = new Map(rows.map((r) => [r.recipe_id, r]));
  const stmts = [];
  for (const r of recipes) {
    const v = defaultCookVideo(r.slug);
    if (!v) continue;
    const have = byId.get(r.id);
    if (!have) {
      stmts.push(db.prepare(
        `INSERT OR IGNORE INTO cook_recipe_videos (recipe_id, kind, asset_key, title, is_default, youtube_id, youtube_title, youtube_channel)
         VALUES (?, 'youtube', NULL, ?, 1, ?, ?, ?)`
      ).bind(r.id, v.title, v.youtube_id, v.title, v.channel));
      continue;
    }
    // Upgrade generated MP4 defaults (or an older default row) to the YouTube how-to. Leave owner replacements alone.
    if (have.is_default || have.kind === "asset") {
      if (have.kind === "youtube" && have.youtube_id === v.youtube_id && have.is_default) continue;
      stmts.push(db.prepare(
        `UPDATE cook_recipe_videos SET kind = 'youtube', asset_key = NULL, title = ?, is_default = 1,
           youtube_id = ?, youtube_title = ?, youtube_channel = ?, start_s = NULL, end_s = NULL, video_id = NULL, updated_at = datetime('now')
         WHERE recipe_id = ?`
      ).bind(v.title, v.youtube_id, v.title, v.channel, r.id));
    }
  }
  if (stmts.length) await db.batch(stmts);
}

export async function cookVideoMap(db) {
  await ensureCookVideos(db);
  const rows = (await db.prepare("SELECT * FROM cook_recipe_videos").all()).results;
  return new Map(rows.map((r) => [r.recipe_id, rowToVideo(r)]));
}

export async function cookVideoFor(db, recipe) {
  await ensureCookVideos(db);
  const row = await db.prepare("SELECT * FROM cook_recipe_videos WHERE recipe_id = ?").bind(recipe.id).first();
  const video = rowToVideo(row);
  const def = defaultCookVideo(recipe.slug);
  return { video, default_video: def };
}

function requireAdmin(user) { if (!user || user.role !== "admin") throw new HttpError(403, "Managers only."); }

async function recipe(db, id) {
  const r = await db.prepare("SELECT id, slug, title FROM cook_recipes WHERE id = ?").bind(+id).first();
  if (!r) throw new HttpError(404, "Recipe not found.");
  return r;
}

export async function setCookVideo(env, user, id, body, fetcher = fetch) {
  requireAdmin(user);
  const r = await recipe(env.DB, id);
  await ensureCookVideos(env.DB);
  if (body.reset || (body.video && body.video.is_default)) {
    const v = defaultCookVideo(r.slug);
    if (!v) throw new HttpError(400, "This recipe doesn't have a default video.");
    await env.DB.prepare(
      `INSERT INTO cook_recipe_videos (recipe_id, kind, asset_key, title, is_default, youtube_id, youtube_title, youtube_channel, start_s, end_s, video_id, updated_by_name, updated_at)
       VALUES (?, 'youtube', NULL, ?, 1, ?, ?, ?, NULL, NULL, NULL, ?, datetime('now'))
       ON CONFLICT(recipe_id) DO UPDATE SET kind = 'youtube', asset_key = NULL, title = excluded.title, is_default = 1,
         youtube_id = excluded.youtube_id, youtube_title = excluded.youtube_title, youtube_channel = excluded.youtube_channel,
         start_s = NULL, end_s = NULL, video_id = NULL, updated_by_name = excluded.updated_by_name, updated_at = excluded.updated_at`
    ).bind(r.id, v.title, v.youtube_id, v.title, v.channel, user.name).run();
    return { id: r.id, video: v, default_video: v };
  }
  if (body.video === null || body.remove) {
    await env.DB.prepare("DELETE FROM cook_recipe_videos WHERE recipe_id = ?").bind(r.id).run();
    return { id: r.id, video: null, default_video: defaultCookVideo(r.slug) };
  }
  const v = body.video || {};
  if (v.kind === "youtube" || v.url) {
    const yt = v.youtube_id && v.title ? v : await youtubeVideo(v.url || v.youtube_id, { start: v.start, end: v.end }, fetcher);
    await env.DB.prepare(
      `INSERT INTO cook_recipe_videos (recipe_id, kind, asset_key, title, is_default, youtube_id, youtube_title, youtube_channel, start_s, end_s, video_id, updated_by_name, updated_at)
       VALUES (?, 'youtube', NULL, ?, 0, ?, ?, ?, ?, ?, NULL, ?, datetime('now'))
       ON CONFLICT(recipe_id) DO UPDATE SET kind = 'youtube', asset_key = NULL, title = excluded.title, is_default = 0,
         youtube_id = excluded.youtube_id, youtube_title = excluded.youtube_title, youtube_channel = excluded.youtube_channel,
         start_s = excluded.start_s, end_s = excluded.end_s, video_id = NULL, updated_by_name = excluded.updated_by_name, updated_at = excluded.updated_at`
    ).bind(r.id, yt.title, yt.youtube_id, yt.title, yt.channel, yt.start ?? null, yt.end ?? null, user.name).run();
    return { id: r.id, video: playable({ kind: "youtube", youtube_id: yt.youtube_id, title: yt.title, channel: yt.channel, start: yt.start, end: yt.end }), default_video: defaultCookVideo(r.slug) };
  }
  if (v.kind === "upload") {
    const norm = await normalizeStepVideo(env.DB, v, new Set(), fetcher);
    if (!norm) throw new HttpError(400, "That upload didn't finish.");
    await env.DB.prepare(
      `INSERT INTO cook_recipe_videos (recipe_id, kind, asset_key, title, is_default, youtube_id, youtube_title, youtube_channel, start_s, end_s, video_id, updated_by_name, updated_at)
       VALUES (?, 'upload', NULL, ?, 0, NULL, NULL, NULL, NULL, NULL, ?, ?, datetime('now'))
       ON CONFLICT(recipe_id) DO UPDATE SET kind = 'upload', asset_key = NULL, title = excluded.title, is_default = 0,
         youtube_id = NULL, youtube_title = NULL, youtube_channel = NULL, start_s = NULL, end_s = NULL, video_id = excluded.video_id,
         updated_by_name = excluded.updated_by_name, updated_at = excluded.updated_at`
    ).bind(r.id, norm.title, norm.video_id, user.name).run();
    return { id: r.id, video: playable(norm), default_video: defaultCookVideo(r.slug) };
  }
  throw new HttpError(400, "Send a YouTube link, an uploaded clip, or reset to the default video.");
}

export async function streamCookMedia(env, user, id, request) {
  const { canRead } = await import("./cookRecipes.js");
  if (!(await canRead(env.DB, user))) throw new HttpError(403, "The cook recipe book isn't part of your role.");
  const r = await recipe(env.DB, id);
  const row = await env.DB.prepare("SELECT * FROM cook_recipe_videos WHERE recipe_id = ?").bind(r.id).first();
  if (!row) return new Response("Not found", { status: 404 });
  if (row.kind === "upload" && row.video_id) return streamVideo(env, row.video_id, request);
  if (row.kind === "asset" && row.asset_key && env.ASSETS) {
    return streamAssetFile(env, request, `/videos/${row.asset_key}.mp4`);
  }
  return new Response("Not found", { status: 404 });
}

export function registerCookVideoRoutes(route) {
  route("PUT", "/api/cook-recipes/:id/video", "admin", async ({ env, user, params, request }) => json(await setCookVideo(env, user, +params.id, await readJson(request))));
  route("POST", "/api/cook-recipes/:id/video/default", "admin", async ({ env, user, params }) => json(await setCookVideo(env, user, +params.id, { reset: true })));
  route("GET", "/api/cook-recipes/:id/media", "any", async ({ env, user, params, request }) => streamCookMedia(env, user, +params.id, request));
  route("HEAD", "/api/cook-recipes/:id/media", "any", async ({ env, user, params, request }) => streamCookMedia(env, user, +params.id, request));
}
