// Suno stems zips for the music catalog: open the zip, pick the backing track, and pair each zip with a song.
// Pure functions (no DOM, no Node APIs besides DecompressionStream) so the browser, a Web Worker, the bulk script
// and the tests all share them.
import { mp3FrameStats } from "./mp3-frames.js";

// ---------- titles and pairing ----------
export function normTitle(name) {
  let s = String(name || "").replace(/^.*[\\/]/, "").replace(/\.(mp3|zip)$/i, "");
  s = s.replace(/\s*\(\d+\)\s*$/, "");                                    // "Song Stems (1).zip" from a repeat download
  s = s.replace(/\s*[-–—_]?\s*[(\[]?\s*(stems?|instrumental|backing(?:\s*track)?)\s*[)\]]?\s*$/i, "");
  return s.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
}
const dropParens = (name) => normTitle(String(name || "").replace(/\([^)]*\)/g, " "));
function bigrams(s) {
  const m = new Map(); const x = s.replace(/ /g, "");
  for (let i = 0; i < x.length - 1; i++) { const g = x.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); }
  return m;
}
// Sørensen–Dice on letter pairs: forgiving of one typo or "St" for "Street", unlike whole-word matching.
function dice(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = bigrams(a), B = bigrams(b);
  let inter = 0, na = 0, nb = 0;
  for (const [g, c] of A) { na += c; inter += Math.min(c, B.get(g) || 0); }
  for (const c of B.values()) nb += c;
  return na + nb ? (2 * inter) / (na + nb) : 0;
}

/**
 * zips:    [{ name, duration_ms }]             what was dropped
 * songs:   [{ key, name, duration_ms, source }] songs in this upload (source "new") and the catalog (source "catalog")
 * returns one entry per zip: { key, how: "name"|"similar"|"length"|"none", sure, candidates: [keys best-first] }
 * A song can be used by one zip only; ties go to a song in this upload over a catalog song.
 */
export function pairStems(zips, songs) {
  const order = (a, b) => (a.source === b.source ? 0 : a.source === "new" ? -1 : 1);
  const used = new Set();
  const out = zips.map((z) => ({ zip: z.name, key: "", how: "none", sure: false, candidates: [] }));
  const passes = [
    ["name", (z, s) => normTitle(z.name) === normTitle(s.name) ? 1 : 0, true],
    ["name", (z, s) => dropParens(z.name) && dropParens(z.name) === dropParens(s.name) ? 1 : 0, true],
    ["similar", (z, s) => { const j = dice(dropParens(z.name), dropParens(s.name)); return j >= 0.8 ? j : 0; }, false]
  ];
  for (const [how, score, sure] of passes) {
    zips.forEach((z, zi) => {
      if (out[zi].key) return;
      const best = songs.filter((s) => !used.has(s.key)).map((s) => ({ s, v: score(z, s) })).filter((x) => x.v > 0)
        .sort((a, b) => b.v - a.v || order(a.s, b.s))[0];
      if (best) { out[zi].key = best.s.key; out[zi].how = how; out[zi].sure = sure; used.add(best.s.key); }
    });
  }
  // Last resort: a single song whose length matches this zip's length to within a second.
  zips.forEach((z, zi) => {
    if (out[zi].key || !z.duration_ms) return;
    const near = songs.filter((s) => !used.has(s.key) && s.duration_ms && Math.abs(s.duration_ms - z.duration_ms) <= 1000);
    if (near.length === 1) { out[zi].key = near[0].key; out[zi].how = "length"; used.add(near[0].key); }
  });
  zips.forEach((z, zi) => {
    out[zi].candidates = songs.map((s) => ({ s, v: Math.max(dice(dropParens(z.name), dropParens(s.name)), z.duration_ms && s.duration_ms && Math.abs(s.duration_ms - z.duration_ms) <= 1000 ? 0.3 : 0) }))
      .sort((a, b) => b.v - a.v || order(a.s, b.s)).map((x) => x.s.key);
  });
  return out;
}

// ---------- zip reading ----------
const u16 = (u, o) => u[o] | (u[o + 1] << 8);
const u32 = (u, o) => (u[o] | (u[o + 1] << 8) | (u[o + 2] << 16) | (u[o + 3] << 24)) >>> 0;

const u64 = (u, o) => u32(u, o) + u32(u, o + 4) * 4294967296;

