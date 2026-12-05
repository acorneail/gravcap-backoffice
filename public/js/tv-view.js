import { streamUrlsMatch, vocalsSwapAction } from "./tv-music-util.js";
// One TV: /tv/1 ... /tv/6 asks the back office what to show every couple of seconds and swaps to it. /tv/photos is the slideshow on its own.
// Music plays on this page (not inside the game iframe), so changing the screen does not restart the song. Switcher previews never load this page, so they stay silent.
const root = document.getElementById("tvRoot");
const m = location.pathname.match(/^\/tv\/([1-6]|photos)\/?$/);
const which = m ? m[1] : "photos";
let cur = "", slideTimer = 0;
const clear = () => { clearInterval(slideTimer); slideTimer = 0; };

async function slideshow() {
  clear(); root.innerHTML = `<div class="tv-slides"></div>`;
  const box = root.firstChild; let ids = [], i = 0, show = 0;
  const logo = `<div class="tv-wait"><img src="/assets/gravcap-logo.png" alt="" width="206" height="240"></div>`;
  async function load() { try { const d = await (await fetch("/api/public/tv-photos", { cache: "no-store" })).json(); ids = d.ids || []; } catch { /* keep the old list */ } }
  function next() {
    if (!ids.length) { box.innerHTML = logo; return; }
    i = (i + 1) % ids.length; const img = new Image(); img.alt = ""; img.src = `/api/public/tv-photo/${ids[i]}`; img.className = "tv-slide";
    img.onload = () => { box.innerHTML = ""; box.appendChild(img); };
  }
  await load(); i = -1; next();
  slideTimer = setInterval(() => { show++; if (show % 6 === 0) load(); next(); }, 10000);
}
function frameSrc(url) {
  try { const u = new URL(url, location.href); u.searchParams.set("_sw", String(Date.now())); return u.toString(); }
  catch { return url; }
}
function canon(url) {
  if (!url) return "";
  try { const u = new URL(url, location.href); u.searchParams.delete("_sw"); return u.toString(); }
  catch { return String(url); }
}
// Always tear down the previous iframe and create a new one. Reusing an iframe (or only changing src) can leave
// the old game on screen if the new URL is slow or errors — the same bug every time a new game is added.
function open(url) {
  clear();
  for (const old of root.querySelectorAll("iframe")) { try { old.src = "about:blank"; } catch {} old.remove(); }
  root.replaceChildren();
  if (!url) return;
  const f = document.createElement("iframe");
  f.className = "tv-frame"; f.allow = "autoplay; fullscreen"; f.referrerPolicy = "no-referrer"; f.title = "TV";
  f.addEventListener("load", () => { if (unlocked) notifyGameSound(); });
  const load = () => { f.src = frameSrc(url); };
  f.addEventListener("error", () => { setTimeout(load, 1500); }, { once: true });
  load();
  root.appendChild(f);
}
async function pollScreen() {
  try {
    const d = await (await fetch(`/api/public/tv-assign/${which}`, { cache: "no-store" })).json();
    const key = `${d.screen}|${canon(d.url || "")}`;
    if (d.screen && key !== cur) { cur = key; if (d.url) open(d.url); else slideshow(); }
  } catch { /* offline for a moment: keep what's showing */ }
}

// ---------------- soundtrack (parent page, not the game iframe) ----------------
const VOL = 0.85, DUCK = 0.2, FADE_MS = 400;
const a = new Audio(), b = new Audio();
[a, b].forEach((el) => { el.preload = "auto"; el.playsInline = true; });
let music = "off", pool = [], bag = [], curId = "", nextId = "", using = a, ducked = false, targetVol = VOL, unlocked = false, wantPlay = false;
let crossfadeOn = true, fadeSec = 5, fading = false, fadeToken = 0, stopping = false;
const chip = document.createElement("button");
chip.type = "button"; chip.id = "tvSnd"; chip.className = "tv-snd"; chip.hidden = true;
chip.innerHTML = "<b>Click to start the music</b><span>Click anywhere on this screen once. The picture is already this TV.</span>";
document.body.appendChild(chip);
function showUnlock(need) {
  const on = !!need && wantPlay && !unlocked;
  chip.hidden = !on;
  document.body.classList.toggle("tv-need-sound", on);
}

