// Plays a prep step's how-to video in a full-screen sheet. Used by the Prep Station (play only) and by the owner's
// Prep Recipes editor (preview). Opens from a tap, so the clip autoplays with sound. If the browser still blocks
// unmuted play, it starts muted and shows a "Tap for sound" button. YouTube plays through youtube-nocookie.com,
// inline, from the step's start time. Uploaded clips stream from the app with Range requests.
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function ytThumb(id) { return `https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg`; }

export function ytEmbedUrl(v) {
  const p = new URLSearchParams({ autoplay: "1", mute: "0", playsinline: "1", rel: "0", modestbranding: "1", iv_load_policy: "3", enablejsapi: "1" });
  if (typeof location !== "undefined" && location.origin && location.origin !== "null") p.set("origin", location.origin);
  if (v.start) p.set("start", String(v.start));
  if (v.end) p.set("end", String(v.end));
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.youtube_id)}?${p}`;
}

export const PLAY_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" width="22" height="22"><circle cx="12" cy="12" r="11" fill="currentColor" opacity=".18"/><path d="M10 8l6 4-6 4z" fill="currentColor"/></svg>`;

export function fmtDur(s) { if (!s && s !== 0) return ""; const m = Math.floor(s / 60), r = Math.round(s % 60); return `${m}:${String(r).padStart(2, "0")}`; }

/** Small caption for a video: "YouTube · Gordon Ramsay" or "Gravcap clip · 0:24". */
export function videoCaption(v) {
  if (!v) return "";
  if (v.kind === "youtube") return `YouTube${v.channel ? " · " + v.channel : ""}`;
  if (v.kind === "asset" || v.is_default) return `GravCap default${v.duration_s ? " · " + fmtDur(v.duration_s) : ""}`;
  return `Gravcap clip${v.duration_s ? " · " + fmtDur(v.duration_s) : ""}`;
}

function addTapForSound(wrap, unmute) {
  const media = wrap.querySelector(".sv-media");
  if (!media || media.querySelector(".sv-sound")) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "sv-sound";
  btn.setAttribute("aria-label", "Tap for sound");
  btn.innerHTML = "<span>Tap for sound</span>";
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    btn.remove();
    unmute();
  });
  media.appendChild(btn);
}

function playUnmuted(video, wrap) {
  video.muted = false;
  video.removeAttribute("muted");
  const go = video.play();
  if (go && typeof go.then === "function") {
    go.catch(() => {
      video.muted = true;
      const mutedPlay = video.play();
      const show = () => addTapForSound(wrap, () => {
        video.muted = false;
        video.removeAttribute("muted");
        video.play().catch(() => {});
      });
      if (mutedPlay && typeof mutedPlay.then === "function") mutedPlay.then(show, show);
      else show();
    });
  }
}

function armYouTubeSound(iframe, wrap) {
  const target = iframe.contentWindow;
  const send = (func) => {
    try { target.postMessage(JSON.stringify({ event: "command", func, args: [] }), "*"); } catch { /* ignore */ }
  };
  const unmute = () => { send("unMute"); send("playVideo"); };
  const onMsg = (e) => {
    if (e.source !== target) return;
    let data = e.data;
    if (typeof data === "string") { try { data = JSON.parse(data); } catch { return; } }
    if (!data || typeof data !== "object") return;
    const info = data.info && typeof data.info === "object" ? data.info : {};
    if (data.event === "onReady") unmute();
    if (info.muted === true) addTapForSound(wrap, unmute);
  };
  window.addEventListener("message", onMsg);
  const listen = () => {
    try { target.postMessage(JSON.stringify({ event: "listening", id: "sv-player" }), "*"); } catch { /* ignore */ }
  };
  iframe.addEventListener("load", listen);
  listen();
  return () => window.removeEventListener("message", onMsg);
}

/**
 * openVideo(video, { srcFor, stepLabel, theme }) — srcFor(video) gives the URL of an uploaded clip
 * (each screen has its own play-only route). Returns a close() function.
 */
export function openVideo(v, { srcFor = (x) => `/api/pstation/videos/${x.video_id}`, stepLabel = "", theme = "dark" } = {}) {
  if (!v) return () => {};
  const wrap = document.createElement("div");
  wrap.className = `sv-sheet sv-${theme}`;
  wrap.setAttribute("role", "dialog");
  wrap.setAttribute("aria-modal", "true");
  wrap.setAttribute("aria-label", "How-to video");
  const media = v.kind === "youtube"
    ? `<iframe class="sv-frame" src="${esc(ytEmbedUrl(v))}" title="${esc(v.title)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`
    : `<video class="sv-frame" src="${esc(srcFor(v))}" controls autoplay playsinline preload="auto"></video>`;
  wrap.innerHTML = `
    <div class="sv-box">
      <div class="sv-head">
        <div class="sv-titles">${stepLabel ? `<small>${esc(stepLabel)}</small>` : ""}<strong>${esc(v.title || "How-to video")}</strong><span>${esc(videoCaption(v))}</span></div>
        <button type="button" class="sv-close" aria-label="Close video">Close</button>
      </div>
      <div class="sv-media">${media}</div>
    </div>`;
  let stopYt;
  const close = () => { if (stopYt) stopYt(); wrap.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  wrap.addEventListener("click", (e) => { if (e.target === wrap || e.target.closest(".sv-close")) close(); });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(wrap);
  const video = wrap.querySelector("video");
  if (video) playUnmuted(video, wrap);
  const iframe = wrap.querySelector("iframe");
  if (iframe) stopYt = armYouTubeSound(iframe, wrap);
  wrap.querySelector(".sv-close").focus();
  return close;
}
