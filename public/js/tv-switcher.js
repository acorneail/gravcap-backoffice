// TV switcher: floor map of the Main Bar. A dropdown over each TV picks what it shows; Trivia and Card Night then reveal the game.
// Previews poll the assignment every couple of seconds and replace the iframe when it changes, so a page left open
// (or a new game added later) still switches — do not rely only on the dropdown's change handler.
import { api, esc, toast } from "./common.js";
import { audioChoiceEqual, setSelectValue } from "./tv-music-util.js";
const map = document.getElementById("tswMap");
let D = null;
// Horizontal positions (percent of the room). 1-4 sit along the bar; 5 and 6 stand at the corners of the little room.
// Vertical positions are set in layoutFloor() from the cards' real height so Game, Music, and Listen here never overlap.
const POS = { 1: [14, 4], 2: [38, 4], 3: [62, 4], 4: [86, 4], 5: [25, 56], 6: [75, 56] };
const isTrivia = (id) => id === "trivia" || String(id).startsWith("trivia:") || id === "bar";
const isCards = (id) => id === "cards" || String(id || "").startsWith("cards-");
const screenOf = (t) => D.screens.find((s) => s.id === t.screen);
const cardGameName = (id) => ((D.card_games || []).find((g) => g.id === id) || {}).name || id;
const runningBarNight = () => (D.card_night && D.card_night.room === "bar" ? D.card_night : null);
function parts(id) {
  const m = String(id || "").match(/^trivia:([a-z0-9-]+):([a-z0-9]+)$/);
  if (m) return { room: "bar", format: m[2] };
  if (id === "bar") return { room: "bar", format: "bar" };
  return { room: "bar", format: "bar" };
}
const formatName = (id) => (D.formats.find((f) => f.id === id) || {}).name || id;
const SPEEDS = [["any", "Any speed"], ["slow", "Slow"], ["moderate", "Moderate"], ["upbeat", "Upbeat"]];
const speedOf = (t) => {
  const v = String((t && t.speed) || "any").toLowerCase();
  return SPEEDS.some(([id]) => id === v) ? v : "any";
};
const musicOpts = (sel) => {
  const v = sel || "off";
  const genres = D.genres || [];
  const opts = [["off", "Off"], ["all", "All songs"], ...genres.map((g) => [g, g])];
  if (v !== "off" && v !== "all" && !genres.some((g) => g.toLowerCase() === String(v).toLowerCase())) opts.push([v, v]);
  return opts.map(([id, name]) => `<option value="${esc(id)}"${id === v ? " selected" : ""}>${esc(name)}</option>`).join("");
};
const speedOpts = (sel) => {
  const v = sel || "any";
  return SPEEDS.map(([id, name]) => `<option value="${esc(id)}"${id === v ? " selected" : ""}>${esc(name)}</option>`).join("");
};
const vocalsOf = (t) => (String((t && t.vocals) || "on").toLowerCase() === "off" ? "off" : "on");
const vocalsOpts = (sel) => {
  const v = sel === "off" ? "off" : "on";
  return [["on", "On"], ["off", "Off"]].map(([id, name]) => `<option value="${id}"${id === v ? " selected" : ""}>${name}</option>`).join("");
};
const tickerOf = (t) => {
  const v = String((t && t.ticker) || "events").toLowerCase();
  return (D.tickerSources || []).some((s) => s.id === v) ? v : "events";
};
const tickerOpts = (sel) => {
  const v = sel || "events";
  const list = D.tickerSources || [{ id: "events", label: "Events & specials" }, { id: "weather", label: "Weather" }, { id: "sports", label: "Sports" }, { id: "cycle", label: "Cycle all" }];
  return list.map((s) => `<option value="${esc(s.id)}"${s.id === v ? " selected" : ""}>${esc(s.label)}</option>`).join("");
};
const tickerLabel = (t) => ((D.tickerSources || []).find((s) => s.id === tickerOf(t)) || { label: "Events & specials" }).label;

