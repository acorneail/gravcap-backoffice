// Music catalog (back office) and the quiet per-TV soundtrack on /tv/1..6.
// Files go to R2 when the MUSIC binding is present; otherwise they are stored as D1 chunks so the
// catalog works before R2 is enabled on the account (R2 currently needs a payment method).
import { mp3FrameStats } from "../public/js/mp3-frames.js";
import { HttpError, json } from "./lib/http.js";
import { clientIp, writeAudit } from "./lib/auth.js";
import { parseRange } from "./stations/videos.js";
import { isMp3, readMp3Tags, normalizeGenre, normalizeTitle } from "./id3.js";
import { switcherUser, TV_COUNT } from "./tv-switcher.js";

export const MUSIC_PAGE_RE = /^\/music\/?$/;
export const MAX_MUSIC_BYTES = 20 * 1024 * 1024;
export const CHUNK = 240_000;
const KEY = { music: "tv_music", crossfade: "tv_music_crossfade" };
const NOSTORE = { "cache-control": "no-store" };
const HTML = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
const SEC = { "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "strict-transport-security": "max-age=31536000; includeSubDomains", "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()", "cross-origin-resource-policy": "same-origin" };
const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
const nowIso = () => new Date().toISOString();
const hasR2 = (env) => !!(env && env.MUSIC);

async function getJson(db, key, fallback) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  if (!r) return fallback;
  try { return JSON.parse(r.value) ?? fallback; } catch { return fallback; }
}
async function putJson(db, key, value) {
  await db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, JSON.stringify(value)).run();
}

export const SPEED_VALUES = ["slow", "moderate", "upbeat"];
export const SPEED_LABELS = { any: "Any speed", slow: "Slow", moderate: "Moderate", upbeat: "Upbeat" };

export function canonMusic(value) {
  if (value && typeof value === "object") value = value.music ?? value.genre ?? "off";
  const raw = String(value ?? "off").trim();
  if (!raw || raw.toLowerCase() === "off") return "off";
  if (raw.toLowerCase() === "all") return "all";
  return normalizeGenre(raw) || "off";
}

export function canonSpeed(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  if (raw === "slow" || raw === "moderate" || raw === "upbeat") return raw;
  return "any";
}

export function trackSpeed(value) {
  const s = canonSpeed(value);
  return s === "any" ? "moderate" : s;
}

export function canonVocals(value) {
  return String(value ?? "on").trim().toLowerCase() === "off" ? "off" : "on";
}

export function parseMusicSetting(value) {
  if (value && typeof value === "object") {
    return { music: canonMusic(value.music ?? value.genre), speed: canonSpeed(value.speed), vocals: canonVocals(value.vocals) };
  }
  return { music: canonMusic(value), speed: "any", vocals: "on" };
}

export function storeMusicSetting(value) {
  const { music, speed, vocals } = parseMusicSetting(value);
  if (music === "off") return "off";
  if (vocals === "on" && speed === "any") return music;
  if (vocals === "on") return { music, speed };
  const out = { music, vocals };
  if (speed !== "any") out.speed = speed;
  return out;
}

export const CROSSFADE_MIN_SEC = 3;
export const CROSSFADE_MAX_SEC = 8;
export const CROSSFADE_DEFAULT_SEC = 5;
const CROSSFADE_DEFAULT = { enabled: true, seconds: CROSSFADE_DEFAULT_SEC };

export function canonCrossfadeEnabled(value, fallback = true) {
  if (value === undefined || value === null || value === "") return fallback;
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  const raw = String(value).trim().toLowerCase();
  if (raw === "on" || raw === "true" || raw === "1" || raw === "yes") return true;
  if (raw === "off" || raw === "false" || raw === "0" || raw === "no") return false;
  return fallback;
}

export function canonCrossfadeSeconds(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return CROSSFADE_DEFAULT_SEC;
  return Math.min(CROSSFADE_MAX_SEC, Math.max(CROSSFADE_MIN_SEC, Math.round(n)));
}

export function parseCrossfadeSetting(value) {
  if (value && typeof value === "object") {
    return {
      enabled: canonCrossfadeEnabled(value.enabled ?? value.on ?? value.crossfade, true),
      seconds: canonCrossfadeSeconds(value.seconds ?? value.fade_seconds ?? value.length)
    };
  }
  if (typeof value === "number") return { enabled: true, seconds: canonCrossfadeSeconds(value) };
  if (value !== undefined && value !== null && value !== "") {
    return { enabled: canonCrossfadeEnabled(value, true), seconds: CROSSFADE_DEFAULT_SEC };
  }
  return { ...CROSSFADE_DEFAULT };
}

export function storeCrossfadeSetting(value) {
  return parseCrossfadeSetting(value);
}

// How long to overlap two tracks. 0 means skip crossfade and use the existing cut or gapless join.
export function effectiveCrossfadeSeconds(enabled, fadeSec, durationSec) {
  if (!enabled) return 0;
  const configured = canonCrossfadeSeconds(fadeSec);
  const dur = Number(durationSec);
  if (!Number.isFinite(dur) || dur <= 0) return 0;
  const effective = Math.min(configured, dur / 2);
  return effective < 1 ? 0 : effective;
}

