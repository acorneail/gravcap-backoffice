// Walks the MPEG frames of an MP3 (no decoding) to get its true length and a rough "how much of it is silence".
// Suno stem files often carry a wrong length in their header, so the frame walk is the length we trust.
// Used in the browser (stems upload) and in the Worker. No DOM or Node APIs.

const BR_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const BR_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const SR_V1 = [44100, 48000, 32000, 0];
const SR_V2 = [22050, 24000, 16000, 0];
const SR_V25 = [11025, 12000, 8000, 0];

function audioStart(u) {
  if (u.length > 10 && u[0] === 0x49 && u[1] === 0x44 && u[2] === 0x33) {
    return 10 + ((u[6] & 0x7f) << 21 | (u[7] & 0x7f) << 14 | (u[8] & 0x7f) << 7 | (u[9] & 0x7f));
  }
  return 0;
}

// Returns { frames, duration_ms, sample_rate, avg_kbps, low_frames, low_frac, max_low_run_s, bytes }.
// "low" frames are the encoder's smallest bitrate steps (<= 48 kbps at MPEG1, <= 24 at MPEG2), which is what
// digital silence encodes to.
export function mp3FrameStats(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const n = u.length;
  let i = audioStart(u);
  let frames = 0, seconds = 0, kbpsSum = 0, low = 0, run = 0, maxRun = 0, runSec = 0, maxRunSec = 0, sr0 = 0;
  while (i + 4 <= n) {
    if (u[i] !== 0xff || (u[i + 1] & 0xe0) !== 0xe0) { i++; continue; }
    const b1 = u[i + 1], b2 = u[i + 2];
    const ver = (b1 >> 3) & 3, layer = (b1 >> 1) & 3;
    const bi = (b2 >> 4) & 15, si = (b2 >> 2) & 3, pad = (b2 >> 1) & 1;
    if (layer !== 1 || ver === 1 || bi === 0 || bi === 15 || si === 3) { i++; continue; }
    const v1 = ver === 3;
    const sr = v1 ? SR_V1[si] : ver === 2 ? SR_V2[si] : SR_V25[si];
    const kbps = v1 ? BR_V1_L3[bi] : BR_V2_L3[bi];
    const samples = v1 ? 1152 : 576;
    const len = Math.floor((v1 ? 144 : 72) * kbps * 1000 / sr) + pad;
    if (len < 21) { i++; continue; }
    const dur = samples / sr;
    // A Xing/Info header frame is not audio.
    const isInfo = frames === 0 && len > 40 && (
      (u[i + 36] === 0x58 && u[i + 37] === 0x69) || (u[i + 36] === 0x49 && u[i + 37] === 0x6e) ||
      (u[i + 21] === 0x58 && u[i + 22] === 0x69) || (u[i + 21] === 0x49 && u[i + 22] === 0x6e) ||
      (u[i + 13] === 0x58 && u[i + 14] === 0x69) || (u[i + 13] === 0x49 && u[i + 14] === 0x6e));
    if (!isInfo) {
      if (!sr0) sr0 = sr;
      frames++; seconds += dur; kbpsSum += kbps;
      const isLow = kbps <= (v1 ? 48 : 24);
      if (isLow) { low++; run++; runSec += dur; if (runSec > maxRunSec) maxRunSec = runSec; if (run > maxRun) maxRun = run; }
      else { run = 0; runSec = 0; }
    }
    i += len;
  }
  return {
    frames,
    duration_ms: Math.round(seconds * 1000),
    sample_rate: sr0,
    avg_kbps: frames ? Math.round(kbpsSum / frames) : 0,
    low_frames: low,
    low_frac: frames ? low / frames : 0,
    max_low_run_s: Math.round(maxRunSec * 10) / 10,
    bytes: n
  };
}