const musicLabel = (t) => {
  if (!t || !t.music || t.music === "off") return "Off";
  const genre = t.music === "all" ? "All songs" : t.music;
  const sp = speedOf(t);
  const base = sp === "any" ? genre : `${genre} · ${(SPEEDS.find(([id]) => id === sp) || [sp, sp])[1]}`;
  return vocalsOf(t) === "off" ? `${base} · Vocals off` : base;
};
function applyAudio(t, m) {
  if (!t || !m) return;
  t.music = m.music || "off";
  t.speed = m.speed || "any";
  t.vocals = m.vocals || "on";
  if (m.tracks) t.tracks = m.tracks;
}
function paintCrossfade(d) {
  if (!D) D = {};
  if (d && (d.crossfade !== undefined || d.fade_seconds !== undefined)) {
    D.crossfade = d.crossfade !== false;
    D.fade_seconds = [3, 4, 5, 6, 7, 8].includes(+d.fade_seconds) ? +d.fade_seconds : (D.fade_seconds || 5);
  }
  const on = D.crossfade === false ? "off" : "on";
  const sec = String(D.fade_seconds || 5);
  const sel = document.getElementById("tswCrossfade");
  const fade = document.getElementById("tswFadeSeconds");
  const wrap = document.getElementById("tswFadeWrap");
  if (sel && document.activeElement !== sel) setSelectValue(sel, on);
  if (fade && document.activeElement !== fade) { setSelectValue(fade, sec); fade.disabled = on === "off"; }
  if (wrap) wrap.hidden = on === "off";
}
async function saveCrossfade() {
  const enabled = document.getElementById("tswCrossfade")?.value !== "off";
  const seconds = document.getElementById("tswFadeSeconds")?.value || 5;
  const r = await api("/api/tv/crossfade", { method: "PUT", body: { enabled, seconds } });
  paintCrossfade(r);
  toast(r.crossfade ? `Crossfade is on, ${r.fade_seconds} second fade on every TV.` : "Crossfade is off. Songs will change the way they do today.");
}
const saving = new Set();
const pendingAudio = new Map();
const listen = { n: 0, audio: new Audio(), bag: [], title: "" };
listen.audio.preload = "auto";
listen.audio.playsInline = true;
listen.audio.addEventListener("ended", () => advanceListen());
listen.audio.addEventListener("error", () => { if (listen.n) setListenStatus(listen.n, "Couldn't play that song."); });
const watch = { n: 0, sound: false, blocked: false };
function tracksOf(t) { return (t && t.tracks) || []; }
function musicStatus(t) {
  if (!t || !t.music || t.music === "off") return "Music is off.";
  const list = tracksOf(t);
  const label = musicLabel(t);
  if (!list.length) {
    if (vocalsOf(t) === "off") return `${label} is selected, but none of those songs have a backing track yet. Turn Vocals on to play the sung versions.`;
    return `${label} is selected, but there are no songs in that list yet.`;
  }
  if (listen.n === t.n && listen.title) return `Now playing: ${listen.title}`;
  const one = list.length === 1 ? list[0].title : `${list.length} songs`;
  return `${label} · ${one} · plays on the TV after one tap`;
}
function setListenStatus(n, text) {
  const el = map.querySelector(`[data-tv="${n}"] [data-now]`);
  if (el) el.textContent = text;
  if (watch.n === n) paintModalSound();
}
function stopListen() {
  listen.audio.pause(); listen.audio.removeAttribute("src");
  const n = listen.n; listen.n = 0; listen.bag = []; listen.title = "";
  if (n) {
    const btn = map.querySelector(`[data-listen="${n}"]`);
    if (btn) { btn.setAttribute("aria-pressed", "false"); btn.textContent = "Open TV page"; }
    const t = D && D.tvs.find((x) => x.n === n);
    if (t) setListenStatus(n, musicStatus(t));
  }
}
function advanceListen() {
  if (!listen.n || !D) return;
  const t = D.tvs.find((x) => x.n === listen.n);
  const list = tracksOf(t);
  if (!list.length) { stopListen(); return; }
  if (!listen.bag.length) {
    const ids = list.map((x) => x.id);
    for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
    if (listen.cur && ids.length > 1 && ids[0] === listen.cur) ids.push(ids.shift());
    listen.bag = ids;
  }
  const id = listen.bag.shift();
  const tr = list.find((x) => x.id === id);
  if (!tr) { stopListen(); return; }
  listen.cur = id; listen.title = tr.title;
  listen.audio.src = tr.url;
  setListenStatus(t.n, `Now playing: ${tr.title}`);
  listen.audio.play().catch(() => setListenStatus(t.n, "Tap Listen here again if your browser blocked sound."));
}
function canListen(t) {
  return !!(t && t.music && t.music !== "off" && tracksOf(t).length);
}
// Starts this TV's playlist on the shared Listen here player. Called from the card button and from the popup sound control (same player, no second Audio).
function startListen(n) {
  // Open the TV page in the same click (a delayed window.open is often blank or blocked).
  // If a genre/speed/vocals save is still running, the TV page picks up the new playlist on its next poll.
  const w = window.open(`/tv/${n}`, "gravcap-tv-" + n);
  if (!w) {
    toast("Your browser blocked the TV window. Allow pop-ups for this site, then try again.");
    return false;
  }
  if (saving.has("music-" + n) || pendingAudio.has(n)) {
    toast("Saving your music choice. The TV will switch to it in a moment.");
  }
  return true;
}
function toggleListen(n) {
  startListen(n);
}
function modalFrame() { return document.querySelector("#tswModalS iframe"); }
function postModalSound(on) {
  const f = modalFrame();
  if (!f || !f.contentWindow) return;
  try {
    const origin = new URL(f.src, location.href).origin;
    f.contentWindow.postMessage({ gravcap: "tv-sound", on: !!on }, origin);
  } catch { /* frame not ready */ }
}
function paintModalSound() {
  const btn = document.getElementById("tswModalSnd");
  const now = document.getElementById("tswModalNow");
  if (!btn) return;
  const on = !!watch.sound;
  btn.setAttribute("aria-pressed", on ? "true" : "false");
  const ic = on ? "🔊" : "🔇";
  const label = watch.blocked ? "Tap again for sound" : on ? "Sound on" : "Tap to hear this TV";
  btn.innerHTML = `<span aria-hidden="true">${ic}</span> ${label}`;
  const t = D && D.tvs.find((x) => x.n === watch.n);
  if (!now) return;
  if (!watch.n) { now.hidden = true; now.textContent = ""; return; }
  now.hidden = false;
  if (on && listen.n === watch.n && listen.title) now.textContent = `Now playing: ${listen.title}`;
  else if (on && t && !canListen(t)) now.textContent = "Sound is on. Music is off on this TV.";
  else if (t) now.textContent = on ? musicStatus(t) : (canListen(t) ? `${musicLabel(t)} · tap to hear this TV` : "Music is off on this TV. Tap to hear game sound.");
  else now.textContent = "";
}
function setModalSound(on) {
  watch.sound = !!on;
  watch.blocked = false;
  if (on) {
    // sound comes from the TV page itself
    postModalSound(true);
  } else {
    postModalSound(false);
    if (listen.n && listen.n === watch.n) stopListen();
  }
  paintModalSound();
}
function fsElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || document.webkitCurrentFullScreenElement || null;
}
function isCssFs() { return !!document.getElementById("tswModal")?.classList.contains("is-fs-css"); }
function isFs() { return !!fsElement() || isCssFs(); }
let fsJustExited = false;
function markFsExit() { fsJustExited = true; setTimeout(() => { fsJustExited = false; }, 250); }
function paintFs() {
  const btn = document.getElementById("tswModalFs");
  if (btn) {
    const on = isFs();
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.textContent = on ? "Exit full screen" : "Full screen";
  }
  fit();
}
function enterCssFs() {
  const modal = document.getElementById("tswModal");
  if (!modal) return;
  modal.classList.add("is-fs-css");
  document.documentElement.classList.add("tsw-fs-lock");
  paintFs();
}
function exitCssFs() {
  document.getElementById("tswModal")?.classList.remove("is-fs-css");
  document.documentElement.classList.remove("tsw-fs-lock");
  paintFs();
}
function requestFs(el) {
  const fn = el.requestFullscreen || el.webkitRequestFullscreen || el.webkitRequestFullScreen;
  if (!fn) return Promise.reject(new Error("no-fs"));
  try {
    const r = fn.call(el);
    return r && typeof r.then === "function" ? r : Promise.resolve();
  } catch (err) { return Promise.reject(err); }
}
function exitNativeFs() {
  const fn = document.exitFullscreen || document.webkitExitFullscreen || document.webkitCancelFullScreen;
  if (!fn) return Promise.resolve();
  try {
    const r = fn.call(document);
    return r && typeof r.then === "function" ? r : Promise.resolve();
  } catch { return Promise.resolve(); }
}
function exitFs() {
  if (fsElement()) exitNativeFs();
  if (isCssFs()) { markFsExit(); exitCssFs(); }
  else paintFs();
}
function enterFs() {
  const box = document.getElementById("tswModalBox");
  if (!box || isFs()) return;
  requestFs(box).then(() => {
    requestAnimationFrame(() => { if (!fsElement()) enterCssFs(); else paintFs(); });
  }).catch(() => enterCssFs());
}
function closeModal() {
  exitFs();
  setModalSound(false);
  const box = document.getElementById("tswModalS");
  if (box) { box.innerHTML = ""; delete box.dataset.canon; }
  const modal = document.getElementById("tswModal");
  if (modal) modal.hidden = true;
  watch.n = 0; watch.sound = false; watch.blocked = false;
  paintModalSound();
}
function openModal(t) {
  watch.n = t.n; watch.sound = false; watch.blocked = false;
  document.getElementById("tswModalT").textContent = `TV ${t.n} · ${labelOf(t)}`;
  const box = document.getElementById("tswModalS");
  box.innerHTML = "";
  delete box.dataset.canon;
  mountFrame(box, thumbOf(t), labelOf(t));
  document.getElementById("tswModal").hidden = false;
  paintModalSound();
  fit();
}
const labelOf = (t) => {
  if (isTrivia(t.screen)) return t.name || formatName(parts(t.screen).format);
  if (isCards(t.screen)) return t.name || (t.card_game ? `Card Night · ${cardGameName(t.card_game)}` : "Card Night");
  return (screenOf(t) || {}).name || t.screen;
};
const thumbOf = (t) => isTrivia(t.screen) ? t.thumb : (t.thumb || (screenOf(t) || {}).thumb);

