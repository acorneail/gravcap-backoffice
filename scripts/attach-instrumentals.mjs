// Attach backing-track MP3s to catalog songs by matching the filename to the title.
// Usage:
//   node scripts/attach-instrumentals.mjs --dir /path/to/backing-mp3s
//   node scripts/attach-instrumentals.mjs --dir /path/to/zips-or-mp3s --dry-run
//   node scripts/attach-instrumentals.mjs --dir /path/to/backing-mp3s --replace
//   node scripts/attach-instrumentals.mjs --dir /path/to/backing-mp3s --remote
//
// Default is the local D1 database (after `npm run db:migrate:local`).
// --remote writes to the live catalog; apply migration 0049 first. Do not use until ready to deploy.
// Filenames are matched after stripping .mp3 and suffixes like (Instrumental), - backing, _instrumental.
// Existing backing tracks are skipped unless --replace is set.

import { readFile, writeFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { getPlatformProxy } from "wrangler";
import { isMp3, readMp3Tags } from "../src/id3.js";
import { stemChunkId, stemMatchTitle, pickStemZipInstrumental } from "../src/tv-music.js";
import { analyzeStemsZip } from "../public/js/stems.js";
import { mp3FrameStats } from "../public/js/mp3-frames.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHUNK = 240_000;
const MAX = 20 * 1024 * 1024;

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : "";
};

const DIR = opt("--dir");
const REMOTE = flag("--remote");
const REPLACE = flag("--replace");
const DRY = flag("--dry-run");
const CONFIG = opt("--config") || (REMOTE
  ? "/tmp/gravcap-music-ingest/wrangler.jsonc"
  : path.join(ROOT, "wrangler.jsonc"));

if (!DIR) {
  console.error("Pass --dir <folder> of backing-track MP3s or Suno stem zips.");
  process.exit(1);
}

function unzipList(zipPath) {
  return new Promise((resolve, reject) => {
    const p = spawn("unzip", ["-Z", "-1", zipPath], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { err += d; });
    p.on("close", (code) => (code === 0 ? resolve(out.split("\n").map((s) => s.trim()).filter(Boolean)) : reject(new Error(err || `unzip -Z failed (${code})`))));
  });
}

function unzipFile(zipPath, dest, member) {
  return new Promise((resolve, reject) => {
    const p = spawn("unzip", ["-o", "-j", zipPath, member, "-d", dest], { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err += d; });
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err || `unzip failed (${code})`))));
  });
}

async function collectMp3s(dir) {
  const names = await readdir(dir);
  const out = [];
  const scratch = await mkdtemp(path.join(tmpdir(), "gravcap-stems-"));
  try {
    for (const name of names) {
      const full = path.join(dir, name);
      if (/\.mp3$/i.test(name)) {
        out.push({ file: full, original: name });
        continue;
      }
      if (!/\.zip$/i.test(name)) continue;
      // Suno stems zips: both files are named "Lead Vocal"; the shared analyzer picks the continuous (backing) one.
      const r = await analyzeStemsZip(new Uint8Array(await readFile(full)), name);
      const songName = name.replace(/\s*Stems(\s*\(\d+\))?\.zip$/i, "").replace(/\.zip$/i, "");
      const file = path.join(scratch, `${songName.replace(/[\\/]/g, "-")}.mp3`);
      await writeFile(file, r.data[r.backing]);
      out.push({ file, original: name, fromZip: `${r.zip} → ${r.files[r.backing].name}${r.sure ? "" : " (check by ear)"}`, titleFrom: `${songName}.mp3` });
    }
    return { items: out, scratch };
  } catch (e) {
    await rm(scratch, { recursive: true, force: true });
    throw e;
  }
}