function peakVol() { return ducked ? VOL * DUCK : VOL; }
function clampFadeSec(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 5;
  return Math.min(8, Math.max(3, Math.round(n)));
}
// Same rules as src/tv-music.js effectiveCrossfadeSeconds / shouldStartCrossfade / skipCrossfadeSeconds.
function effectiveFade(durationSec) {
  if (!crossfadeOn) return 0;
  const dur = Number(durationSec);
  if (!Number.isFinite(dur) || dur <= 0) return 0;
  const effective = Math.min(fadeSec, dur / 2);
  return effective < 1 ? 0 : effective;
}
function shouldFadeNow(el) {
  const fade = effectiveFade(el.duration);
  if (!fade) return false;
  return (el.duration - el.currentTime) <= fade + 0.05;
}
function skipFadeLen(remainingSec) {
  if (!crossfadeOn) return 0;
  const left = Number(remainingSec);
  if (!Number.isFinite(left) || left < 0.4) return 0;
  return Math.min(fadeSec, left);
}
function cancelFade() { fadeToken += 1; fading = false; stopping = false; }
// rAF timestamps can be a hair earlier than performance.now(), so a fade ratio can come out slightly
// negative or past 1. An out-of-range volume throws inside the animation frame, which used to kill the
// fade loop and leave `fading` stuck on (every later switch was then ignored or silent).
function clamp01(n) { return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0; }
function setVol(el, vol) { try { el.volume = clamp01(vol); } catch { /* element gone */ } }
let fadeStartedAt = 0;