/** Compare target URLs without the cache-busting `_sw` query, so a poll doesn't reload the same screen. */
export function canonicalFrameUrl(url) {
  if (!url) return "";
  try { const u = new URL(url, "https://switcher.local"); u.searchParams.delete("_sw"); return u.toString(); }
  catch { return String(url); }
}
function frameSrc(url) {
  if (!url) return "";
  try { const u = new URL(url, location.href); u.searchParams.set("_sw", String(Date.now())); return u.toString(); }
  catch { return url; }
}
// Tear down the old iframe and insert a new one. Changing src on a live iframe (especially in Safari) can leave the previous game on screen if the new URL is slow or errors.
// The iframe is sized to this box (100% × 100%). Do not CSS-scale a 1920×1080 iframe: Safari (and some WebKit builds) can leave a canvas-heavy page like Fair Shot blank inside a transformed iframe, and if the page also fit()s to innerWidth the stage gets scaled twice.
function mountFrame(el, url, title, force) {
  if (!el) return;
  const canon = canonicalFrameUrl(url);
  if (!force && el.dataset.canon === canon && el.querySelector("iframe")) return;
  el.dataset.canon = canon;
  const old = el.querySelector("iframe");
  if (old) { try { old.src = "about:blank"; } catch { /* ignore */ } old.remove(); }
  el.replaceChildren();
  if (!url) return;
  const f = document.createElement("iframe");
  f.title = title || "TV";
  f.allow = "autoplay; fullscreen";
  f.referrerPolicy = "no-referrer";
  f.tabIndex = -1;
  f.addEventListener("error", () => { if (el.dataset.canon === canon) f.src = frameSrc(url); }, { once: true });
  el.appendChild(f);
  // Set src after the iframe is in the document — Safari can drop a navigation that starts before insert.
  f.src = frameSrc(url);
}
const frameFor = (t) => {
  // Used by the full-size watch modal; previews use mountFrame directly.
  const url = thumbOf(t);
  return url ? `<iframe title="${esc(labelOf(t))}" src="${esc(frameSrc(url))}" allow="autoplay; fullscreen" referrerpolicy="no-referrer" tabindex="-1"></iframe>` : "";
};