function chunkKeysFor(trackId, r2Key) {
  const keys = [];
  if (trackId) keys.push(String(trackId));
  if (r2Key) keys.push(String(r2Key).replace(/^music\//, ""));
  if (trackId && !String(trackId).endsWith(".mp3")) keys.push(`${trackId}.mp3`);
  return [...new Set(keys.filter(Boolean))];
}

async function putChunks(db, key, bytes, trackId) {
  const id = trackId || String(key).replace(/^music\//, "").replace(/\.mp3$/i, "");
  const stale = chunkKeysFor(id, key);
  const stmts = stale.map((k) => db.prepare("DELETE FROM music_chunks WHERE track_id = ?").bind(k));
  for (let i = 0, idx = 0; i < bytes.length; i += CHUNK, idx++) {
    stmts.push(db.prepare("INSERT INTO music_chunks (track_id, idx, data) VALUES (?, ?, ?)").bind(id, idx, bytes.subarray(i, i + CHUNK)));
  }
  for (let i = 0; i < stmts.length; i += 40) {
    await db.batch(stmts.slice(i, i + 40));
  }
  return { storage: "d1", r2_key: key };
}

const proxy = await getPlatformProxy({
  configPath: CONFIG,
  persist: REMOTE ? false : true,
  remoteBindings: REMOTE,
});
const db = proxy.env.DB;
if (!db) {
  console.error("No D1 binding named DB.");
  await proxy.dispose();
  process.exit(1);
}

try {
  const table = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'music_stems'").first();
  if (!table) {
    console.error("music_stems is missing. Apply migration 0049_music_vocals.sql first (local: npm run db:migrate:local).");
    process.exit(1);
  }

  const tracks = (await db.prepare("SELECT id, title FROM music_tracks").all()).results || [];
  const byTitle = new Map();
  for (const t of tracks) {
    const k = String(t.title || "").trim().toLowerCase();
    if (!k) continue;
    if (!byTitle.has(k)) byTitle.set(k, []);
    byTitle.get(k).push(t);
  }

  const stems = (await db.prepare("SELECT track_id FROM music_stems WHERE kind = 'instrumental'").all()).results || [];
  const hasStem = new Set(stems.map((s) => s.track_id));

  const { items, scratch } = await collectMp3s(path.resolve(DIR));
  const report = { attached: [], skipped: [], errors: [] };
  try {
    for (const item of items) {
      if (item.skip) {
        report.skipped.push({ file: item.original, reason: item.skip });
        continue;
      }
      const title = stemMatchTitle(item.titleFrom || item.original);
      if (!title) {
        report.skipped.push({ file: item.original, reason: "couldn't read a title from the filename" });
        continue;
      }
      const matches = byTitle.get(title.toLowerCase()) || [];
      if (!matches.length) {
        report.skipped.push({ file: item.original, title, reason: "no catalog song with that title" });
        continue;
      }
      if (matches.length > 1) {
        report.skipped.push({ file: item.original, title, reason: `title matches ${matches.length} catalog songs` });
        continue;
      }
      const track = matches[0];
      if (hasStem.has(track.id) && !REPLACE) {
        report.skipped.push({ file: item.original, title: track.title, id: track.id, reason: "already has a backing track (pass --replace to overwrite)" });
        continue;
      }
      if (DRY) {
        report.attached.push({ file: item.original, title: track.title, id: track.id, dryRun: true });
        continue;
      }
      try {
        const buf = new Uint8Array(await readFile(item.file));
        if (!buf.byteLength) throw new Error("empty file");
        if (buf.byteLength > MAX) throw new Error("file is over 20 MB");
        if (!isMp3(buf)) throw new Error("not an MP3");
        const tags = readMp3Tags(buf, path.basename(item.file));
        const fs = mp3FrameStats(buf);
        if (fs.frames > 100) tags.duration_ms = fs.duration_ms;
        const chunkId = stemChunkId(track.id);
        const key = `music/${chunkId}.mp3`;
        const stored = await putChunks(db, key, buf, chunkId);
        const at = new Date().toISOString();
        await db.prepare(
          `INSERT INTO music_stems (track_id, kind, storage, r2_key, size_bytes, duration_ms, original_name, created_at, updated_at)
           VALUES (?, 'instrumental', ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(track_id, kind) DO UPDATE SET
             storage = excluded.storage, r2_key = excluded.r2_key, size_bytes = excluded.size_bytes,
             duration_ms = excluded.duration_ms, original_name = excluded.original_name, updated_at = excluded.updated_at`
        ).bind(track.id, stored.storage, stored.r2_key, buf.byteLength, tags.duration_ms, String(item.original).slice(0, 160), at, at).run();
        hasStem.add(track.id);
        report.attached.push({
          file: item.original, title: track.title, id: track.id,
          size_bytes: buf.byteLength, duration_ms: tags.duration_ms
        });
      } catch (e) {
        report.errors.push({ file: item.original, title: track.title, id: track.id, error: e.message });
      }
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }

  const where = REMOTE ? "remote D1" : "local D1";
  console.log(`attach-instrumentals (${where}${DRY ? ", dry run" : ""}${REPLACE ? ", replace" : ""})`);
  for (const row of report.attached) console.log("attached", row);
  for (const row of report.skipped) console.log("skipped", row);
  for (const row of report.errors) console.log("error", row);
  console.log(`done: ${report.attached.length} attached, ${report.skipped.length} skipped, ${report.errors.length} errors`);
  if (report.errors.length) process.exitCode = 1;
} finally {
  await proxy.dispose();
}
