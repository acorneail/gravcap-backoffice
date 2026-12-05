// How-to video card + owner replace dialog (YouTube or upload). Uploads go through
// the same /api/prep/videos path the Prep recipes editor uses.
import { api, esc, toast } from "../common.js";
import { openVideo, ytThumb, videoCaption, fmtDur, PLAY_ICON } from "./step-video.js";

export function howtoCardHtml(video, { editable = false, defaultVideo = null, heading = "How-to video" } = {}) {
  const v = video;
  const isDefault = !!(v && (v.is_default || v.kind === "asset" || (defaultVideo && ((v.youtube_id && v.youtube_id === defaultVideo.youtube_id) || (v.asset_key && v.asset_key === defaultVideo.asset_key)))));
  const badge = !v ? `<span class="pill pill-neutral">No video</span>`
    : v.kind === "upload" ? `<span class="pill pill-ok">Your clip</span>`
    : isDefault ? `<span class="pill pill-warn">Default</span>`
    : v.kind === "youtube" ? `<span class="pill pill-forest">YouTube, your pick</span>`
    : `<span class="pill pill-ok">Video</span>`;
  const thumb = !v ? `<div class="pa-thumb is-empty">No video</div>`
    : v.kind === "youtube" ? `<button type="button" class="pa-thumb" data-howto-play aria-label="Play ${esc(v.title)}"><img src="${esc(ytThumb(v.youtube_id))}" alt="" loading="lazy" /><span class="pa-thumb-play">${PLAY_ICON}</span></button>`
    : `<button type="button" class="pa-thumb is-clip" data-howto-play aria-label="Play ${esc(v.title)}"><span>${isDefault ? "Default" : "Clip"}${v.duration_s ? " " + fmtDur(v.duration_s) : ""}</span><span class="pa-thumb-play">${PLAY_ICON}</span></button>`;
  const actions = [
    v ? `<button class="btn btn-outline btn-sm" type="button" data-howto-play>Play</button>` : "",
    editable ? `<button class="btn btn-forest btn-sm" type="button" data-howto-replace>${v ? "Replace" : "Add video"}</button>` : "",
    editable && v ? `<button class="btn btn-danger btn-sm" type="button" data-howto-remove>Remove</button>` : "",
    editable && defaultVideo && !isDefault ? `<button class="btn-link pa-restore" type="button" data-howto-default>Use the default video</button>` : ""
  ].filter(Boolean).join("");
  return `<section class="pa-video ck-howto" data-howto>
    ${thumb}
    <div class="pa-video-info">
      <div class="pa-video-kicker">${esc(heading)} ${badge}</div>
      ${v ? `<div class="pa-video-title">${esc(v.title)}</div><div class="pa-video-cap">${esc(videoCaption(v))}</div>` : `<div class="pa-video-cap">${editable ? "Add a how-to video for this recipe." : "No how-to video for this recipe yet."}</div>`}
      <div class="pa-video-actions">${actions}</div>
    </div>
  </section>`;
}

export function bindHowto(root, { srcFor, label = "", theme = "light", editable = false, getVideo, getDefault, onReplace, onRemove, onDefault } = {}) {
  const play = () => {
    const v = getVideo();
    if (!v) return;
    openVideo(v, { srcFor, stepLabel: label, theme });
  };
  root.querySelectorAll("[data-howto-play]").forEach((b) => b.addEventListener("click", play));
  if (!editable) return;
  root.querySelector("[data-howto-replace]")?.addEventListener("click", () => replaceDialog({ label, getVideo, onReplace }));
  root.querySelector("[data-howto-remove]")?.addEventListener("click", async () => {
    if (!confirm("Remove the how-to video from this recipe? The play button won't show until you add one.")) return;
    try { await onRemove(); toast("Video removed."); } catch (e) { toast(e.message); }
  });
  root.querySelector("[data-howto-default]")?.addEventListener("click", async () => {
    try { await onDefault(); toast("Default video restored."); } catch (e) { toast(e.message); }
  });
}

function probeDuration(file) {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    const url = URL.createObjectURL(file);
    const done = (d) => { URL.revokeObjectURL(url); resolve(Number.isFinite(d) ? Math.round(d * 10) / 10 : null); };
    v.preload = "metadata"; v.muted = true;
    v.onloadedmetadata = () => done(v.duration);
    v.onerror = () => done(null);
    setTimeout(() => done(null), 8000);
    v.src = url;
  });
}

export async function uploadClip(file, type, duration, title, progress) {
  const start = await api("/api/prep/videos", { method: "POST", body: { mime: type, size: file.size, title: title || file.name.replace(/\.[^.]+$/, ""), duration_s: duration } });
  for (let n = 0; n < start.chunks; n++) {
    const part = file.slice(n * start.chunk_size, Math.min(file.size, (n + 1) * start.chunk_size));
    let ok = false, last = null;
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      const r = await fetch(`/api/prep/videos/${start.id}/chunks/${n}`, { method: "PUT", credentials: "same-origin", headers: { "content-type": "application/octet-stream" }, body: part });
      if (r.ok) ok = true; else { last = (await r.json().catch(() => ({}))).error || `Upload failed (${r.status})`; if (r.status < 500) break; }
    }
    if (!ok) throw new Error(last || "Upload failed. Try again.");
    progress((n + 1) / start.chunks, `Uploading… ${Math.round(((n + 1) / start.chunks) * 100)}%`);
  }
  progress(1, "Finishing…");
  return api(`/api/prep/videos/${start.id}/finish`, { method: "POST", body: {} });
}