function tvCard(t) {
  const [x, y] = POS[t.n];
  const trivia = isTrivia(t.screen);
  const cards = isCards(t.screen);
  const p = parts(t.screen);
  const top = [["trivia", "Trivia"], ["cards", "Card Night"], ...D.screens.filter((s) => !isCards(s.id)).map((s) => [s.id, s.name])];
  const fmtOpts = (D.formats || []).map((f) => `<option value="${esc(f.id)}"${f.id === p.format ? " selected" : ""}>${esc(f.name)}</option>`).join("");
  const game = t.card_game || (runningBarNight() || {}).game || "";
  const cardOpts = (D.card_games || []).map((f) => `<option value="${esc(f.id)}"${f.id === game ? " selected" : ""}>${esc(f.name)}</option>`).join("");
  return `<div class="tsw-tv" style="left:${x}%;top:${y}%" data-tv="${t.n}">
    <div class="tsw-preview"><div class="tsw-stage"></div><button type="button" class="tsw-thumb" data-watch="${t.n}" aria-label="Watch TV ${t.n} live"></button><span class="tsw-live">Live</span></div>
    <div class="tsw-ctl"><span class="tsw-badge">TV ${t.n}</span>
      <select data-pick="${t.n}" aria-label="Screen for TV ${t.n}">${top.map(([id, name]) => `<option value="${esc(id)}"${(trivia ? id === "trivia" : cards ? id === "cards" : id === t.screen) ? " selected" : ""}>${esc(name)}</option>`).join("")}</select></div>
    <div class="tsw-sub"${trivia ? "" : " hidden"}>
      <label>Game <select data-format="${t.n}" aria-label="Trivia game for TV ${t.n}">${p.format ? "" : `<option value="">Choose a game</option>`}${fmtOpts}</select></label>
    </div>
    <div class="tsw-sub tsw-cards"${cards ? "" : " hidden"}>
      <label>Game <select data-cardgame="${t.n}" aria-label="Card Night game for TV ${t.n}">${game ? "" : `<option value="">Choose a game</option>`}${cardOpts}</select></label>
    </div>
    <div class="tsw-music"><div class="tsw-music-row">
        <label>Music <select data-music="${t.n}" aria-label="Music for TV ${t.n}">${musicOpts(t.music)}</select></label>
        <label data-speed-wrap="${t.n}" ${(!t.music || t.music === "off") ? "hidden" : ""}>Speed <select data-speed="${t.n}" aria-label="Speed for TV ${t.n}">${speedOpts(speedOf(t))}</select></label>
        <label data-vocals-wrap="${t.n}" ${(!t.music || t.music === "off") ? "hidden" : ""}>Vocals <select data-vocals="${t.n}" aria-label="Vocals for TV ${t.n}">${vocalsOpts(vocalsOf(t))}</select></label>
      </div>
      <div class="tsw-now" data-now="${t.n}">${esc(musicStatus(t))}</div>
      ${t.music && t.music !== "off" && tracksOf(t).length ? `<button type="button" class="btn btn-outline btn-sm tsw-listen" data-listen="${t.n}" aria-pressed="${listen.n === t.n ? "true" : "false"}">${listen.n === t.n ? "Stop listening" : "Open TV page"}</button>` : ""}
    </div>
    <div class="tsw-ticker"><label>Ticker <select data-ticker="${t.n}" aria-label="Ticker for TV ${t.n}">${tickerOpts(tickerOf(t))}</select></label></div>
    </div>`;
}
function render() {
  map.innerHTML = `<div class="tsw-bar"><span>Bar &amp; back area</span></div>
    <div class="tsw-entry l"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h15M12 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Entrance</span></div>
    <div class="tsw-entry r"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12H6M12 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Entrance</span></div>
    <div class="tsw-title"><img src="/assets/gravcap-logo.png" alt="" width="34" height="40"><b>GravCap Brewing · Main Bar</b></div>
    <div class="tsw-room"><span>Room</span><i class="tsw-ang l" title="TV 5">5</i><i class="tsw-ang r" title="TV 6">6</i></div>
    ${D.tvs.map(tvCard).join("")}`;
  D.tvs.forEach(paint);
  fit();
  const scenes = document.getElementById("tswScenes");
  if (scenes) {
    const btns = (D.scenes || []).map((s) => `<button type="button" class="btn btn-outline" data-apply-scene="${esc(s.id)}">${esc(s.name)}</button>`).join("");
    scenes.innerHTML = `<div class="tsw-scenes-row"><h2>Scenes</h2><div class="tsw-scene-btns">${btns || `<span class="muted">No scenes yet.</span>`}</div>
      <button type="button" class="btn btn-outline btn-sm" id="tswSaveScene">Save current TVs as a scene</button>
      <a class="btn btn-outline btn-sm" href="/scenes">Edit scenes</a>
      <a class="btn btn-outline btn-sm" href="/music">Music catalog</a></div>
      <p class="muted">A scene sets every TV's screen and music at once. Each TV also has its own Music menu (Off, All, or a genre, plus a speed and Vocals on or off).</p>`;
  }
  document.getElementById("tswUrls").innerHTML = `<h2>TV addresses</h2><p class="muted">Open one on each TV's browser. It never changes; this page decides what it shows. After you turn a TV on, tap the screen once so music and commercials can play.</p><ul>${D.tvs.map((t) => `<li><b>TV ${t.n}</b><a href="${esc(t.url)}" target="_blank" rel="noopener">${esc(t.url)}</a><button type="button" class="btn btn-outline btn-sm" data-copy="${esc(t.url)}">Copy</button></li>`).join("")}</ul>`;
}
function paint(t) {
  const el = map.querySelector(`[data-tv="${t.n}"] .tsw-stage`);
  mountFrame(el, thumbOf(t), labelOf(t));
  const card = map.querySelector(`[data-tv="${t.n}"]`);
  if (card) {
    const pick = card.querySelector("[data-pick]");
    const sub = card.querySelector(".tsw-sub:not(.tsw-cards)");
    const csub = card.querySelector(".tsw-cards");
    const fmt = card.querySelector("[data-format]");
    const cg = card.querySelector("[data-cardgame]");
    const trivia = isTrivia(t.screen);
    const cards = isCards(t.screen);
    if (pick && document.activeElement !== pick) pick.value = trivia ? "trivia" : cards ? "cards" : t.screen;
    if (sub) sub.hidden = !trivia;
    if (csub) csub.hidden = !cards;
    if (fmt && trivia && document.activeElement !== fmt) fmt.value = parts(t.screen).format || "bar";
    if (cg && cards && document.activeElement !== cg) cg.value = t.card_game || (runningBarNight() || {}).game || "";
    const mus = card.querySelector("[data-music]");
    const spd = card.querySelector("[data-speed]");
    const spdWrap = card.querySelector("[data-speed-wrap]");
    const voc = card.querySelector("[data-vocals]");
    const vocWrap = card.querySelector("[data-vocals-wrap]");
    if (mus) {
      mus.disabled = false;
      if (document.activeElement !== mus) {
        if (![...mus.options].some((o) => o.value === (t.music || "off"))) {
          mus.insertAdjacentHTML("beforeend", `<option value="${esc(t.music)}">${esc(t.music)}</option>`);
        }
        setSelectValue(mus, t.music || "off");
      }
    }
    if (spdWrap) spdWrap.hidden = !t.music || t.music === "off";
    if (vocWrap) vocWrap.hidden = !t.music || t.music === "off";
    if (spd) {
      spd.disabled = false;
      if (document.activeElement !== spd) setSelectValue(spd, speedOf(t));
    }
    if (voc) {
      voc.disabled = false;
      if (document.activeElement !== voc) setSelectValue(voc, vocalsOf(t));
    }
    const now = card.querySelector("[data-now]");
    const editing = document.activeElement === mus || document.activeElement === spd;
    if (now && !editing) now.textContent = musicStatus(t);
    const tick = card.querySelector("[data-ticker]");
    if (tick && document.activeElement !== tick) setSelectValue(tick, tickerOf(t));
    const listenBtn = card.querySelector("[data-listen]");
    const wantListen = t.music && t.music !== "off" && tracksOf(t).length;
    if (wantListen && !listenBtn) {
      const musicBox = card.querySelector(".tsw-music");
      if (musicBox) musicBox.insertAdjacentHTML("beforeend", `<button type="button" class="btn btn-outline btn-sm tsw-listen" data-listen="${t.n}" aria-pressed="${listen.n === t.n ? "true" : "false"}">${listen.n === t.n ? "Stop listening" : "Open TV page"}</button>`);
    } else if (listenBtn && !wantListen) {
      if (listen.n === t.n) stopListen();
      listenBtn.remove();
    }
  }
  fit();
}
function fit() {
  layoutFloor();
  map.querySelectorAll(".tsw-stage").forEach((b) => { b.style.setProperty("--k", String(b.clientWidth / 1920)); });
  document.querySelectorAll(".tsw-modal-stage").forEach((b) => { b.style.setProperty("--k", String(b.clientWidth / 1920)); });
}
function layoutFloor() {
  if (!map) return;
  const stacked = window.matchMedia("(max-width: 899px)").matches;
  const bar = map.querySelector(".tsw-bar");
  const title = map.querySelector(".tsw-title");
  const room = map.querySelector(".tsw-room");
  const entries = [...map.querySelectorAll(".tsw-entry")];
  const cards = [...map.querySelectorAll(".tsw-tv")];
  const clear = (el, props) => { if (el) props.forEach((p) => { el.style[p] = ""; }); };
  if (stacked || !cards.length) {
    map.style.height = "";
    cards.forEach((c) => { c.style.top = ""; });
    clear(bar, ["top", "height"]);
    clear(title, ["top", "transform"]);
    clear(room, ["top", "height", "bottom"]);
    entries.forEach((e) => clear(e, ["top"]));
    return;
  }
  const pad = 18, mid = 88, gap = 16;
  const topCards = cards.filter((c) => +c.dataset.tv <= 4);
  const botCards = cards.filter((c) => +c.dataset.tv >= 5);
  const topH = Math.max(0, ...topCards.map((c) => c.offsetHeight));
  const botH = Math.max(0, ...botCards.map((c) => c.offsetHeight));
  if (!topH) return;
  const h = pad + topH + gap + mid + gap + botH + pad;
  if (map.style.height !== `${h}px`) map.style.height = `${h}px`;
  topCards.forEach((c) => { c.style.left = POS[+c.dataset.tv][0] + "%"; c.style.top = pad + "px"; });
  const botTop = pad + topH + gap + mid + gap;
  botCards.forEach((c) => { c.style.left = POS[+c.dataset.tv][0] + "%"; c.style.top = botTop + "px"; });
  if (bar) { bar.style.top = Math.max(8, pad - 10) + "px"; bar.style.height = (topH + 20) + "px"; }
  const midY = pad + topH + gap + mid / 2;
  if (title) { title.style.top = midY + "px"; title.style.transform = "translate(-50%, -50%)"; }
  entries.forEach((e) => { e.style.top = midY + "px"; });
  if (room) {
    const roomTop = Math.max(midY + 24, botTop - 14);
    room.style.top = roomTop + "px";
    room.style.bottom = "auto";
    room.style.height = Math.max(90, h - roomTop) + "px";
  }
}
new ResizeObserver(fit).observe(document.body);