export function shouldStartCrossfade(enabled, fadeSec, durationSec, remainingSec) {
  const fade = effectiveCrossfadeSeconds(enabled, fadeSec, durationSec);
  if (!fade) return false;
  const left = Number(remainingSec);
  if (!Number.isFinite(left)) return false;
  return left <= fade + 0.05;
}

// Mid-song skip or music-off: fade over the setting, or whatever time is left if that's shorter.
export function skipCrossfadeSeconds(enabled, fadeSec, remainingSec) {
  if (!enabled) return 0;
  const configured = canonCrossfadeSeconds(fadeSec);
  const left = Number(remainingSec);
  if (!Number.isFinite(left) || left < 0.4) return 0;
  return Math.min(configured, left);
}

export function musicFilterLabel({ music, speed, vocals } = {}) {
  if (!music || music === "off") return "Off";
  const genre = music === "all" ? "All songs" : music;
  const s = canonSpeed(speed);
  const base = s === "any" ? genre : `${genre} · ${SPEED_LABELS[s] || s}`;
  return canonVocals(vocals) === "off" ? `${base} · Vocals off` : base;
}

export function trackMatches(track, setting) {
  const { music, speed } = parseMusicSetting(setting);
  if (music === "off") return false;
  if (music !== "all" && (track.genre || "").toLowerCase() !== music.toLowerCase()) return false;
  if (speed !== "any" && trackSpeed(track.speed) !== speed) return false;
  return true;
}

export const STEM_KIND = "instrumental";
export function stemMatchTitle(filename) {
  let s = String(filename || "").replace(/^.*[\\/]/, "").replace(/\.mp3$/i, "");
  s = s.replace(/\s*[-–—_]\s*(instrumental|backing(?:\s*track)?|no\s*vocals)\s*$/i, "");
  s = s.replace(/\s*[\(\[\{]\s*(instrumental|backing(?:\s*track)?|no\s*vocals|karaoke|minus\s*one)\s*[\)\]\}]\s*$/i, "");
  s = s.replace(/\s+(instrumental|backing(?:\s*track)?|no\s*vocals|karaoke|minus\s*one)\s*$/i, "");
  return s.replace(/\s+/g, " ").trim();
}

function zipMemberBase(name) {
  return String(name || "").replace(/^.*[\\/]/, "");
}

export function isBackingFilename(name) {
  const base = zipMemberBase(name).replace(/\.mp3$/i, "");
  return /\b(instrumental|backing(?:\s*track)?|no\s*vocals|karaoke|minus\s*one)\b/i.test(base);
}

export function isVocalsFilename(name) {
  const base = zipMemberBase(name).replace(/\.mp3$/i, "");
  return /\b(vocal|vocals|lead)\b/i.test(base) && !isBackingFilename(name);
}

// Pick the instrumental MP3 from a Suno (or similarly named) stem zip.
// Suno 2-stem zips label both files "N Lead Vocal.mp3": index 0 is the isolated
// vocal, index 1 is the instrumental. Picking 0 attaches dry vocals as the
// backing track (the When the Taproom Fills / The Lights Are Up in Town bug).
export function pickStemZipInstrumental(memberNames) {
  const mp3s = (memberNames || []).filter((m) => /\.mp3$/i.test(String(m)));
  const backing = mp3s.filter((m) => isBackingFilename(m) && !isVocalsFilename(m));
  if (backing.length) return backing[0];
  const suno = [];
  for (const m of mp3s) {
    const match = zipMemberBase(m).match(/^(\d+)\s+Lead Vocal\.mp3$/i);
    if (match) suno.push({ m, i: Number(match[1]) });
  }
  suno.sort((a, b) => a.i - b.i);
  if (suno.length >= 2) return suno[suno.length - 1].m;
  if (suno.length === 1 && suno[0].i > 0) return suno[0].m;
  return mp3s.find((m) => !isVocalsFilename(m)) || null;
}

export function stemChunkId(trackId, kind = STEM_KIND) {
  return `${trackId}:${kind === "instrumental" ? "inst" : String(kind).replace(/[^a-z0-9]/g, "").slice(0, 12) || "inst"}`;
}

export function hasInstrumental(track) {
  return !!(track && (track.has_instrumental === 1 || track.has_instrumental === true || track.has_instrumental === "1"));
}

export function includeTrack(track, setting) {
  if (!trackMatches(track, setting)) return false;
  if (canonVocals(parseMusicSetting(setting).vocals) === "off" && !hasInstrumental(track)) return false;
  return true;
}

export function trackStreamPath(track, setting) {
  const { vocals } = parseMusicSetting(setting);
  return vocals === "off" ? `/api/public/music/${track.id}/instrumental` : `/api/public/music/${track.id}`;
}