function fadeTo(vol) {
  targetVol = vol;
  if (fading) return; // the crossfade loop already follows peakVol()
  const start = using.volume || 0, t0 = performance.now();
  const step = (t) => {
    if (fading) return;
    const k = clamp01((t - t0) / FADE_MS);
    setVol(using, start + (vol - start) * k);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function setDuck(on) {
  ducked = !!on;
  if (!wantPlay) return;
  fadeTo(peakVol());
}
function triviaOrigin(o) {
  try { const u = new URL(o); return /gravcap-trivia/.test(u.hostname) || u.hostname === "localhost" || u.hostname === "127.0.0.1"; }
  catch { return false; }
}
addEventListener("message", (e) => {
  if (!e.data || e.data.gravcap !== "tv-ad") return;
  if (e.source && root.querySelector("iframe") && e.source !== root.querySelector("iframe").contentWindow) return;
  if (e.origin && e.origin !== "null" && !triviaOrigin(e.origin)) return;
  setDuck(!!e.data.playing);
});

function shuffle(list, avoid) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  if (avoid && arr.length > 1 && arr[0] === avoid) { const x = arr.shift(); arr.push(x); }
  return arr;
}
function refill() { bag = shuffle(pool.map((t) => t.id), curId); }
function track(id) { return pool.find((t) => t.id === id); }
function srcOf(id) { const t = track(id); return t ? t.url : ""; }
function currentNeedsNewSrc() {
  const tr = track(curId);
  if (!tr || !tr.url || !using) return false;
  return !streamUrlsMatch(using.currentSrc || using.src, tr.url);
}

async function retargetUsing(id) {
  const url = srcOf(id);
  if (!id || !url || !using) {
    if (!id) startTrack("");
    return false;
  }
  cancelFade();
  const el = using;
  curId = id;
  el.volume = peakVol();
  // Reuse the already-unlocked element. Do not pause() first or call load():
  // both can drop autoplay unlock or leave a gap where nothing is playing.
  // Do not start the other (possibly locked) element.
  if (!streamUrlsMatch(el.currentSrc || el.src, url)) el.src = url;
  const ok = await tryPlay(el);
  armNext();
  return ok;
}
let playGen = 0;
async function tryPlay(el, opts = {}) {
  if (!wantPlay || !el.src) return false;
  if (opts.volume !== undefined) el.volume = opts.volume;
  else el.volume = peakVol();
  const gen = ++playGen;
  try {
    await el.play();
    if (gen !== playGen) return !el.paused;
    unlocked = true; showUnlock(false);
    return true;
  } catch (err) {
    // A newer play() or a src change aborts this promise. A stale catch must
    // not show the unlock chip or clear unlocked while the current play is fine.
    if (gen !== playGen) return !el.paused;
    if (!el.paused && !el.ended) {
      unlocked = true; showUnlock(false);
      return true;
    }
    if (err && err.name === "AbortError") {
      try {
        await el.play();
        if (gen !== playGen) return !el.paused;
        unlocked = true; showUnlock(false);
        return true;
      } catch {
        if (gen !== playGen) return !el.paused;
      }
    }
    if (gen !== playGen) return !el.paused;
    unlocked = false; showUnlock(true);
    return false;
  }
}
function armNext() {
  if (bag.length < 1) refill();
  nextId = bag.shift() || "";
  const other = using === a ? b : a;
  other.pause();
  other.src = nextId ? srcOf(nextId) : "";
  if (other.src) { try { other.load(); } catch {} }
}
function remainingOf(el) {
  if (!el || !el.duration || !isFinite(el.duration)) return fadeSec;
  return Math.max(0, el.duration - el.currentTime);
}
async function crossfadeTo(nextEl, nextTrackId, seconds) {
  if (fading || !nextEl || !nextTrackId) return false;
  fading = true; fadeStartedAt = performance.now();
  const token = ++fadeToken;
  const from = using;
  const ms = Math.max(200, seconds * 1000);
  nextEl.volume = 0;
  const ok = await tryPlay(nextEl, { volume: 0 });
  if (token !== fadeToken) return false;
  if (!ok) { fading = false; return false; }
  const t0 = performance.now();
  return new Promise((resolve) => {
    const step = (t) => {
      if (token !== fadeToken) { resolve(false); return; }
      const k = clamp01((t - t0) / ms);
      const peak = peakVol();
      setVol(from, peak * (1 - k));
      setVol(nextEl, peak * k);
      if (k < 1) requestAnimationFrame(step);
      else {
        from.pause();
        setVol(from, peak);
        using = nextEl;
        curId = nextTrackId;
        fading = false;
        armNext();
        resolve(true);
      }
    };
    requestAnimationFrame(step);
  });
}
function fadeOutAndStop() {
  if (stopping) return;
  cancelFade();
  stopping = true;
  const el = using;
  const other = el === a ? b : a;
  other.pause();
  if (!el || el.paused) {
    a.pause(); b.pause(); curId = ""; nextId = ""; bag = []; showUnlock(false); stopping = false;
    return;
  }
  const secs = skipFadeLen(remainingOf(el)) || 0.4;
  fading = true; fadeStartedAt = performance.now();
  const token = ++fadeToken;
  const start = el.volume || peakVol();
  const t0 = performance.now();
  const ms = secs * 1000;
  const step = (t) => {
    if (token !== fadeToken) return;
    const k = clamp01((t - t0) / ms);
    setVol(el, start * (1 - k));
    if (k < 1) requestAnimationFrame(step);
    else {
      a.pause(); b.pause();
      setVol(el, peakVol());
      curId = ""; nextId = ""; bag = []; fading = false; stopping = false; showUnlock(false);
    }
  };
  requestAnimationFrame(step);
}
function startTrack(id, opts = {}) {
  if (!id) {
    cancelFade();
    a.pause(); b.pause();
    curId = ""; nextId = "";
    return;
  }
  const canFade = !!(opts.fade && crossfadeOn && !fading && using && !using.paused && using.src && curId && srcOf(id));
  if (canFade) {
    const secs = skipFadeLen(remainingOf(using));
    if (secs) {
      const other = using === a ? b : a;
      nextId = id;
      other.pause();
      other.src = srcOf(id);
      if (other.src) { try { other.load(); } catch {} }
      crossfadeTo(other, id, secs);
      return;
    }
  }
  cancelFade();
  a.pause(); b.pause();
  using.volume = peakVol();
  curId = id;
  using.src = srcOf(id);
  tryPlay(using);
  armNext();
}
function advance() {
  if (!wantPlay) return;
  const other = using === a ? b : a;
  if (nextId && other.src) {
    using.pause();
    using = other;
    curId = nextId;
    tryPlay(using);
    armNext();
  } else {
    if (bag.length < 1) refill();
    startTrack(bag.shift() || "");
  }
}
[a, b].forEach((el) => {
  el.addEventListener("ended", () => { if (el === using && !fading) advance(); });
  el.addEventListener("timeupdate", () => {
    if (el !== using || fading || !el.duration || !isFinite(el.duration)) return;
    if (crossfadeOn) {
      if (shouldFadeNow(el) && nextId) {
        const other = el === a ? b : a;
        if (other.src) crossfadeTo(other, nextId, effectiveFade(el.duration));
      }
      return;
    }
    // Start the next track a little early so the join is closer to gapless.
    if (el.duration - el.currentTime < 0.18 && nextId) {
      const other = el === a ? b : a;
      if (other.paused && other.src) tryPlay(other).then(() => { if (using === el && !fading) { el.pause(); using = other; curId = nextId; armNext(); } });
    }
  });
});

function applyPlaylist(d) {
  crossfadeOn = d.crossfade !== false;
  fadeSec = clampFadeSec(d.fade_seconds);
  const setting = `${d.music || "off"}:${d.speed || "any"}:${d.vocals || "on"}`;
  const nextPool = (d.tracks || []).filter((t) => t && t.id && t.url);
  const ids = nextPool.map((t) => t.id).join(",");
  const samePool = ids === pool.map((t) => t.id).join(",") && setting === music;
  music = setting;
  pool = nextPool;
  wantPlay = (d.music || "off") !== "off" && pool.length > 0;
  if (wantPlay && !unlocked) showUnlock(true);
  if (!wantPlay) {
    if (stopping) return;
    if (crossfadeOn && using && !using.paused && using.src) fadeOutAndStop();
    else { cancelFade(); a.pause(); b.pause(); curId = ""; nextId = ""; bag = []; showUnlock(false); }
    return;
  }
  if (stopping) {
    cancelFade();
    if (using) using.volume = peakVol();
  }
  const hasCur = !!(curId && pool.some((t) => t.id === curId));
  const urlChanged = hasCur && currentNeedsNewSrc();
  const other = using === a ? b : a;
  const destAlreadyHasNewUrl = !!(urlChanged && srcOf(curId) && streamUrlsMatch(other.currentSrc || other.src, srcOf(curId)));
  const action = vocalsSwapAction({
    wantPlay: true,
    stopping: false,
    fading,
    curId,
    poolHasCurrent: hasCur,
    urlChanged,
    destAlreadyHasNewUrl
  });
  if (action === "let-fade-finish") return;
  if (action === "retarget-same-element") {
    if (!samePool) refill();
    retargetUsing(curId);
    return;
  }
  if (samePool && hasCur) return;
  if (hasCur) {
    refill();
    if (!fading) armNext();
    return;
  }
  refill();
  startTrack(bag.shift() || "", { fade: !!(curId && using && !using.paused) });
}

// Self-heal on every poll: whatever state a switch left behind (a fade that never finished, a paused or
// silent element, a track that still points at the old sung/backing file), get back to playing the list.
function heal() {
  if (!wantPlay || !unlocked || !pool.length) return;
  if ((fading || stopping) && fadeStartedAt && performance.now() - fadeStartedAt > (fadeSec + 6) * 1000) cancelFade();
  if (fading || stopping) return;
  if (!curId || !using.src || !pool.some((t) => t.id === curId)) { refill(); startTrack(bag.shift() || ""); return; }
  if (currentNeedsNewSrc()) { retargetUsing(curId); return; }
  if (using.ended) { advance(); return; }
  if (using.paused) { tryPlay(using); return; }
  const pv = peakVol();
  if (using.volume < pv * 0.5) setVol(using, pv);
}
async function pollMusic() {
  if (which === "photos") return;
  try {
    const d = await (await fetch(`/api/public/tv-music/${which}`, { cache: "no-store" })).json();
    applyPlaylist(d);
    heal();
  } catch { /* keep playing */ }
}

const SILENT = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
function notifyGameSound() {
  const f = root.querySelector("iframe");
  if (!f || !f.contentWindow) return;
  try { f.contentWindow.postMessage({ gravcap: "tv-sound", unlocked: true }, "*"); } catch {}
}
function unlock() {
  unlocked = true;
  // Safari/iOS unlock each audio element separately, so prime both inside this gesture: the standby one
  // plays a silent clip (or its already-loaded next song, muted) and is put back right away.
  for (const el of [a, b]) {
    if (el === using && el.src) continue;
    try {
      const own = !el.src;
      if (own) el.src = SILENT;
      el.muted = true;
      const done = () => {
        try { el.muted = false; } catch {}
        if (el !== using) { try { el.pause(); } catch {} }
        if (own && el.src === SILENT) { try { el.removeAttribute("src"); el.load(); } catch {} }
      };
      const p = el.play();
      if (p && p.then) p.then(done, done); else done();
    } catch { try { el.muted = false; } catch {} }
  }
  if (wantPlay) tryPlay(using);
  else showUnlock(false);
  notifyGameSound();
}
chip.addEventListener("click", unlock);
["pointerdown", "keydown", "touchstart"].forEach((t) => document.addEventListener(t, () => { if (wantPlay && !unlocked) unlock(); }, true));

// ---------------- ticker (one source per TV; Weather/Sports overlay the existing strip) ----------------
const ICON = { drink: "🍺", food: "🍔", special: "⭐", event: "📅", weather: "", score: "", news: "", wildcats: "" };
function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function tickerEl() {
  let el = document.getElementById("tvTicker");
  if (el) return el;
  el = document.createElement("div");
  el.id = "tvTicker";
  el.className = "tk hidden";
  el.innerHTML = `<span class="tk-badge" data-badge></span><div class="tk-view"><div class="tk-track" data-track></div></div>`;
  document.body.appendChild(el);
  return el;
}
let tickerSig = "";
let cycleFeeds = [];
let cycleIdx = 0;
let cycleMode = false;
function readyFeeds(d) {
  return ((d && d.feeds) || []).filter((f) => f && f.id && f.id !== "cycle" && (f.items || []).length);
}
function paintTicker(d) {
  const el = tickerEl();
  const overlay = !!(d && d.overlay);
  const items = (d && d.items) || [];
  const sig = JSON.stringify({ source: d && d.source, badge: d && d.badge, overlay, items });
  if (sig === tickerSig) return;
  tickerSig = sig;
  document.body.classList.toggle("has-ticker", overlay);
  el.classList.toggle("hidden", !overlay);
  const track = el.querySelector("[data-track]");
  if (!overlay) { track.innerHTML = ""; return; }
  el.querySelector("[data-badge]").textContent = d.badge || "GravCap";
  const run = items.map((i) => {
    const icon = ICON[i.kind];
    const label = icon ? `${icon} ${esc(i.title)}` : esc(i.title);
    return `<span class="tk-it"><b>${label}</b>${i.price ? ` <em>${esc(i.price)}</em>` : ""}${i.when ? ` <small>${esc(i.when)}</small>` : ""}${i.tag ? ` <i>${esc(i.tag)}</i>` : ""}</span>`;
  }).join('<span class="tk-dot"></span>');
  if (!items.length) { track.innerHTML = ""; return; }
  // Two copies so the loop can scroll seamlessly, same as the trivia TV ticker.
  track.innerHTML = `<div class="tk-run"><span class="tk-gap"></span>${run}<span class="tk-dot"></span></div><div class="tk-run">${run}<span class="tk-dot"></span></div>`;
  requestAnimationFrame(() => {
    const w = track.querySelector(".tk-run")?.getBoundingClientRect().width || 0;
    track.style.setProperty("--tk-w", `${w}px`);
    const secs = Math.max(20, Math.round(w / 110));
    track.style.animationDuration = `${secs}s`;
  });
}
function onCycleScroll() {
  if (!cycleMode || cycleFeeds.length < 2) return;
  cycleIdx = (cycleIdx + 1) % cycleFeeds.length;
  const f = cycleFeeds[cycleIdx];
  tickerSig = "";
  paintTicker({ overlay: true, source: f.id, badge: f.badge, items: f.items });
}
function bindCycleScroll() {
  const track = tickerEl().querySelector("[data-track]");
  if (track.dataset.cycleBound) return;
  track.dataset.cycleBound = "1";
  track.addEventListener("animationiteration", onCycleScroll);
}
function showTicker(d) {
  if (d && d.cycle) {
    const feeds = readyFeeds(d);
    const prevId = cycleFeeds[cycleIdx] && cycleFeeds[cycleIdx].id;
    cycleMode = true;
    cycleFeeds = feeds;
    bindCycleScroll();
    if (!feeds.length) { paintTicker({ overlay: true, source: "cycle", badge: d.badge || "GravCap", items: [] }); return; }
    const i = prevId ? feeds.findIndex((f) => f.id === prevId) : 0;
    cycleIdx = i >= 0 ? i : 0;
    const f = feeds[cycleIdx];
    paintTicker({ overlay: true, source: f.id, badge: f.badge, items: f.items });
    return;
  }
  cycleMode = false;
  cycleFeeds = [];
  cycleIdx = 0;
  paintTicker(d);
}
async function pollTicker() {
  if (which === "photos") return; // /tv/photos is not a numbered TV and has no switcher
  try {
    const d = await (await fetch(`/api/public/tv-ticker/${which}`, { cache: "no-store" })).json();
    showTicker(d);
  } catch { /* keep what's showing */ }
}

async function poll() {
  await Promise.all([pollScreen(), pollMusic(), pollTicker()]);
}

if (which === "photos") slideshow();
else {
  poll();
  setInterval(poll, 2000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
  addEventListener("pageshow", () => poll());
  addEventListener("focus", () => poll());
}

window.__tvApplyPlaylist = applyPlaylist;
window.__tvMusic = () => {
  const tr = pool.find((t) => t.id === curId);
  return {
    music, curId, title: tr ? tr.title : "", paused: using.paused, wantPlay, unlocked,
    chip: !chip.hidden, ready: using.readyState, src: using.currentSrc || using.src || "",
    err: using.error ? (using.error.message || String(using.error.code)) : "",
    crossfade: crossfadeOn, fadeSec, fading, stopping,
    usingSlot: using === a ? "a" : "b"
  };
};