async function saveTrivia(t) {
  const card = map.querySelector(`[data-tv="${t.n}"]`);
  const format = card.querySelector("[data-format]").value;
  if (!format) return;
  try {
    const r = await api("/api/tv/switcher", { method: "PUT", body: { tv: t.n, screen: "trivia", format } });
    t.screen = r.screen; t.name = r.name; t.card_game = null;
    t.thumb = `${D.trivia}/tv?room=bar${format && format !== "bar" ? `&format=${encodeURIComponent(format)}` : ""}&spectate=1`;
    paint(t);
    const extra = r.started && r.started.ok === false ? ` The TV will show that game, but it didn't start: ${r.started.error}` : (r.started && r.started.ok ? " That game is now set (join on a phone to start it, except Quickfire, which runs on its own)." : "");
    toast(`TV ${t.n} is switching to ${r.name}. It changes within a few seconds.${extra}`);
  } catch (e) { toast(e.message); throw e; }
}
async function saveCards(t) {
  const card = map.querySelector(`[data-tv="${t.n}"]`);
  const game = (card.querySelector("[data-cardgame]") || {}).value || (runningBarNight() || {}).game || "";
  if (!game && !runningBarNight()) {
    toast("Pick Hold'em, Euchre, Spades or Rummy, then this TV will open the lobby.");
    return;
  }
  try {
    const r = await api("/api/tv/switcher", { method: "PUT", body: { tv: t.n, screen: "cards", game } });
    t.screen = r.screen; t.name = r.name; t.card_game = r.card_game || game;
    t.thumb = `${D.trivia}/cards/tv?room=bar&spectate=1`;
    if (r.started && r.started.night) {
      D.card_night = { game: r.started.night.game, room: r.started.night.room, booking: r.started.night.booking, title: r.started.night.booking_title || "" };
    }
    const el = map.querySelector(`[data-tv="${t.n}"] .tsw-stage`);
    if (el) delete el.dataset.canon;
    paint(t);
    const extra = r.started && r.started.started ? " The lobby is open — guests scan the QR on the TV. Free play only." : (r.started && r.started.ok ? " This TV is now showing the Card Night that's already running." : "");
    toast(`TV ${t.n} is switching to ${r.name}. It changes within a few seconds.${extra}`);
  } catch (e) { toast(e.message); throw e; }
}
function restorePick(pick, card, prev) {
  pick.value = isTrivia(prev) ? "trivia" : isCards(prev) ? "cards" : prev;
  const sub = card.querySelector(".tsw-sub:not(.tsw-cards)");
  const csub = card.querySelector(".tsw-cards");
  if (sub) sub.hidden = !isTrivia(prev);
  if (csub) csub.hidden = !isCards(prev);
}