function persistMap(map) {
  const stored = {};
  for (let n = 1; n <= TV_COUNT; n++) stored[n] = storeMusicSetting(map[n]);
  return stored;
}

export async function musicMap(db) {
  const a = await getJson(db, KEY.music, {});
  const out = {};
  for (let n = 1; n <= TV_COUNT; n++) out[n] = parseMusicSetting(a[n]);
  return out;
}

export async function setTvMusic(db, n, value) {
  const a = await musicMap(db);
  a[n] = parseMusicSetting(value);
  await putJson(db, KEY.music, persistMap(a));
  return a;
}

export async function setAllMusic(db, map) {
  const a = {};
  for (let n = 1; n <= TV_COUNT; n++) a[n] = parseMusicSetting(map?.[n]);
  await putJson(db, KEY.music, persistMap(a));
  return a;
}

export async function crossfadeSetting(db) {
  return parseCrossfadeSetting(await getJson(db, KEY.crossfade, CROSSFADE_DEFAULT));
}

export async function setCrossfadeSetting(db, value) {
  const stored = storeCrossfadeSetting(value);
  await putJson(db, KEY.crossfade, stored);
  return stored;
}

export function crossfadePublic(setting) {
  const { enabled, seconds } = parseCrossfadeSetting(setting);
  return { crossfade: enabled, fade_seconds: seconds };
}

export async function genreList(db) {
  const rows = (await db.prepare("SELECT DISTINCT genre FROM music_tracks WHERE enabled = 1 AND trim(genre) != '' ORDER BY genre COLLATE NOCASE").all()).results || [];
  return rows.map((r) => r.genre);
}

function rowPublic(r, origin, setting) {
  const { vocals } = parseMusicSetting(setting);
  const duration = vocals === "off" && r.instrumental_duration_ms ? r.instrumental_duration_ms : (r.duration_ms || 0);
  return {
    id: r.id,
    title: r.title,
    artist: r.artist || "",
    genre: r.genre || "",
    duration_ms: duration,
    url: `${origin}${trackStreamPath(r, setting)}`
  };
}

export async function playlistFor(db, setting, origin) {
  const { music, speed, vocals } = parseMusicSetting(setting);
  if (music === "off") return { music, speed: "any", vocals: "on", tracks: [] };
  const all = (await db.prepare(
    `SELECT t.id, t.title, t.artist, t.genre, t.speed, t.duration_ms,
            CASE WHEN s.track_id IS NOT NULL THEN 1 ELSE 0 END AS has_instrumental,
            COALESCE(s.duration_ms, 0) AS instrumental_duration_ms
     FROM music_tracks t
     LEFT JOIN music_stems s ON s.track_id = t.id AND s.kind = 'instrumental'
     WHERE t.enabled = 1
     ORDER BY t.title COLLATE NOCASE`
  ).all()).results || [];
  const tracks = all.filter((t) => includeTrack(t, { music, speed, vocals }));
  return { music, speed, vocals, tracks: tracks.map((t) => rowPublic(t, origin, { music, speed, vocals })) };
}

