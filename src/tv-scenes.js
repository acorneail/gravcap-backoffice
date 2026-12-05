// Named TV scenes: each one stores every Main Bar TV's screen and music, and can be applied all at once
// from the back office or the Manager iPad. New games added to SWITCH_GAMES are available automatically.
import { HttpError, json, readJson } from "./lib/http.js";
import { clientIp, writeAudit } from "./lib/auth.js";
import {
  TV_COUNT, SWITCH_SCREENS, TRIVIA_FORMATS, parseScreen, canonicalScreenId,
  assignments, requestFormat, switcherUser
} from "./tv-switcher.js";
import { musicMap, setAllMusic, parseMusicSetting, genreList } from "./tv-music.js";

export const SCENES_PAGE_RE = /^\/scenes\/?$/;
const NOSTORE = { "cache-control": "no-store" };
const HTML = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
const SEC = { "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "strict-transport-security": "max-age=31536000; includeSubDomains", "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()", "cross-origin-resource-policy": "same-origin" };
const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
const nowIso = () => new Date().toISOString();
const DEFAULT_SCREEN = "trivia:bar:bar";

export function normalizeSceneName(s) {
  return String(s || "").replace(/\s+/g, " ").trim().slice(0, 60);
}

export function normalizePayload(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (let n = 1; n <= TV_COUNT; n++) {
    const item = src[n] || src[String(n)] || {};
    const screen = canonicalScreenId(item.screen) || DEFAULT_SCREEN;
    const { music, speed, vocals } = parseMusicSetting(item);
    out[n] = { screen, music, speed, vocals };
  }
  return out;
}

async function currentPayload(db) {
  const screens = await assignments(db);
  const music = await musicMap(db);
  const out = {};
  for (let n = 1; n <= TV_COUNT; n++) out[n] = { screen: screens[n], music: music[n].music, speed: music[n].speed, vocals: music[n].vocals };
  return out;
}

function row(r) {
  let payload = {};
  try { payload = JSON.parse(r.payload); } catch { payload = {}; }
  return { id: r.id, name: r.name, tvs: normalizePayload(payload), created_at: r.created_at, updated_at: r.updated_at };
}

export async function applyPayload(env, payload, user, request) {
  const tvs = normalizePayload(payload);
  const a = {};
  for (let n = 1; n <= TV_COUNT; n++) a[n] = tvs[n].screen;
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind("tv_assign", JSON.stringify(a)).run();
  await setAllMusic(env.DB, tvs);
  const started = [];
  for (let n = 1; n <= TV_COUNT; n++) {
    const p = parseScreen(tvs[n].screen);
    if (p?.kind === "trivia" && p.format && p.format !== "bar") {
      started.push({ tv: n, ...(await requestFormat(env, p.room, p.format)) });
    }
  }
  await writeAudit(env.DB, { actor: user, action: "tv_scene_applied", detail: Object.values(tvs).map((t) => t.screen).join(", ").slice(0, 200), ip: clientIp(request) }).catch(() => {});
  return { ok: true, tvs, started };
}

function scenesPage() {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>TV scenes · Gravcap Brewing</title><link rel="icon" href="/assets/gravcap-logo.png"><link rel="stylesheet" href="/css/styles.css"><link rel="stylesheet" href="/css/tv-music.css"></head>
<body class="employee-page mus-page"><header class="emp-topbar"><div class="emp-topbar-left"><div class="emp-topbar-logo"><img src="/assets/gravcap-logo.png" alt="" width="206" height="240" /></div>
<div><div class="topbar-eyebrow">GRAVCAP BREWING · OWNERS &amp; MANAGERS</div><h1 class="emp-topbar-title">TV scenes</h1></div></div>
<div class="row-actions"><a class="btn btn-outline btn-sm" href="/tv-switcher">TV switcher</a><a class="btn btn-outline btn-sm" href="/music">Music catalog</a><a class="btn btn-outline btn-sm" href="/">Back office</a></div></header>
<p class="tsw-note mus-note">A scene remembers what every Main Bar TV shows and its music, including genre, speed, and whether vocals are on. Apply one here or with a button on the Manager iPad. Karaoke (Now Singing) will be added as an option when that game is built.</p>
<main class="mus-main" id="scnMain"><p class="muted">Loading…</p></main>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script type="module" src="/js/tv-scenes.js"></script></body></html>`;
}

export async function scenesEditorPage(request, env) {
  const user = await switcherUser(env, request, { touch: true });
  if (!user) return new Response(null, { status: 302, headers: { location: "/login.html?next=/scenes" } });
  return new Response(scenesPage(), { headers: { ...HTML, ...SEC, "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'", "x-frame-options": "DENY" } });
}

export function registerTvSceneRoutes(route) {
  route("GET", "/api/tv/scenes", null, async ({ env, request }) => {
    if (!(await switcherUser(env, request))) throw new HttpError(401, "Please sign in.");
    const rows = (await env.DB.prepare("SELECT id, name, payload, created_at, updated_at FROM tv_scenes ORDER BY name COLLATE NOCASE").all()).results || [];
    return json({
      scenes: rows.map(row),
      screens: SWITCH_SCREENS.map((s) => ({ id: s.id, name: s.name })),
      formats: TRIVIA_FORMATS,
      genres: await genreList(env.DB),
      current: await currentPayload(env.DB)
    }, 200, NOSTORE);
  });
  route("POST", "/api/tv/scenes", null, async ({ env, request }) => {
    const user = await switcherUser(env, request, { touch: true });
    if (!user) throw new HttpError(401, "Please sign in.");
    const b = await readJson(request, 8000);
    const name = normalizeSceneName(b.name);
    if (!name) throw new HttpError(400, "Give this scene a name.");
    const fromCurrent = !!b.from_current;
    const tvs = fromCurrent ? await currentPayload(env.DB) : normalizePayload(b.tvs);
    const id = rid(), at = nowIso();
    await env.DB.prepare("INSERT INTO tv_scenes (id, name, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(id, name, JSON.stringify(tvs), at, at).run();
    await writeAudit(env.DB, { actor: user, action: "tv_scene_created", detail: name, ip: clientIp(request) }).catch(() => {});
    return json({ ok: true, scene: { id, name, tvs, created_at: at, updated_at: at } }, 201, NOSTORE);
  });
  route("PUT", "/api/tv/scenes/:id", null, async ({ env, request, params }) => {
    const user = await switcherUser(env, request, { touch: true });
    if (!user) throw new HttpError(401, "Please sign in.");
    if (!/^[a-f0-9]{12}$/.test(params.id)) throw new HttpError(404, "Not found.");
    const existing = await env.DB.prepare("SELECT * FROM tv_scenes WHERE id = ?").bind(params.id).first();
    if (!existing) throw new HttpError(404, "That scene isn't here.");
    const b = await readJson(request, 8000);
    const name = b.name !== undefined ? normalizeSceneName(b.name) : existing.name;
    if (!name) throw new HttpError(400, "Give this scene a name.");
    const tvs = b.tvs ? normalizePayload(b.tvs) : row(existing).tvs;
    const at = nowIso();
    await env.DB.prepare("UPDATE tv_scenes SET name = ?, payload = ?, updated_at = ? WHERE id = ?").bind(name, JSON.stringify(tvs), at, existing.id).run();
    return json({ ok: true, scene: { id: existing.id, name, tvs, updated_at: at } }, 200, NOSTORE);
  });
  route("DELETE", "/api/tv/scenes/:id", null, async ({ env, request, params }) => {
    const user = await switcherUser(env, request, { touch: true });
    if (!user) throw new HttpError(401, "Please sign in.");
    if (!/^[a-f0-9]{12}$/.test(params.id)) throw new HttpError(404, "Not found.");
    const existing = await env.DB.prepare("SELECT * FROM tv_scenes WHERE id = ?").bind(params.id).first();
    if (!existing) throw new HttpError(404, "That scene isn't here.");
    await env.DB.prepare("DELETE FROM tv_scenes WHERE id = ?").bind(existing.id).run();
    await writeAudit(env.DB, { actor: user, action: "tv_scene_deleted", detail: existing.name, ip: clientIp(request) }).catch(() => {});
    return json({ ok: true }, 200, NOSTORE);
  });
  route("POST", "/api/tv/scenes/:id/apply", null, async ({ env, request, params }) => {
    const user = await switcherUser(env, request, { touch: true });
    if (!user) throw new HttpError(401, "Please sign in.");
    if (!/^[a-f0-9]{12}$/.test(params.id)) throw new HttpError(404, "Not found.");
    const existing = await env.DB.prepare("SELECT * FROM tv_scenes WHERE id = ?").bind(params.id).first();
    if (!existing) throw new HttpError(404, "That scene isn't here.");
    const result = await applyPayload(env, row(existing).tvs, user, request);
    return json({ ok: true, name: existing.name, ...result }, 200, NOSTORE);
  });
}