export function parseZip(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let e = -1;
  for (let i = u.length - 22; i >= Math.max(0, u.length - 22 - 65535); i--) {
    if (u[i] === 0x50 && u[i + 1] === 0x4b && u[i + 2] === 5 && u[i + 3] === 6) { e = i; break; }
  }
  if (e < 0) throw new Error("That doesn't look like a zip file.");
  let count = u16(u, e + 10);
  let p = u32(u, e + 16);
  // Zip64 (Suno's zips use it): the real count and directory offset live in a second record before this one.
  if (count === 0xffff || p === 0xffffffff) {
    const loc = e - 20;
    if (loc < 0 || u32(u, loc) !== 0x07064b50) throw new Error("This zip looks damaged. Download the stems again.");
    const z = u64(u, loc + 8);
    if (u32(u, z) !== 0x06064b50) throw new Error("This zip looks damaged. Download the stems again.");
    count = u64(u, z + 32);
    p = u64(u, z + 48);
  }
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (u32(u, p) !== 0x02014b50) throw new Error("This zip looks damaged. Download the stems again.");
    const method = u16(u, p + 10);
    let csize = u32(u, p + 20), usize = u32(u, p + 24);
    const nlen = u16(u, p + 28), xlen = u16(u, p + 30), clen = u16(u, p + 32);
    let offset = u32(u, p + 42);
    const name = new TextDecoder("utf-8").decode(u.subarray(p + 46, p + 46 + nlen));
    if (usize === 0xffffffff || csize === 0xffffffff || offset === 0xffffffff) {
      // The 64-bit values sit in the "extra" field (id 0x0001), only for the fields that overflowed, in this order.
      let x = p + 46 + nlen; const xe = x + xlen;
      while (x + 4 <= xe) {
        const id = u16(u, x), sz = u16(u, x + 2);
        if (id === 1) {
          let q = x + 4;
          if (usize === 0xffffffff) { usize = u64(u, q); q += 8; }
          if (csize === 0xffffffff) { csize = u64(u, q); q += 8; }
          if (offset === 0xffffffff) { offset = u64(u, q); q += 8; }
          break;
        }
        x += 4 + sz;
      }
    }
    entries.push({ name, method, csize, usize, offset });
    p += 46 + nlen + xlen + clen;
  }
  return entries;
}

export async function extractEntry(bytes, entry) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const o = entry.offset;
  if (u32(u, o) !== 0x04034b50) throw new Error("This zip looks damaged. Download the stems again.");
  const start = o + 30 + u16(u, o + 26) + u16(u, o + 28);
  const data = u.subarray(start, start + entry.csize);
  if (entry.method === 0) return data.slice();
  if (entry.method !== 8) throw new Error("This zip uses a compression type that isn't supported.");
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// ---------- picking the backing track ----------
/**
 * Suno names both stems "Lead Vocal", so the name can't tell them apart. The vocal stem has digital silence between
 * phrases, which the MP3 encoder writes as its smallest frames; the backing track plays straight through.
 * files: [{ name, stats }] (stats from mp3FrameStats). Returns { index, sure }.
 */
export function pickBacking(files) {
  if (!files.length) return { index: -1, sure: false };
  if (files.length === 1) return { index: 0, sure: false };
  const rank = files.map((f, i) => ({ i, low: f.stats.low_frac, run: f.stats.max_low_run_s, kbps: f.stats.avg_kbps }))
    .sort((a, b) => a.low - b.low || a.run - b.run || b.kbps - a.kbps);
  const [a, b] = rank;
  const clear = (b.low - a.low) >= 0.01 || (b.run - a.run) >= 2;
  // Both near-continuous: the backing track is the denser one (higher average bitrate), but ask the user to confirm.
  if (!clear && b.low < 0.005 && a.low < 0.005) {
    const dense = rank.slice().sort((x, y) => y.kbps - x.kbps)[0];
    return { index: dense.i, sure: false };
  }
  return { index: a.i, sure: clear && rank.length === 2 };
}

/** Open a stems zip and return the title guess, its audio files' stats, and the chosen backing track's bytes. */
export async function analyzeStemsZip(bytes, zipName, onStep = () => {}) {
  onStep("Reading the zip…");
  const entries = parseZip(bytes).filter((e) => /\.mp3$/i.test(e.name) && !/(^|\/)(__MACOSX|\._)/.test(e.name) && e.usize > 0);
  if (!entries.length) throw new Error("No MP3 files were found in this zip.");
  const files = [];
  for (let i = 0; i < entries.length; i++) {
    onStep(`Checking file ${i + 1} of ${entries.length}…`);
    const data = await extractEntry(bytes, entries[i]);
    files.push({ name: entries[i].name.replace(/^.*\//, ""), data, stats: mp3FrameStats(data) });
  }
  const pick = pickBacking(files);
  const chosen = files[pick.index];
  return {
    zip: zipName,
    title: normTitle(zipName),
    files: files.map((f) => ({ name: f.name, bytes: f.data.length, duration_ms: f.stats.duration_ms, avg_kbps: f.stats.avg_kbps, low_frac: f.stats.low_frac, max_low_run_s: f.stats.max_low_run_s })),
    backing: pick.index,
    sure: pick.sure,
    duration_ms: chosen.stats.duration_ms,
    // bytes for every file so the page can switch the choice without opening the zip again
    data: files.map((f) => f.data)
  };
}