document.addEventListener("change", async (ev) => {
  const pick = ev.target.closest("[data-pick]");
  if (pick) {
    const t = D.tvs.find((x) => x.n === +pick.dataset.pick), prev = t.screen;
    const card = pick.closest(".tsw-tv");
    const sub = card.querySelector(".tsw-sub:not(.tsw-cards)");
    const csub = card.querySelector(".tsw-cards");
    if (pick.value === "trivia") {
      if (sub) sub.hidden = false;
      if (csub) csub.hidden = true;
      const p = isTrivia(t.screen) ? parts(t.screen) : { format: "bar" };
      const fmt = card.querySelector("[data-format]");
      fmt.value = p.format || "bar";
      pick.disabled = true;
      try { await saveTrivia(t); } catch { restorePick(pick, card, prev); }
      pick.disabled = false;
      return;
    }
    if (pick.value === "cards") {
      if (sub) sub.hidden = true;
      if (csub) csub.hidden = false;
      const cg = card.querySelector("[data-cardgame]");
      const already = runningBarNight();
      if (cg && already && already.game) cg.value = already.game;
      if (!((cg && cg.value) || already)) {
        toast("Pick Hold'em, Euchre, Spades or Rummy, then this TV will open the lobby.");
        return;
      }
      pick.disabled = true;
      try { await saveCards(t); } catch { restorePick(pick, card, prev); }
      pick.disabled = false;
      return;
    }
    if (sub) sub.hidden = true;
    if (csub) csub.hidden = true;
    pick.disabled = true;
    try {
      const r = await api("/api/tv/switcher", { method: "PUT", body: { tv: t.n, screen: pick.value } });
      t.screen = r.screen; t.name = r.name; t.card_game = null;
      t.thumb = (D.screens.find((s) => s.id === r.screen) || {}).thumb;
      const el = map.querySelector(`[data-tv="${t.n}"] .tsw-stage`);
      if (el) delete el.dataset.canon;
      paint(t);
      toast(`TV ${t.n} is switching to ${r.name}. It changes within a few seconds.`);
    } catch (e) { restorePick(pick, card, prev); toast(e.message); }
    pick.disabled = false;
    return;
  }
  const fmtSel = ev.target.closest("[data-format]");
  if (fmtSel) {
    const t = D.tvs.find((x) => x.n === +fmtSel.dataset.format);
    try { await saveTrivia(t); } catch { /* toast already shown */ }
    return;
  }
  const cgSel = ev.target.closest("[data-cardgame]");
  if (cgSel) {
    const t = D.tvs.find((x) => x.n === +cgSel.dataset.cardgame);
    try { await saveCards(t); } catch { /* toast already shown */ }
    return;
  }
  const mus = ev.target.closest("[data-music]");
  const spd = ev.target.closest("[data-speed]");
  const voc = ev.target.closest("[data-vocals]");
  if (mus || spd || voc) {
    const n = +(mus ? mus.dataset.music : spd ? spd.dataset.speed : voc.dataset.vocals);
    const t = D.tvs.find((x) => x.n === n);
    if (!t) return;
    const prev = { music: t.music, speed: speedOf(t), vocals: vocalsOf(t) };
    // Read all three from the page so a change made while an earlier save was still running is not lost.
    const dMus = map.querySelector(`[data-music="${t.n}"]`), dSpd = map.querySelector(`[data-speed="${t.n}"]`), dVoc = map.querySelector(`[data-vocals="${t.n}"]`);
    const music = dMus ? dMus.value : (t.music || "off");
    const speed = music === "off" ? "any" : (dSpd ? dSpd.value : speedOf(t));
    const vocals = music === "off" ? "on" : (dVoc ? dVoc.value : vocalsOf(t));
    // A change that lands while a save is running is queued and sent right after (never dropped).
    if (saving.has("music-" + t.n)) { pendingAudio.set(t.n, { music, speed, vocals }); return; }
    // Ignore a no-op or a re-fired change (Safari can emit change when we set select.value in paint()).
    if (audioChoiceEqual(t, { music, speed, vocals })) return;
    saving.add("music-" + t.n);
    if (mus) mus.dataset.saving = "1";
    if (spd) spd.dataset.saving = "1";
    if (voc) voc.dataset.saving = "1";
    try {
      const r = await api("/api/tv/audio", { method: "PUT", body: { tv: t.n, music, speed, vocals } });
      applyAudio(t, r);
      if (!r.tracks) {
        try {
          const pl = await (await fetch(`/api/public/tv-music/${t.n}`, { cache: "no-store" })).json();
          t.tracks = pl.tracks || [];
        } catch { t.tracks = t.tracks || []; }
      }
      if (listen.n === t.n) stopListen();
      paint(t);
      const label = musicLabel(t);
      toast(t.music === "off" ? `Music is off on TV ${t.n}.` : (tracksOf(t).length ? `TV ${t.n} will play ${label}, shuffled. Open TV page to hear it on this computer, then click once to start the sound.` : `${label} is selected on TV ${t.n}, but there are no songs in that list yet.`));
    } catch (e) {
      const liveMus = map.querySelector(`[data-music="${t.n}"]`);
      const liveSpd = map.querySelector(`[data-speed="${t.n}"]`);
      const liveVoc = map.querySelector(`[data-vocals="${t.n}"]`);
      if (liveMus) setSelectValue(liveMus, prev.music || "off");
      if (liveSpd) setSelectValue(liveSpd, prev.speed || "any");
      if (liveVoc) setSelectValue(liveVoc, prev.vocals || "on");
      toast(e.message);
    } finally {
      saving.delete("music-" + t.n);
      const liveMus = map.querySelector(`[data-music="${t.n}"]`);
      const liveSpd = map.querySelector(`[data-speed="${t.n}"]`);
      const liveVoc = map.querySelector(`[data-vocals="${t.n}"]`);
      if (liveMus) { liveMus.disabled = false; delete liveMus.dataset.saving; }
      if (liveSpd) { liveSpd.disabled = false; delete liveSpd.dataset.saving; }
      if (liveVoc) { liveVoc.disabled = false; delete liveVoc.dataset.saving; }
      const queued = pendingAudio.get(t.n);
      if (queued) {
        pendingAudio.delete(t.n);
        // paint() put the saved values back on the selects; restore what the user picked meanwhile and send it.
        if (liveMus) setSelectValue(liveMus, queued.music);
        if (liveSpd) setSelectValue(liveSpd, queued.speed);
        if (liveVoc) setSelectValue(liveVoc, queued.vocals);
        const again = liveMus || liveSpd || liveVoc;
        if (again) setTimeout(() => again.dispatchEvent(new Event("change", { bubbles: true })), 0);
      }
    }
    return;
  }
  const tick = ev.target.closest("[data-ticker]");
  if (tick) {
    const t = D.tvs.find((x) => x.n === +tick.dataset.ticker);
    if (!t) return;
    const prev = tickerOf(t);
    saving.add("ticker-" + t.n);
    tick.disabled = true;
    try {
      const r = await api("/api/tv/ticker", { method: "PUT", body: { tv: t.n, source: tick.value } });
      t.ticker = r.source;
      toast(`TV ${t.n} ticker is now ${r.label || tickerLabel(t)}.`);
    } catch (e) {
      tick.value = prev;
      toast(e.message);
    } finally {
      saving.delete("ticker-" + t.n);
      tick.disabled = false;
    }
  }
});
document.addEventListener("click", (ev) => {
  const w = ev.target.closest("[data-watch]");
  if (w) {
    const t = D.tvs.find((x) => x.n === +w.dataset.watch);
    if (t) openModal(t);
    return;
  }
  if (ev.target.id === "tswModalSnd" || ev.target.closest("#tswModalSnd")) {
    if (watch.n) setModalSound(!watch.sound);
    return;
  }
  if (ev.target.id === "tswModalFs" || ev.target.closest("#tswModalFs")) {
    if (isFs()) exitFs(); else enterFs();
    return;
  }
  if (ev.target.id === "tswModalX" || ev.target.id === "tswModal") { closeModal(); return; }
  const c = ev.target.closest("[data-copy]");
  if (c) navigator.clipboard?.writeText(c.dataset.copy).then(() => toast("Copied."), () => toast("Copy failed."));
  const hear = ev.target.closest("[data-listen]");
  if (hear) { toggleListen(+hear.dataset.listen); return; }
  const apply = ev.target.closest("[data-apply-scene]");
  if (apply) {
    const s = (D.scenes || []).find((x) => x.id === apply.dataset.applyScene);
    if (!s) return;
    if (!confirm(`Apply “${s.name}” to all six TVs now?`)) return;
    api(`/api/tv/scenes/${s.id}/apply`, { method: "POST", body: {} }).then(async (r) => {
      toast(`${r.name || s.name} is on. The TVs will update within a few seconds.`);
      await syncFromServer(true);
    }).catch((e) => toast(e.message));
    return;
  }
  if (ev.target.id === "tswSaveScene") {
    const name = prompt("Name this scene", "");
    if (!name) return;
    api("/api/tv/scenes", { method: "POST", body: { name, from_current: true } }).then((r) => {
      toast("Scene saved.");
      if (r.scene) { D.scenes = [...(D.scenes || []).filter((x) => x.id !== r.scene.id), r.scene].sort((a, b) => a.name.localeCompare(b.name)); render(); }
    }).catch((e) => toast(e.message));
  }
});
["fullscreenchange", "webkitfullscreenchange"].forEach((ev) => {
  document.addEventListener(ev, () => {
    if (!fsElement()) markFsExit();
    if (!fsElement() && isCssFs()) exitCssFs();
    paintFs();
  });
});
addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (isFs() || fsJustExited) { e.preventDefault(); if (isFs()) exitFs(); return; }
  if (document.getElementById("tswModal") && !document.getElementById("tswModal").hidden) closeModal();
});
addEventListener("message", (e) => {
  if (!watch.n || !e.data || e.data.gravcap !== "tv-sound-state") return;
  const f = modalFrame();
  if (!f || e.source !== f.contentWindow) return;
  if (e.data.state === "blocked") { watch.blocked = true; paintModalSound(); }
  else if (e.data.state === "on") { watch.blocked = false; paintModalSound(); }
  else if (e.data.state === "off" && watch.sound) postModalSound(true);
});
window.__switcherListen = () => ({
  n: listen.n, paused: listen.audio.paused, muted: listen.audio.muted,
  src: listen.audio.currentSrc || listen.audio.src || "", title: listen.title,
  ready: listen.audio.readyState, modal: { n: watch.n, sound: watch.sound, blocked: watch.blocked },
  fs: { on: isFs(), css: isCssFs(), native: !!fsElement() }
});