export function replaceDialog({ label, getVideo, onReplace, uploadHint = "An MP4 or MOV of the dish being made. A few minutes is plenty." }) {
  const v = getVideo && getVideo();
  const dlg = document.createElement("div");
  dlg.className = "pa-modal";
  dlg.innerHTML = `
    <div class="pa-modal-box" role="dialog" aria-modal="true" aria-labelledby="paRepTitle">
      <div class="pa-modal-head"><h3 id="paRepTitle">${v ? "Replace" : "Add"} the how-to video${label ? ` for ${esc(label)}` : ""}</h3><button type="button" class="btn-link" data-x>Close</button></div>
      <div class="pa-tabs" role="tablist">
        <button type="button" role="tab" class="pa-tab active" data-tab="upload" aria-selected="true">Upload your clip</button>
        <button type="button" role="tab" class="pa-tab" data-tab="youtube" aria-selected="false">YouTube link</button>
      </div>
      <div class="pa-pane" data-pane="upload">
        <p class="muted">${esc(uploadHint)}</p>
        <label class="pa-file"><input type="file" accept="video/mp4,video/quicktime,.mp4,.mov" data-file /><span>Choose a video</span></label>
        <label class="pa-f"><span>Title</span><input class="input-control" data-vtitle maxlength="160" placeholder="e.g. How we plate the burger" /></label>
        <div class="pa-progress" hidden><div class="pa-bar"><i></i></div><span data-ptext></span></div>
        <div class="pa-modal-actions"><button class="btn btn-primary" type="button" data-upload disabled>Upload and use it</button></div>
      </div>
      <div class="pa-pane" data-pane="youtube" hidden>
        <label class="pa-f"><span>YouTube link</span><input class="input-control" data-yurl placeholder="https://www.youtube.com/watch?v=… or youtu.be/…" /></label>
        <div class="pa-grid2">
          <label class="pa-f"><span>Start at (seconds, optional)</span><input class="input-control" type="number" min="0" data-ystart /></label>
          <label class="pa-f"><span>Stop at (seconds, optional)</span><input class="input-control" type="number" min="0" data-yend /></label>
        </div>
        <div class="pa-ycheck" data-yresult></div>
        <div class="pa-modal-actions"><button class="btn btn-outline" type="button" data-ycheck>Check link</button><button class="btn btn-primary" type="button" data-yuse disabled>Use this video</button></div>
      </div>
    </div>`;
  document.body.appendChild(dlg);
  let picked = null, ytChecked = null, busy = false;
  const close = () => { if (!busy) dlg.remove(); };
  const q = (s) => dlg.querySelector(s);
  dlg.addEventListener("click", async (e) => {
    if (e.target === dlg || e.target.closest("[data-x]")) return close();
    const tab = e.target.closest("[data-tab]");
    if (tab) {
      dlg.querySelectorAll("[data-tab]").forEach((b) => { b.classList.toggle("active", b === tab); b.setAttribute("aria-selected", b === tab); });
      dlg.querySelectorAll("[data-pane]").forEach((p) => (p.hidden = p.dataset.pane !== tab.dataset.tab));
    }
    if (e.target.closest("[data-ycheck]")) {
      const res = q("[data-yresult]");
      res.innerHTML = `<span class="muted">Checking with YouTube…</span>`;
      try {
        ytChecked = await api("/api/prep/videos/youtube", { method: "POST", body: { url: q("[data-yurl]").value, start: q("[data-ystart]").value || null, end: q("[data-yend]").value || null } });
        res.innerHTML = `<img src="${esc(ytThumb(ytChecked.youtube_id))}" alt="" /><div><b>${esc(ytChecked.title)}</b><span>${esc(ytChecked.channel || "")}</span></div>`;
        q("[data-yuse]").disabled = false;
      } catch (err) { ytChecked = null; q("[data-yuse]").disabled = true; res.innerHTML = `<span class="pa-err">${esc(err.message)}</span>`; }
    }
    if (e.target.closest("[data-yuse]") && ytChecked) {
      try { await onReplace(ytChecked); dlg.remove(); toast("Video saved."); } catch (err) { toast(err.message); }
    }
    if (e.target.closest("[data-upload]") && picked) {
      busy = true;
      try {
        const clip = await uploadClip(picked.file, picked.type, picked.duration, q("[data-vtitle]").value.trim(), (p, msg) => { q(".pa-progress").hidden = false; q(".pa-bar i").style.width = `${Math.round(p * 100)}%`; q("[data-ptext]").textContent = msg; });
        await onReplace(clip);
        busy = false; dlg.remove(); toast("Clip uploaded and saved.");
      } catch (err) { busy = false; q("[data-ptext]").textContent = err.message; q(".pa-progress").classList.add("is-error"); }
    }
  });
  q("[data-yurl]").addEventListener("input", () => { ytChecked = null; q("[data-yuse]").disabled = true; });
  q("[data-file]").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    picked = null; q("[data-upload]").disabled = true;
    if (!f) return;
    const type = f.type || (/\.mov$/i.test(f.name) ? "video/quicktime" : /\.mp4$/i.test(f.name) ? "video/mp4" : "");
    if (!["video/mp4", "video/quicktime"].includes(type)) { toast("Pick an MP4 or MOV video."); return; }
    const duration = await probeDuration(f);
    picked = { file: f, type, duration };
    q(".pa-file span").textContent = `${f.name} · ${(f.size / 1048576).toFixed(1)} MB${duration ? " · " + fmtDur(duration) : ""}`;
    if (!q("[data-vtitle]").value) q("[data-vtitle]").value = (label || "How-to video").slice(0, 80);
    q("[data-upload]").disabled = false;
  });
}
