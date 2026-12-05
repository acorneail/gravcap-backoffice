// ID3v1 / ID3v2 title, artist, genre and duration from an MP3 (Suno and most encoders). No dependency.
const V1_GENRES = ["Blues","Classic Rock","Country","Dance","Disco","Funk","Grunge","Hip-Hop","Jazz","Metal","New Age","Oldies","Other","Pop","R&B","Rap","Reggae","Rock","Techno","Industrial","Alternative","Ska","Death Metal","Pranks","Soundtrack","Euro-Techno","Ambient","Trip-Hop","Vocal","Jazz+Funk","Fusion","Trance","Classical","Instrumental","Acid","House","Game","Sound Clip","Gospel","Noise","AlternRock","Bass","Soul","Punk","Space","Meditative","Instrumental Pop","Instrumental Rock","Ethnic","Gothic","Darkwave","Techno-Industrial","Electronic","Pop-Folk","Eurodance","Dream","Southern Rock","Comedy","Cult","Gangsta","Top 40","Christian Rap","Pop/Funk","Jungle","Native American","Cabaret","New Wave","Psychadelic","Rave","Showtunes","Trailer","Lo-Fi","Tribal","Acid Punk","Acid Jazz","Polka","Retro","Musical","Rock & Roll","Hard Rock"];