async function syncFromServer(force) {
  if (!D || saving.size || map.querySelector("[data-pick]:disabled, [data-format]:disabled, [data-cardgame]:disabled")) return;
  try {
    const [d, audio, sc, ticker] = await Promise.all([
      api("/api/tv/switcher"),
      api("/api/tv/audio").catch(() => null),
      api("/api/tv/scenes").catch(() => null),
      api("/api/tv/ticker").catch(() => null)
    ]);
    D.screens = d.screens; D.formats = d.formats; D.trivia = d.trivia; D.card_games = d.card_games; D.card_night = d.card_night || null;
    if (ticker) {
      D.tickerSources = ticker.sources || D.tickerSources || [];
      for (const row of ticker.tvs || []) {
        const t = D.tvs.find((x) => x.n === row.n);
        if (t) t.ticker = row.source;
      }
    }
    if (audio) {
      D.genres = audio.genres || D.genres || [];
      paintCrossfade(audio);
      for (const m of audio.tvs || []) {
        const t = D.tvs.find((x) => x.n === m.n);
        if (t) applyAudio(t, m);
      }
    }
    if (sc && Array.isArray(sc.scenes)) {
      const before = JSON.stringify((D.scenes || []).map((s) => s.id + s.name));
      D.scenes = sc.scenes;
      const after = JSON.stringify(D.scenes.map((s) => s.id + s.name));
      if (before !== after) {
        const box = document.getElementById("tswScenes");
        if (box) {
          const btns = D.scenes.map((s) => `<button type="button" class="btn btn-outline" data-apply-scene="${esc(s.id)}">${esc(s.name)}</button>`).join("");
          const row = box.querySelector(".tsw-scene-btns");
          if (row) row.innerHTML = btns || `<span class="muted">No scenes yet.</span>`;
        }
      }
    }
    for (const nxt of d.tvs) {
      const t = D.tvs.find((x) => x.n === nxt.n);
      if (!t) continue;
      const same = t.screen === nxt.screen && canonicalFrameUrl(t.thumb) === canonicalFrameUrl(nxt.thumb);
      t.screen = nxt.screen; t.name = nxt.name; t.thumb = nxt.thumb; t.url = nxt.url; t.card_game = nxt.card_game || null;
      if (!same || force) paint(t);
      else {
        // Keep music/speed controls in sync without remounting the preview.
        const mus = map.querySelector(`[data-tv="${t.n}"] [data-music]`);
        const spd = map.querySelector(`[data-tv="${t.n}"] [data-speed]`);
        const spdWrap = map.querySelector(`[data-tv="${t.n}"] [data-speed-wrap]`);
        const voc = map.querySelector(`[data-tv="${t.n}"] [data-vocals]`);
        const vocWrap = map.querySelector(`[data-tv="${t.n}"] [data-vocals-wrap]`);
        if (mus && document.activeElement !== mus) setSelectValue(mus, t.music || "off");
        if (spdWrap) spdWrap.hidden = !t.music || t.music === "off";
        if (vocWrap) vocWrap.hidden = !t.music || t.music === "off";
        if (spd && document.activeElement !== spd) setSelectValue(spd, speedOf(t));
        if (voc && document.activeElement !== voc) setSelectValue(voc, vocalsOf(t));
        const tick = map.querySelector(`[data-tv="${t.n}"] [data-ticker]`);
        if (tick && document.activeElement !== tick) setSelectValue(tick, tickerOf(t));
        const now = map.querySelector(`[data-tv="${t.n}"] [data-now]`);
        if (now && document.activeElement !== mus && document.activeElement !== spd && document.activeElement !== voc) now.textContent = musicStatus(t);
      }
    }
  } catch { /* leave the current previews up */ }
}