function chunkKeysFor(trackId, r2Key) {
  const keys = [];
  if (trackId) keys.push(String(trackId));
  if (r2Key) keys.push(String(r2Key).replace(/^music\//, ""));
  if (trackId && !String(trackId).endsWith(".mp3")) keys.push(`${trackId}.mp3`);
  return [...new Set(keys.filter(Boolean))];
}
async function resolveChunkKey(db, t) {
  for (const key of chunkKeysFor(t.id, t.r2_key)) {
    const row = await db.prepare("SELECT 1 AS ok FROM music_chunks WHERE track_id = ? LIMIT 1").bind(key).first();
    if (row) return key;
  }
  return chunkKeysFor(t.id, t.r2_key)[0] || t.id;
}

async function putObject(env, key, bytes, type, trackId) {
  if (hasR2(env)) {
    await env.MUSIC.put(key, bytes, { httpMetadata: { contentType: type } });
    return { storage: "r2", r2_key: key };
  }
  // Store chunks under the catalog id (not "id.mp3") so the player can find them.
  const id = trackId || String(key).replace(/^music\//, "").replace(/\.mp3$/i, "");
  const stale = chunkKeysFor(id, key);
  const stmts = stale.map((k) => env.DB.prepare("DELETE FROM music_chunks WHERE track_id = ?").bind(k));
  for (let i = 0, idx = 0; i < bytes.length; i += CHUNK, idx++) {
    stmts.push(env.DB.prepare("INSERT INTO music_chunks (track_id, idx, data) VALUES (?, ?, ?)").bind(id, idx, bytes.subarray(i, i + CHUNK)));
  }
  await env.DB.batch(stmts);
  return { storage: "d1", r2_key: key };
}

async function deleteObject(env, id, storage, key) {
  if (storage === "r2" && hasR2(env) && key) await env.MUSIC.delete(key).catch(() => {});
  for (const k of chunkKeysFor(id, key)) {
    await env.DB.prepare("DELETE FROM music_chunks WHERE track_id = ?").bind(k).run();
  }
}

async function streamTrack(env, id, request) {
  const t = await env.DB.prepare("SELECT * FROM music_tracks WHERE id = ?").bind(id).first();
  if (!t || !t.enabled) return new Response("Not found", { status: 404 });
  const size = t.size_bytes | 0;
  const range = parseRange(request.headers.get("range"), size);
  if (range === "bad") return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}`, "accept-ranges": "bytes" } });
  const [start, end] = range || [0, Math.max(0, size - 1)];
  const headers = {
    "content-type": "audio/mpeg",
    "accept-ranges": "bytes",
    "content-length": String(end - start + 1),
    "cache-control": "private, max-age=3600",
    "x-content-type-options": "nosniff"
  };
  if (range) headers["content-range"] = `bytes ${start}-${end}/${size}`;
  const status = range ? 206 : 200;
  if (request.method === "HEAD") return new Response(null, { status, headers });
  if (t.storage === "r2") {
    if (!hasR2(env)) return new Response("Music storage isn't connected.", { status: 503 });
    const obj = await env.MUSIC.get(t.r2_key, { range: { offset: start, length: end - start + 1 } });
    if (!obj) return new Response("Not found", { status: 404 });
    return new Response(obj.body, { status, headers });
  }
  const first = Math.floor(start / CHUNK), last = Math.floor(end / CHUNK);
  const db = env.DB;
  const chunkKey = await resolveChunkKey(db, t);
  const stream = new ReadableStream({
    async start(ctrl) {
      try {
        for (let i = first; i <= last; i++) {
          const c = await db.prepare("SELECT data FROM music_chunks WHERE track_id = ? AND idx = ?").bind(chunkKey, i).first();
          if (!c) throw new Error("missing chunk");
          const d = c.data;
          const bytes = d instanceof Uint8Array ? d : d instanceof ArrayBuffer ? new Uint8Array(d) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : Uint8Array.from(d);
          const base = i * CHUNK;
          const a = Math.max(start, base) - base, b = Math.min(end, base + bytes.byteLength - 1) - base;
          ctrl.enqueue(bytes.slice(a, b + 1));
        }
        ctrl.close();
      } catch (e) { ctrl.error(e); }
    }
  });
  return new Response(stream, { status, headers });
}

async function saveUpload(env, file, genreOverride, originalName, speedValue) {
  const buf = new Uint8Array(await file.arrayBuffer());
  if (!buf.byteLength) throw new HttpError(411, "That file was empty.");
  if (buf.byteLength > MAX_MUSIC_BYTES) throw new HttpError(413, "Each song can be up to 20 MB.");
  if (!isMp3(buf)) throw new HttpError(415, `${originalName} doesn't look like an MP3.`);
  const tags = readMp3Tags(buf, originalName);
  const genre = normalizeGenre(genreOverride) || tags.genre;
  const speed = trackSpeed(speedValue);
  const id = rid();
  const key = `music/${id}.mp3`;
  const stored = await putObject(env, key, buf, "audio/mpeg", id);
  const at = nowIso();
  await env.DB.prepare(
    `INSERT INTO music_tracks (id, title, artist, genre, speed, duration_ms, size_bytes, storage, r2_key, original_name, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).bind(id, tags.title, tags.artist, genre, speed, tags.duration_ms, buf.byteLength, stored.storage, stored.r2_key, String(originalName || "").slice(0, 160), at, at).run();
  return {
    id, title: tags.title, artist: tags.artist, genre, speed, duration_ms: tags.duration_ms,
    size_bytes: buf.byteLength, enabled: 1, needs_genre: !genre, original_name: originalName
  };
}

async function saveInstrumental(env, trackId, file, originalName) {
  const t = await env.DB.prepare("SELECT * FROM music_tracks WHERE id = ?").bind(trackId).first();
  if (!t) throw new HttpError(404, "That song isn't in the catalog.");
  const buf = new Uint8Array(await file.arrayBuffer());
  if (!buf.byteLength) throw new HttpError(411, "That file was empty.");
  if (buf.byteLength > MAX_MUSIC_BYTES) throw new HttpError(413, "Each backing track can be up to 20 MB.");
  if (!isMp3(buf)) throw new HttpError(415, `${originalName} doesn't look like an MP3.`);
  const tags = readMp3Tags(buf, originalName);
  // Suno stem files often carry a wrong length in their header; the frame walk is the true length.
  const frames = mp3FrameStats(buf);
  if (frames.frames > 100) tags.duration_ms = frames.duration_ms;
  const chunkId = stemChunkId(t.id);
  const key = `music/${chunkId}.mp3`;
  const existing = await env.DB.prepare("SELECT * FROM music_stems WHERE track_id = ? AND kind = 'instrumental'").bind(t.id).first();
  if (existing) await deleteObject(env, chunkId, existing.storage, existing.r2_key);
  const stored = await putObject(env, key, buf, "audio/mpeg", chunkId);
  const at = nowIso();
  await env.DB.prepare(
    `INSERT INTO music_stems (track_id, kind, storage, r2_key, size_bytes, duration_ms, original_name, created_at, updated_at)
     VALUES (?, 'instrumental', ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(track_id, kind) DO UPDATE SET
       storage = excluded.storage, r2_key = excluded.r2_key, size_bytes = excluded.size_bytes,
       duration_ms = excluded.duration_ms, original_name = excluded.original_name, updated_at = excluded.updated_at`
  ).bind(t.id, stored.storage, stored.r2_key, buf.byteLength, tags.duration_ms, String(originalName || "").slice(0, 160), existing?.created_at || at, at).run();
  await env.DB.prepare("UPDATE music_tracks SET updated_at = ? WHERE id = ?").bind(at, t.id).run();
  return {
    id: t.id, title: t.title, has_instrumental: 1,
    instrumental_size_bytes: buf.byteLength,
    instrumental_duration_ms: tags.duration_ms,
    instrumental_original_name: String(originalName || "").slice(0, 160)
  };
}

async function streamStem(env, trackId, kind, request) {
  const t = await env.DB.prepare("SELECT * FROM music_tracks WHERE id = ?").bind(trackId).first();
  if (!t || !t.enabled) return new Response("Not found", { status: 404 });
  const stem = await env.DB.prepare("SELECT * FROM music_stems WHERE track_id = ? AND kind = ?").bind(trackId, kind).first();
  if (!stem) return new Response("Not found", { status: 404 });
  const size = stem.size_bytes | 0;
  const range = parseRange(request.headers.get("range"), size);
  if (range === "bad") return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}`, "accept-ranges": "bytes" } });
  const [start, end] = range || [0, Math.max(0, size - 1)];
  const headers = {
    "content-type": "audio/mpeg",
    "accept-ranges": "bytes",
    "content-length": String(end - start + 1),
    "cache-control": "private, max-age=3600",
    "x-content-type-options": "nosniff"
  };
  if (range) headers["content-range"] = `bytes ${start}-${end}/${size}`;
  const status = range ? 206 : 200;
  if (request.method === "HEAD") return new Response(null, { status, headers });
  if (stem.storage === "r2") {
    if (!hasR2(env)) return new Response("Music storage isn't connected.", { status: 503 });
    const obj = await env.MUSIC.get(stem.r2_key, { range: { offset: start, length: end - start + 1 } });
    if (!obj) return new Response("Not found", { status: 404 });
    return new Response(obj.body, { status, headers });
  }
  const first = Math.floor(start / CHUNK), last = Math.floor(end / CHUNK);
  const db = env.DB;
  const chunkKey = stemChunkId(trackId, kind);
  const resolved = await (async () => {
    for (const key of chunkKeysFor(chunkKey, stem.r2_key)) {
      const row = await db.prepare("SELECT 1 AS ok FROM music_chunks WHERE track_id = ? LIMIT 1").bind(key).first();
      if (row) return key;
    }
    return chunkKey;
  })();
  const stream = new ReadableStream({
    async start(ctrl) {
      try {
        for (let i = first; i <= last; i++) {
          const c = await db.prepare("SELECT data FROM music_chunks WHERE track_id = ? AND idx = ?").bind(resolved, i).first();
          if (!c) throw new Error("missing chunk");
          const d = c.data;
          const bytes = d instanceof Uint8Array ? d : d instanceof ArrayBuffer ? new Uint8Array(d) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : Uint8Array.from(d);
          const base = i * CHUNK;
          const a = Math.max(start, base) - base, b = Math.min(end, base + bytes.byteLength - 1) - base;
          ctrl.enqueue(bytes.slice(a, b + 1));
        }
        ctrl.close();
      } catch (e) { ctrl.error(e); }
    }
  });
  return new Response(stream, { status, headers });
}

function catalogPage() {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Music catalog · Gravcap Brewing</title><link rel="icon" href="/assets/gravcap-logo.png"><link rel="stylesheet" href="/css/styles.css"><link rel="stylesheet" href="/css/tv-music.css"></head>
<body class="employee-page mus-page"><header class="emp-topbar"><div class="emp-topbar-left"><div class="emp-topbar-logo"><img src="/assets/gravcap-logo.png" alt="" width="206" height="240" /></div>
<div><div class="topbar-eyebrow">GRAVCAP BREWING · OWNERS &amp; MANAGERS</div><h1 class="emp-topbar-title">Music catalog</h1></div></div>
<div class="row-actions"><a class="btn btn-outline btn-sm" href="/tv-switcher">TV switcher</a><a class="btn btn-outline btn-sm" href="/scenes">Scenes</a><a class="btn btn-outline btn-sm" href="/">Back office</a></div></header>
<p class="tsw-note mus-note">Upload the MP3s you made in Suno. The genre, title and artist are read from each file's tags; pick a speed (Slow, Moderate, or Upbeat) when you upload. You can change genre and speed here. Add a backing track (no vocals) for a song so a TV can play it with Vocals off, for quieter background music. The easy way: drop the Suno stems zip in the Stems zip box and check which song it belongs to. On the TV switcher, pick Off, All, or a genre, a speed, and Vocals on or off. Songs shuffle and don't repeat until the list has played through. Songs without a backing track are skipped when Vocals is off. Crossfade (on by default) blends the end of one song into the start of the next; turn it off or change the fade length (3–8 seconds) in TV playback below.</p>
<div class="mus-main">
<section class="mus-card" id="musPlayback">
  <h2>TV playback</h2>
  <div class="mus-tools">
    <label class="mus-field-label">Crossfade
      <select id="musCrossfade" class="mus-field" aria-label="Crossfade">
        <option value="on" selected>On</option>
        <option value="off">Off</option>
      </select>
    </label>
    <label class="mus-field-label" id="musFadeWrap">Fade length
      <select id="musFadeSeconds" class="mus-field" aria-label="Fade length">
        <option value="3">3 seconds</option>
        <option value="4">4 seconds</option>
        <option value="5" selected>5 seconds</option>
        <option value="6">6 seconds</option>
        <option value="7">7 seconds</option>
        <option value="8">8 seconds</option>
      </select>
    </label>
  </div>
  <p class="mus-storage">When Crossfade is on, the next song fades in as the current one fades out, so the TVs don't go silent between tracks. A song shorter than twice the fade length uses a shorter blend. This setting applies to every Main Bar TV.</p>
</section>
<main id="musMain"><p class="muted">Loading…</p></main>
</div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script type="module" src="/js/tv-music-catalog.js"></script></body></html>`;
}

export async function musicPage(request, env) {
  const user = await switcherUser(env, request, { touch: true });
  if (!user) return new Response(null, { status: 302, headers: { location: "/login.html?next=/music" } });
  return new Response(catalogPage(), { headers: { ...HTML, ...SEC, "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'", "x-frame-options": "DENY" } });
}

export function registerTvMusicRoutes(route) {
  route("GET", "/api/tv/music", null, async ({ env, request }) => {
    if (!(await switcherUser(env, request))) throw new HttpError(401, "Please sign in.");
    const rows = (await env.DB.prepare(
      `SELECT t.id, t.title, t.artist, t.genre, t.speed, t.duration_ms, t.size_bytes, t.enabled, t.original_name, t.storage, t.created_at,
              CASE WHEN s.track_id IS NOT NULL THEN 1 ELSE 0 END AS has_instrumental,
              COALESCE(s.size_bytes, 0) AS instrumental_size_bytes,
              COALESCE(s.duration_ms, 0) AS instrumental_duration_ms,
              COALESCE(s.original_name, '') AS instrumental_original_name
       FROM music_tracks t
       LEFT JOIN music_stems s ON s.track_id = t.id AND s.kind = 'instrumental'
       ORDER BY t.created_at DESC`
    ).all()).results || [];
    const xf = await crossfadeSetting(env.DB);
    return json({ tracks: rows, genres: await genreList(env.DB), storage: hasR2(env) ? "r2" : "d1", ...crossfadePublic(xf) }, 200, NOSTORE);
  });
  route("POST", "/api/tv/music", null, async ({ env, request, url }) => {
    const user = await switcherUser(env, request, { touch: true });
    if (!user) throw new HttpError(401, "Please sign in.");
    const type = String(request.headers.get("content-type") || "");
    if (!type.includes("multipart/form-data")) throw new HttpError(415, "Upload MP3 files from the catalog page.");
    const form = await request.formData();
    const genre = String(form.get("genre") || "");
    const speed = String(form.get("speed") || "moderate");
    const files = [...form.getAll("files"), ...form.getAll("file")].filter((f) => f && typeof f.arrayBuffer === "function");
    if (!files.length) throw new HttpError(400, "Choose one or more MP3 files.");
    const added = [], errors = [];
    for (const f of files) {
      const name = f.name || "song.mp3";
      try { added.push(await saveUpload(env, f, genre, name, speed)); }
      catch (e) { errors.push({ name, error: e.message || "Couldn't save that file." }); }
    }
    if (added.length) await writeAudit(env.DB, { actor: user, action: "music_uploaded", detail: added.map((t) => t.title).join(", ").slice(0, 200), ip: clientIp(request) }).catch(() => {});
    return json({ added, errors, genres: await genreList(env.DB) }, added.length ? 201 : 400, NOSTORE);
  });
  route("PATCH", "/api/tv/music/:id", null, async ({ env, request, params }) => {
    const user = await switcherUser(env, request, { touch: true });
    if (!user) throw new HttpError(401, "Please sign in.");
    if (!/^[a-f0-9]{12}$/.test(params.id)) throw new HttpError(404, "Not found.");
    const t = await env.DB.prepare("SELECT * FROM music_tracks WHERE id = ?").bind(params.id).first();
    if (!t) throw new HttpError(404, "That song isn't in the catalog.");
    const b = await request.json().catch(() => ({}));
    const title = b.title !== undefined ? normalizeTitle(b.title, t.title) : t.title;
    const artist = b.artist !== undefined ? normalizeTitle(b.artist, "") : t.artist;
    const genre = b.genre !== undefined ? normalizeGenre(b.genre) : t.genre;
    let speed = trackSpeed(t.speed);
    if (b.speed !== undefined) {
      const raw = String(b.speed).trim().toLowerCase();
      if (!SPEED_VALUES.includes(raw)) throw new HttpError(400, "Speed must be Slow, Moderate, or Upbeat.");
      speed = raw;
    }
    const enabled = b.enabled !== undefined ? (b.enabled ? 1 : 0) : t.enabled;
    await env.DB.prepare("UPDATE music_tracks SET title = ?, artist = ?, genre = ?, speed = ?, enabled = ?, updated_at = ? WHERE id = ?")
      .bind(title, artist, genre, speed, enabled, nowIso(), t.id).run();
    return json({ ok: true, id: t.id, title, artist, genre, speed, enabled: !!enabled }, 200, NOSTORE);
  });
  route("DELETE", "/api/tv/music/:id", null, async ({ env, request, params }) => {
    const user = await switcherUser(env, request, { touch: true });
    if (!user) throw new HttpError(401, "Please sign in.");
    if (!/^[a-f0-9]{12}$/.test(params.id)) throw new HttpError(404, "Not found.");
    const t = await env.DB.prepare("SELECT * FROM music_tracks WHERE id = ?").bind(params.id).first();
    if (!t) throw new HttpError(404, "That song isn't in the catalog.");
    await deleteObject(env, t.id, t.storage, t.r2_key);
    const stem = await env.DB.prepare("SELECT * FROM music_stems WHERE track_id = ? AND kind = 'instrumental'").bind(t.id).first();
    if (stem) {
      await deleteObject(env, stemChunkId(t.id), stem.storage, stem.r2_key);
      await env.DB.prepare("DELETE FROM music_stems WHERE track_id = ?").bind(t.id).run();
    }
    await env.DB.prepare("DELETE FROM music_tracks WHERE id = ?").bind(t.id).run();
    await writeAudit(env.DB, { actor: user, action: "music_deleted", detail: t.title, ip: clientIp(request) }).catch(() => {});
    return json({ ok: true }, 200, NOSTORE);
  });
  route("GET", "/api/tv/audio", null, async ({ env, request, url }) => {
    if (!(await switcherUser(env, request))) throw new HttpError(401, "Please sign in.");
    const a = await musicMap(env.DB);
    const origin = String(env.APP_BASE_URL || url.origin || "").replace(/\/$/, "");
    const tvs = [];
    for (const [n, setting] of Object.entries(a)) {
      const pl = await playlistFor(env.DB, setting, origin);
      tvs.push({ n: +n, music: pl.music, speed: pl.speed, vocals: pl.vocals, tracks: pl.tracks });
    }
    const xf = await crossfadeSetting(env.DB);
    return json({ tvs, genres: await genreList(env.DB), ...crossfadePublic(xf) }, 200, NOSTORE);
  });
  route("PUT", "/api/tv/audio", null, async ({ env, request }) => {
    const user = await switcherUser(env, request, { touch: true });
    if (!user) throw new HttpError(401, "Please sign in.");
    const b = await request.json().catch(() => ({}));
    const n = Number(b.tv);
    if (!Number.isInteger(n) || n < 1 || n > TV_COUNT) throw new HttpError(400, "Pick TV 1 to 6.");
    const cur = (await musicMap(env.DB))[n];
    const music = b.music !== undefined ? canonMusic(b.music) : cur.music;
    const speed = music === "off" ? "any" : (b.speed !== undefined ? canonSpeed(b.speed) : cur.speed);
    const vocals = music === "off" ? "on" : (b.vocals !== undefined ? canonVocals(b.vocals) : cur.vocals);
    const setting = { music, speed, vocals };
    await setTvMusic(env.DB, n, setting);
    await writeAudit(env.DB, { actor: user, action: "tv_music_set", detail: `TV ${n} → ${musicFilterLabel(setting)}`, ip: clientIp(request) }).catch(() => {});
    const origin = String(env.APP_BASE_URL || "").replace(/\/$/, "");
    const pl = await playlistFor(env.DB, setting, origin || new URL(request.url).origin);
    return json({ ok: true, tv: n, music: pl.music, speed: pl.speed, vocals: pl.vocals, tracks: pl.tracks }, 200, NOSTORE);
  });
  // Public: what one TV should play, plus the current pool. No login (the TV can't sign in).

  route("GET", "/api/public/tv-music/:n", null, async ({ env, params, url }) => {
    const n = Number(params.n);
    if (!Number.isInteger(n) || n < 1 || n > TV_COUNT) throw new HttpError(404, "Not found.");
    const setting = (await musicMap(env.DB))[n];
    const origin = String(env.APP_BASE_URL || url.origin || "").replace(/\/$/, "");
    const xf = await crossfadeSetting(env.DB);
    return json({ tv: n, ...(await playlistFor(env.DB, setting, origin)), ...crossfadePublic(xf) }, 200, NOSTORE);
  });
  route("GET", "/api/tv/crossfade", null, async ({ env, request }) => {
    if (!(await switcherUser(env, request))) throw new HttpError(401, "Please sign in.");
    return json(crossfadePublic(await crossfadeSetting(env.DB)), 200, NOSTORE);
  });
  route("PUT", "/api/tv/crossfade", null, async ({ env, request }) => {
    const user = await switcherUser(env, request, { touch: true });
    if (!user) throw new HttpError(401, "Please sign in.");
    const b = await request.json().catch(() => ({}));
    const cur = await crossfadeSetting(env.DB);
    const next = {
      enabled: b.enabled !== undefined || b.crossfade !== undefined || b.on !== undefined
        ? canonCrossfadeEnabled(b.enabled ?? b.crossfade ?? b.on, cur.enabled)
        : cur.enabled,
      seconds: b.seconds !== undefined || b.fade_seconds !== undefined
        ? canonCrossfadeSeconds(b.seconds ?? b.fade_seconds)
        : cur.seconds
    };
    const saved = await setCrossfadeSetting(env.DB, next);
    const detail = saved.enabled ? `On · ${saved.seconds}s` : "Off";
    await writeAudit(env.DB, { actor: user, action: "tv_music_crossfade_set", detail, ip: clientIp(request) }).catch(() => {});
    return json({ ok: true, ...crossfadePublic(saved) }, 200, NOSTORE);
  });
  route("GET", "/api/public/music/:id/instrumental", null, async ({ env, params, request }) => {
    if (!/^[a-f0-9]{12}$/.test(params.id)) throw new HttpError(404, "Not found.");
    return streamStem(env, params.id, "instrumental", request);
  });
  route("HEAD", "/api/public/music/:id/instrumental", null, async ({ env, params, request }) => {
    if (!/^[a-f0-9]{12}$/.test(params.id)) throw new HttpError(404, "Not found.");
    return streamStem(env, params.id, "instrumental", request);
  });
  route("GET", "/api/public/music/:id", null, async ({ env, params, request }) => {
    if (!/^[a-f0-9]{12}$/.test(params.id)) throw new HttpError(404, "Not found.");
    return streamTrack(env, params.id, request);
  });
  route("HEAD", "/api/public/music/:id", null, async ({ env, params, request }) => {
    if (!/^[a-f0-9]{12}$/.test(params.id)) throw new HttpError(404, "Not found.");
    return streamTrack(env, params.id, request);
  });
  route("POST", "/api/tv/music/:id/instrumental", null, async ({ env, request, params }) => {
    const user = await switcherUser(env, request, { touch: true });
    if (!user) throw new HttpError(401, "Please sign in.");
    if (!/^[a-f0-9]{12}$/.test(params.id)) throw new HttpError(404, "Not found.");
    const type = String(request.headers.get("content-type") || "");
    if (!type.includes("multipart/form-data")) throw new HttpError(415, "Upload an MP3 backing track from the catalog page.");
    const form = await request.formData();
    const file = [...form.getAll("file"), ...form.getAll("files")].find((f) => f && typeof f.arrayBuffer === "function");
    if (!file) throw new HttpError(400, "Choose an MP3 backing-track file.");
    const saved = await saveInstrumental(env, params.id, file, file.name || "instrumental.mp3");
    await writeAudit(env.DB, { actor: user, action: "music_instrumental_uploaded", detail: saved.title, ip: clientIp(request) }).catch(() => {});
    return json({ ok: true, ...saved }, 200, NOSTORE);
  });
  route("DELETE", "/api/tv/music/:id/instrumental", null, async ({ env, request, params }) => {
    const user = await switcherUser(env, request, { touch: true });
    if (!user) throw new HttpError(401, "Please sign in.");
    if (!/^[a-f0-9]{12}$/.test(params.id)) throw new HttpError(404, "Not found.");
    const t = await env.DB.prepare("SELECT * FROM music_tracks WHERE id = ?").bind(params.id).first();
    if (!t) throw new HttpError(404, "That song isn't in the catalog.");
    const stem = await env.DB.prepare("SELECT * FROM music_stems WHERE track_id = ? AND kind = 'instrumental'").bind(t.id).first();
    if (!stem) throw new HttpError(404, "That song doesn't have a backing track.");
    await deleteObject(env, stemChunkId(t.id), stem.storage, stem.r2_key);
    await env.DB.prepare("DELETE FROM music_stems WHERE track_id = ? AND kind = 'instrumental'").bind(t.id).run();
    await writeAudit(env.DB, { actor: user, action: "music_instrumental_deleted", detail: t.title, ip: clientIp(request) }).catch(() => {});
    return json({ ok: true, id: t.id, title: t.title, has_instrumental: 0 }, 200, NOSTORE);
  });
}
