// Regression: toggling Vocals on the TV music poll must keep playback going
// on the already-unlocked audio element (crossfade on and off).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

function loadPuppeteer() {
  const candidates = [
    path.join(ROOT, "node_modules/puppeteer-core"),
    "/workspace/gravcap-bowling-mockup/node_modules/puppeteer-core"
  ];
  for (const c of candidates) {
    try { return require(c); } catch { /* try next */ }
  }
  return null;
}

function makeMp3(freq, seconds, dest) {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", `sine=frequency=${freq}:duration=${seconds}`,
      "-c:a", "libmp3lame", "-q:a", "4", dest
    ], { stdio: "ignore" });
    p.on("close", (code) => code === 0 ? resolve() : reject(new Error("ffmpeg failed " + code)));
  });
}

function startServer(files, state) {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>GravCap TV</title></head>
<body class="tv-view"><div id="tvRoot"></div><script type="module" src="/js/tv-view.js"></script></body></html>`;
  const mime = { ".js": "text/javascript", ".css": "text/css", ".mp3": "audio/mpeg", ".html": "text/html" };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/tv/1") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html);
      return;
    }
    if (url.pathname === "/api/public/tv-assign/1") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ screen: "photos", url: "" }));
      return;
    }
    if (url.pathname === "/api/public/tv-music/1") {
      const vocals = state.vocals;
      const track = {
        id: "track1",
        title: "Test Song",
        artist: "test",
        genre: "Rock",
        duration_ms: 4000,
        url: vocals === "off" ? "/api/public/music/track1/instrumental" : "/api/public/music/track1"
      };
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({
        tv: 1, music: "Rock", speed: "any", vocals,
        tracks: [track],
        crossfade: state.crossfade,
        fade_seconds: state.fade_seconds
      }));
      return;
    }
    if (url.pathname === "/api/public/music/track1/instrumental") {
      res.writeHead(200, { "content-type": "audio/mpeg" });
      res.end(files.inst);
      return;
    }
    if (url.pathname === "/api/public/music/track1") {
      res.writeHead(200, { "content-type": "audio/mpeg" });
      res.end(files.vocal);
      return;
    }
    const rel = url.pathname.startsWith("/js/") || url.pathname.startsWith("/css/") || url.pathname.startsWith("/assets/")
      ? path.join(ROOT, "public", url.pathname)
      : null;
    if (rel && fs.existsSync(rel) && fs.statSync(rel).isFile()) {
      res.writeHead(200, { "content-type": mime[path.extname(rel)] || "application/octet-stream" });
      fs.createReadStream(rel).pipe(res);
      return;
    }
    res.writeHead(404);
    res.end("");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

async function toggleAndAssert(page, state, vocals, crossfade, label) {
  state.vocals = vocals;
  state.crossfade = crossfade;
  const before = await page.evaluate(() => window.__tvMusic && window.__tvMusic());
  await page.evaluate(async (feed) => {
    if (typeof window.__tvApplyPlaylist !== "function") throw new Error("no __tvApplyPlaylist");
    await window.__tvApplyPlaylist(feed);
  }, {
    tv: 1, music: "Rock", speed: "any", vocals,
    tracks: [{
      id: "track1", title: "Test Song", artist: "test", genre: "Rock", duration_ms: 4000,
      url: vocals === "off" ? "/api/public/music/track1/instrumental" : "/api/public/music/track1"
    }],
    crossfade,
    fade_seconds: state.fade_seconds
  });
  // Give play() and src change a moment.
  const deadline = Date.now() + 4000;
  let st;
  while (Date.now() < deadline) {
    st = await page.evaluate(() => ({
      music: window.__tvMusic(),
      plays: window.__playLog || [],
      rejections: window.__playRejects || []
    }));
    if (st.music && st.music.wantPlay && st.music.paused === false && /track1/.test(st.music.src || "")) {
      const wantInst = vocals === "off";
      const isInst = /instrumental/.test(st.music.src || "");
      if (wantInst === isInst) break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(st && st.music, `${label}: no __tvMusic state`);
  assert.equal(st.music.wantPlay, true, `${label}: wantPlay`);
  assert.equal(st.music.paused, false, `${label}: should be playing after ${vocals} (was ${JSON.stringify(before)}) rejections=${JSON.stringify(st.rejections)}`);
  assert.equal(st.music.chip, false, `${label}: unlock chip should stay hidden`);
  const isInst = /instrumental/.test(st.music.src || "");
  assert.equal(isInst, vocals === "off", `${label}: src should match vocals=${vocals}, src=${st.music.src}`);
  return st;
}

test("toggling vocals on and off keeps the unlocked TV player running, with crossfade on and off", { timeout: 90000 }, async (t) => {
  const puppeteer = loadPuppeteer();
  if (!puppeteer) { t.skip("puppeteer-core is not installed"); return; }
  const chrome = process.env.CHROME_PATH || "/usr/bin/google-chrome";
  if (!fs.existsSync(chrome)) { t.skip("google-chrome is not installed"); return; }

  const tmp = fs.mkdtempSync("/tmp/tv-vocals-");
  const vocalPath = path.join(tmp, "vocal.mp3");
  const instPath = path.join(tmp, "inst.mp3");
  await makeMp3(440, 6, vocalPath);
  await makeMp3(220, 6, instPath);
  const files = { vocal: fs.readFileSync(vocalPath), inst: fs.readFileSync(instPath) };

  const results = [];
  for (const crossfade of [true, false]) {
    const state = { vocals: "on", crossfade, fade_seconds: 3 };
    const { server, port } = await startServer(files, state);
    const browser = await puppeteer.launch({
      executablePath: chrome,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu", "--use-fake-ui-for-media-stream", "--autoplay-policy=document-user-activation-required"]
    });
    try {
      const page = await browser.newPage();
      const playRejects = [];
      page.on("console", (msg) => {
        const text = msg.text();
        if (/play|NotAllowed|AbortError|error/i.test(text)) playRejects.push(text);
      });
      page.on("pageerror", (err) => playRejects.push(String(err)));
      await page.goto(`http://127.0.0.1:${port}/tv/1`, { waitUntil: "networkidle0", timeout: 20000 });
      await page.evaluate(() => {
        window.__playRejects = [];
        const proto = window.Audio && window.Audio.prototype;
        if (!proto || proto.__playHooked) return;
        const orig = proto.play;
        proto.play = function playHooked() {
          const p = orig.apply(this, arguments);
          if (p && p.then) {
            return p.catch((err) => {
              window.__playRejects.push(String(err && err.name || err));
              throw err;
            });
          }
          return p;
        };
        proto.__playHooked = true;
      });
      // User gesture to unlock audio, like tapping the TV.
      await page.mouse.click(20, 20);
      // If the chip is visible, click it too.
      await page.evaluate(() => {
        const chip = document.getElementById("tvSnd");
        if (chip) chip.click();
        if (typeof window.__tvApplyPlaylist === "function") {
          /* first poll may already have run */
        }
      });
      // Wait until the first track is playing after unlock.
      const startDeadline = Date.now() + 8000;
      let first;
      while (Date.now() < startDeadline) {
        first = await page.evaluate(() => window.__tvMusic && window.__tvMusic());
        if (first && first.wantPlay && first.paused === false) break;
        // keep poking a gesture in case the first click was too early
        await page.mouse.click(20, 20);
        await new Promise((r) => setTimeout(r, 200));
      }
      assert.ok(first && first.paused === false, `initial play failed (crossfade=${crossfade}): ${JSON.stringify(first)}`);

      for (const vocals of ["off", "on", "off", "on"]) {
        const st = await toggleAndAssert(page, state, vocals, crossfade, `crossfade=${crossfade} vocals=${vocals}`);
        results.push({ crossfade, vocals, src: st.music.src, paused: st.music.paused, rejects: st.rejections });
      }
    } finally {
      await browser.close().catch(() => {});
      await new Promise((r) => server.close(r));
    }
  }
  assert.equal(results.length, 8);
});