document.getElementById("tswCrossfadeBox")?.addEventListener("change", async (ev) => {
  if (ev.target.id === "tswCrossfade" || ev.target.id === "tswFadeSeconds") {
    try { await saveCrossfade(); } catch (e) { toast(e.message); }
  }
});

Promise.all([api("/api/tv/switcher"), api("/api/tv/audio").catch(() => ({ tvs: [], genres: [] })), api("/api/tv/scenes").catch(() => ({ scenes: [] })), api("/api/tv/ticker").catch(() => ({ sources: [], tvs: [] }))]).then(([d, audio, sc, ticker]) => {
  D = d;
  D.genres = audio.genres || [];
  D.scenes = sc.scenes || [];
  D.tickerSources = ticker.sources || [];
  paintCrossfade(audio);
  for (const m of audio.tvs || []) {
    const t = D.tvs.find((x) => x.n === m.n);
    if (t) applyAudio(t, { ...m, tracks: m.tracks || [] });
  }
  for (const row of ticker.tvs || []) {
    const t = D.tvs.find((x) => x.n === row.n);
    if (t) t.ticker = row.source;
  }
  render();
  setInterval(syncFromServer, 2000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) syncFromServer(); });
  addEventListener("pageshow", () => syncFromServer());
  addEventListener("focus", () => syncFromServer());
}).catch((e) => { map.innerHTML = `<p class="ev-err" style="padding:16px">${esc(e.message)}</p>`; });