export function normalizeGenre(s) {
  let g = String(s || "").replace(/\0/g, "").replace(/^\(\d+\)\s*/, "").trim();
  const n = /^\((\d+)\)$/.exec(String(s || "").trim()) || /^(\d+)$/.exec(g);
  if (n && V1_GENRES[+n[1]]) g = V1_GENRES[+n[1]];
  return g.replace(/\s+/g, " ").slice(0, 40);
}
export function normalizeTitle(s, fallback = "Untitled") {
  const t = String(s || "").replace(/\0/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
  return t || fallback;
}

function decSync(b, i) { return ((b[i] & 0x7f) << 21) | ((b[i + 1] & 0x7f) << 14) | ((b[i + 2] & 0x7f) << 7) | (b[i + 3] & 0x7f); }
function decText(u) {
  if (!u.length) return "";
  const enc = u[0], body = u.subarray(1);
  const td = (label) => { try { return new TextDecoder(label).decode(body).replace(/\0/g, "").trim(); } catch { return ""; } };
  if (enc === 0) return td("latin1") || td("iso-8859-1");
  if (enc === 3) return td("utf-8");
  if (enc === 2) return td("utf-16be");
  // UTF-16 with BOM (1) or as little-endian if no BOM
  return td("utf-16") || td("utf-16le");
}
function latin1(u) { try { return new TextDecoder("latin1").decode(u).replace(/\0/g, "").trim(); } catch { return ""; } }

function readV2(buf) {
  if (buf.length < 10 || buf[0] !== 0x49 || buf[1] !== 0x44 || buf[2] !== 0x33) return { tags: {}, size: 0 };
  const ver = buf[3];
  const size = decSync(buf, 6);
  const end = Math.min(buf.length, 10 + size);
  const tags = {};
  let i = 10;
  const unsync = !!(buf[5] & 0x80);
  if (buf[5] & 0x40) { // extended header
    if (ver >= 4) i += 4 + decSync(buf, 10);
    else if (i + 4 <= end) i += 4 + ((buf[10] << 24) | (buf[11] << 16) | (buf[12] << 8) | buf[13]);
  }
  while (i + 8 < end) {
    if (ver >= 3) {
      const id = latin1(buf.subarray(i, i + 4));
      if (!/^[A-Z0-9]{4}$/.test(id)) break;
      const len = ver >= 4 ? decSync(buf, i + 4) : ((buf[i + 4] << 24) | (buf[i + 5] << 16) | (buf[i + 6] << 8) | buf[i + 7]) >>> 0;
      i += 10;
      if (len <= 0 || i + len > end + 16) break;
      const data = buf.subarray(i, i + len); i += len;
      if (id === "TIT2") tags.title = decText(data);
      else if (id === "TPE1") tags.artist = decText(data);
      else if (id === "TCON") tags.genre = normalizeGenre(decText(data));
      else if (id === "TLEN") { const n = parseInt(decText(data), 10); if (n > 0) tags.duration_ms = n; }
    } else {
      const id = latin1(buf.subarray(i, i + 3));
      if (!/^[A-Z0-9]{3}$/.test(id)) break;
      const len = (buf[i + 3] << 16) | (buf[i + 4] << 8) | buf[i + 5];
      i += 6;
      if (len <= 0 || i + len > end + 16) break;
      const data = buf.subarray(i, i + len); i += len;
      if (id === "TT2") tags.title = decText(data);
      else if (id === "TP1") tags.artist = decText(data);
      else if (id === "TCO") tags.genre = normalizeGenre(decText(data));
      else if (id === "TLE") { const n = parseInt(decText(data), 10); if (n > 0) tags.duration_ms = n; }
    }
  }
  return { tags, size: 10 + size, unsync };
}

function readV1(buf) {
  if (buf.length < 128) return {};
  const t = buf.subarray(buf.length - 128);
  if (t[0] !== 0x54 || t[1] !== 0x41 || t[2] !== 0x47) return {};
  const slice = (a, b) => latin1(t.subarray(a, b));
  const tags = { title: slice(3, 33), artist: slice(33, 63) };
  const g = t[127];
  if (V1_GENRES[g]) tags.genre = V1_GENRES[g];
  return tags;
}

// MPEG frame header bitrate (kbps) and sample-rate tables for layer III (MP3).
const BR_V1L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const BR_V2L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const SR_V1 = [44100, 48000, 32000];
const SR_V2 = [22050, 24000, 16000];

export function isMp3(buf) {
  if (!buf || buf.length < 4) return false;
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return true;
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return true;
  return false;
}

function frameInfo(b, i) {
  if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  const verBits = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3, brIdx = (b[i + 2] >> 4) & 15, srIdx = (b[i + 2] >> 2) & 3, pad = (b[i + 2] >> 1) & 1;
  if (verBits === 1 || layer !== 1 || brIdx === 0 || brIdx === 15 || srIdx === 3) return null; // only MPEG layer III
  const v1 = verBits === 3;
  const sr = (v1 ? SR_V1 : SR_V2)[srIdx] / (verBits === 2 ? 2 : 1); // version 2.5
  const br = (v1 ? BR_V1L3 : BR_V2L3)[brIdx] * 1000;
  if (!sr || !br) return null;
  const spf = v1 ? 1152 : 576;
  const size = Math.floor((spf / 8) * br / sr) + pad;
  return { br, sr, spf, size: Math.max(size, 4) };
}

export function estimateDurationMs(buf, audioStart) {
  let i = audioStart;
  // skip to first frame
  while (i + 4 < buf.length && !(buf[i] === 0xff && (buf[i + 1] & 0xe0) === 0xe0)) i++;
  const first = frameInfo(buf, i);
  if (!first) return 0;
  const xingOff = i + 4 + (/* side info */ (first.sr >= 32000 ? 32 : 17)); // mono would be smaller; close enough to find a tag
  for (const off of [i + 4 + 17, i + 4 + 32, xingOff, i + 36, i + 21]) {
    if (off + 12 > buf.length) continue;
    const tag = latin1(buf.subarray(off, off + 4));
    if (tag === "Xing" || tag === "Info") {
      const flags = (buf[off + 4] << 24) | (buf[off + 5] << 16) | (buf[off + 6] << 8) | buf[off + 7];
      if (flags & 1) {
        const frames = ((buf[off + 8] << 24) | (buf[off + 9] << 16) | (buf[off + 10] << 8) | buf[off + 11]) >>> 0;
        if (frames > 0) return Math.round((frames * first.spf / first.sr) * 1000);
      }
    }
    if (tag === "VBRI" && off + 14 <= buf.length) {
      const frames = ((buf[off + 14] << 24) | (buf[off + 15] << 16) | (buf[off + 16] << 8) | buf[off + 17]) >>> 0;
      if (frames > 0) return Math.round((frames * first.spf / first.sr) * 1000);
    }
  }
  // Scan a prefix (and use CBR math for the rest) so a 20 MB file doesn't hang the Worker.
  const limit = Math.min(buf.length, i + 512_000);
  let frames = 0, bytes = 0, j = i;
  while (j + 4 < limit) {
    const f = frameInfo(buf, j);
    if (!f) { j++; continue; }
    frames++; bytes += f.size; j += f.size;
  }
  if (!frames) return 0;
  const avg = bytes / frames;
  const totalFrames = Math.round((buf.length - i) / avg);
  return Math.round((totalFrames * first.spf / first.sr) * 1000);
}

export function readMp3Tags(buf, fileName = "") {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const v2 = readV2(u);
  const v1 = readV1(u);
  const base = fileName.replace(/^.*[\\/]/, "").replace(/\.mp3$/i, "").replace(/[_-]+/g, " ").trim();
  const title = normalizeTitle(v2.tags.title || v1.title, base || "Untitled");
  const artist = normalizeTitle(v2.tags.artist || v1.artist, "");
  const genre = normalizeGenre(v2.tags.genre || v1.genre || "");
  let duration_ms = v2.tags.duration_ms || 0;
  if (duration_ms < 500) duration_ms = estimateDurationMs(u, v2.size || 0);
  return { title, artist, genre, duration_ms: Math.max(0, duration_ms | 0), id3_size: v2.size };
}
