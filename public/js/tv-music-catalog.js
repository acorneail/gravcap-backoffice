import { api, esc, toast } from "./common.js";
import { createStemsUpload } from "./music-stems-upload.js";

const main = document.getElementById("musMain");
let tracks = [], genres = [], storage = "d1", filter = "all", q = "", playing = null, audio = new Audio(), uploadSpeed = "moderate";
audio.preload = "auto";

const fmtDur = (ms) => {
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const fmtSize = (n) => (n > 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const SPEEDS = [["slow", "Slow"], ["moderate", "Moderate"], ["upbeat", "Upbeat"]];
const speedOf = (t) => {
  const v = String((t && t.speed) || "moderate").toLowerCase();
  return SPEEDS.some(([id]) => id === v) ? v : "moderate";
};
const speedSelect = (t) => {
  const v = speedOf(t);
  return `<select data-field="speed" aria-label="Speed">${SPEEDS.map(([id, name]) => `<option value="${id}"${id === v ? " selected" : ""}>${name}</option>`).join("")}</select>`;
};

const stems = createStemsUpload({
  mountId: "musStage",
  getTracks: () => tracks,
  getSpeed: () => uploadSpeed,
  immediateUpload: upload,
  reload: () => load(),
  toast
});

function visible() {
  return tracks.filter((t) => {
    if (filter === "on" && !t.enabled) return false;
    if (filter === "off" && t.enabled) return false;
    if (filter !== "all" && filter !== "on" && filter !== "off" && (t.genre || "").toLowerCase() !== filter.toLowerCase()) return false;
    if (q) {
      const hay = `${t.title} ${t.artist} ${t.genre} ${t.speed} ${t.original_name}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function render() {
  const list = visible();
  const genreBtns = ["all", "on", ...genres, "off"].map((g) => {
    const label = g === "all" ? "All" : g === "on" ? "On" : g === "off" ? "Turned off" : g;
    return `<button type="button" data-filter="${esc(g)}" class="${filter === g ? "on" : ""}">${esc(label)}</button>`;
  }).join("");
  const rows = list.map((t) => `<tr class="${t.enabled ? "" : "off"}" data-id="${t.id}">
    <td><button type="button" class="mus-play" data-play="${t.id}" aria-label="Preview ${esc(t.title)}" aria-pressed="${playing === t.id ? "true" : "false"}">${playing === t.id ? "❚❚" : "▶"}</button></td>
    <td class="mus-title-cell"><input type="text" data-field="title" value="${esc(t.title)}" aria-label="Title">
      <div class="mus-inst mus-inst-under">${t.has_instrumental ? `<span class="mus-inst-ok">Ready</span>
      <button type="button" class="mus-play" data-play-inst="${t.id}" aria-label="Preview backing track for ${esc(t.title)}" aria-pressed="${playing === "inst:"+t.id ? "true" : "false"}">${playing === "inst:"+t.id ? "❚❚" : "▶"}</button>
      <button type="button" class="btn btn-outline btn-sm" data-inst="${t.id}">Replace</button>
      <button type="button" class="btn btn-outline btn-sm" data-inst-del="${t.id}">Remove</button>` : `<span class="mus-inst-none">None</span>
      <button type="button" class="btn btn-outline btn-sm" data-inst="${t.id}">Add backing</button>`}
      <input type="file" accept="audio/mpeg,.mp3" data-inst-file="${t.id}" hidden></div></td>
    <td class="hide-sm"><input type="text" data-field="artist" value="${esc(t.artist || "")}" placeholder="Artist" aria-label="Artist" list="musArtists"></td>
    <td><input type="text" data-field="genre" value="${esc(t.genre || "")}" placeholder="Genre" aria-label="Genre" list="musGenres">${t.needs_genre || !t.genre ? `<div class="mus-warn">Add a genre</div>` : ""}</td>
    <td>${speedSelect(t)}</td>
    <td class="mus-inst mus-inst-col">${t.has_instrumental ? `<span class="mus-inst-ok">Ready</span>
      <button type="button" class="mus-play" data-play-inst="${t.id}" aria-label="Preview backing track for ${esc(t.title)}" aria-pressed="${playing === "inst:"+t.id ? "true" : "false"}">${playing === "inst:"+t.id ? "❚❚" : "▶"}</button>
      <button type="button" class="btn btn-outline btn-sm" data-inst="${t.id}">Replace</button>
      <button type="button" class="btn btn-outline btn-sm" data-inst-del="${t.id}">Remove</button>` : `<span class="mus-inst-none">None</span>
      <button type="button" class="btn btn-outline btn-sm" data-inst="${t.id}">Add backing</button>`}
      <input type="file" accept="audio/mpeg,.mp3" data-inst-file="${t.id}" hidden></td>
    <td class="mus-dur hide-sm">${fmtDur(t.duration_ms)}</td>
    <td class="mus-size hide-sm">${fmtSize(t.size_bytes)}</td>
    <td><label><input type="checkbox" data-field="enabled" ${t.enabled ? "checked" : ""}> On</label></td>
    <td><button type="button" class="btn btn-outline btn-sm" data-del="${t.id}">Delete</button></td>
  </tr>`).join("");
  main.innerHTML = `
    <section class="mus-card">
      <h2>Upload songs</h2>
      <div class="mus-drops">
        <label class="mus-drop" id="musDrop"><b>Songs (MP3)</b><span>Drop MP3 files here, or click to choose. Several at once is fine. Tags from Suno are read automatically.</span>
          <input id="musFiles" type="file" accept="audio/mpeg,.mp3" multiple></label>
        <label class="mus-drop mus-drop-zip" id="musDropZip"><b>Stems zip (backing track)</b><span>Drop the Suno stems zip here. We find the backing track and match it to its song. You check the match before anything saves.</span>
          <input id="musZips" type="file" accept=".zip,application/zip,application/x-zip-compressed" multiple></label>
      </div>
      <div class="mus-tools" style="margin-top:10px"><label class="mus-field-label">Speed for new songs in this upload
        <select id="musSpeed" class="mus-field" aria-label="Speed for uploaded songs">
          ${SPEEDS.map(([id, name]) => `<option value="${id}"${id === uploadSpeed ? " selected" : ""}>${name}</option>`).join("")}
        </select></label></div>
      <div id="musStage"></div>
      <p class="mus-storage" id="musStorage">${storage === "r2" ? "Files are stored in Cloudflare R2." : "Files are stored in the app database until Cloudflare R2 is turned on for this account. That's fine for now; we'll move them when R2 is available."}</p>
    </section>
    <section class="mus-card">
      <h2>Catalog <small class="muted">${tracks.length} song${tracks.length === 1 ? "" : "s"}</small></h2>
      <div class="mus-tools"><input type="search" id="musQ" placeholder="Search title, artist, genre" value="${esc(q)}">
        <div class="mus-filters">${genreBtns}</div></div>
      ${list.length ? `<div class="mus-table-wrap"><table class="mus-table"><thead><tr><th></th><th>Title</th><th class="hide-sm">Artist</th><th>Genre</th><th>Speed</th><th class="mus-inst-col">Backing track</th><th class="hide-sm">Length</th><th class="hide-sm">Size</th><th>On</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="mus-empty">${tracks.length ? "No songs match that filter." : "No songs yet. Upload an MP3 to get started."}</p>`}
      <datalist id="musGenres">${genres.map((g) => `<option value="${esc(g)}">`).join("")}</datalist>
    </section>`;
  stems.render();
}

function paintCrossfade(d) {
  const on = d && d.crossfade === false ? "off" : "on";
  const sec = String([3, 4, 5, 6, 7, 8].includes(+d?.fade_seconds) ? +d.fade_seconds : 5);
  const sel = document.getElementById("musCrossfade");
  const fade = document.getElementById("musFadeSeconds");
  const wrap = document.getElementById("musFadeWrap");
  if (sel) sel.value = on;
  if (fade) { fade.value = sec; fade.disabled = on === "off"; }
  if (wrap) wrap.hidden = on === "off";
}

async function load() {
  const d = await api("/api/tv/music");
  tracks = d.tracks || [];
  genres = d.genres || [];
  storage = d.storage || "d1";
  paintCrossfade(d);
  render();
}

async function saveCrossfade() {
  const enabled = document.getElementById("musCrossfade")?.value !== "off";
  const seconds = document.getElementById("musFadeSeconds")?.value || 5;
  const r = await api("/api/tv/crossfade", { method: "PUT", body: { enabled, seconds } });
  paintCrossfade(r);
  toast(r.crossfade ? `Crossfade is on, ${r.fade_seconds} second fade.` : "Crossfade is off. Songs will change the way they do today.");
}

async function upload(files) {
  const mp3s = [...files].filter((f) => /audio\/mpeg|\.mp3$/i.test(f.type || f.name));
  if (!mp3s.length) { toast("Choose MP3 files."); return; }
  const fd = new FormData();
  mp3s.forEach((f) => fd.append("files", f, f.name));
  fd.append("speed", document.getElementById("musSpeed")?.value || "moderate");
  const res = await fetch("/api/tv/music", { method: "POST", body: fd, credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !(data.added && data.added.length)) throw new Error(data.error || data.errors?.[0]?.error || "Upload failed.");
  const n = (data.added || []).length;
  const failed = data.errors || [];
  toast(n ? `Added ${n} song${n === 1 ? "" : "s"}${failed.length ? `. ${failed.length} couldn't be added.` : "."}` : (failed[0]?.error || "Nothing was added."));
  await load();
}

async function uploadInstrumental(id, file) {
  if (!file || !/audio\/mpeg|\.mp3$/i.test(file.type || file.name)) { toast("Choose an MP3 backing track."); return; }
  const fd = new FormData();
  fd.append("file", file, file.name);
  const res = await fetch(`/api/tv/music/${id}/instrumental`, { method: "POST", body: fd, credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Couldn't save that backing track.");
  const row = tracks.find((x) => x.id === id);
  if (row) Object.assign(row, data, { has_instrumental: 1 });
  render();
  toast("Backing track saved.");
}

async function save(id, patch) {
  const r = await api(`/api/tv/music/${id}`, { method: "PATCH", body: patch });
  const t = tracks.find((x) => x.id === id);
  if (t) Object.assign(t, r, { enabled: r.enabled ? 1 : 0, needs_genre: !r.genre });
  if (r.genre && !genres.includes(r.genre)) genres = [...genres, r.genre].sort((a, b) => a.localeCompare(b));
}

main.addEventListener("change", async (ev) => {
  if (ev.target.id === "musFiles" || ev.target.id === "musZips") {
    const files = [...ev.target.files]; ev.target.value = "";
    try { await stems.addFiles(files); } catch (e) { toast(e.message); }
    return;
  }
  if (ev.target.id === "musSpeed") { uploadSpeed = ev.target.value; return; }
  if (ev.target.closest("#musStage")) { stems.onChange(ev); return; }
  if (ev.target.dataset.instFile) {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = "";
    if (file) { try { await uploadInstrumental(ev.target.dataset.instFile, file); } catch (e) { toast(e.message); } }
    return;
  }
  const row = ev.target.closest("tr[data-id]");
  if (!row) return;
  const id = row.dataset.id;
  const field = ev.target.dataset.field;
  if (!field) return;
  try {
    if (field === "enabled") await save(id, { enabled: ev.target.checked });
    else await save(id, { [field]: ev.target.value });
    if (field === "genre" || field === "speed") render();
  } catch (e) { toast(e.message); }
});
main.addEventListener("input", (ev) => {
  if (ev.target.id === "musQ") { q = ev.target.value.trim().toLowerCase(); render(); document.getElementById("musQ")?.focus(); }
});
main.addEventListener("click", async (ev) => {
  const f = ev.target.closest("[data-filter]");
  if (f) { filter = f.dataset.filter; render(); return; }
  if (ev.target.closest("#musStage")) { stems.onClick(ev); return; }
  const drop = ev.target.closest("#musDrop, #musDropZip");
  if (drop && !ev.target.matches("input")) drop.querySelector("input").click();
  const play = ev.target.closest("[data-play]");
  if (play) {
    const id = play.dataset.play;
    if (playing === id) { audio.pause(); playing = null; render(); return; }
    audio.src = `/api/public/music/${id}`;
    playing = id;
    render();
    try { await audio.play(); } catch { toast("Tap play again if your browser blocked sound."); }
    return;
  }
  const playInst = ev.target.closest("[data-play-inst]");
  if (playInst) {
    const id = playInst.dataset.playInst;
    const key = "inst:" + id;
    if (playing === key) { audio.pause(); playing = null; render(); return; }
    audio.src = `/api/public/music/${id}/instrumental`;
    playing = key;
    render();
    try { await audio.play(); } catch { toast("Tap play again if your browser blocked sound."); }
    return;
  }
  const addInst = ev.target.closest("[data-inst]");
  if (addInst) {
    const input = addInst.closest("td")?.querySelector(`[data-inst-file="${addInst.dataset.inst}"]`);
    if (input) input.click();
    return;
  }
  const delInst = ev.target.closest("[data-inst-del]");
  if (delInst) {
    const row = tracks.find((x) => x.id === delInst.dataset.instDel);
    if (!confirm(`Remove the backing track from “${row?.title || "this song"}”? The sung version stays in the catalog.`)) return;
    try {
      await api(`/api/tv/music/${delInst.dataset.instDel}/instrumental`, { method: "DELETE", body: {} });
      if (playing === "inst:" + delInst.dataset.instDel) { audio.pause(); playing = null; }
      if (row) Object.assign(row, { has_instrumental: 0, instrumental_size_bytes: 0, instrumental_duration_ms: 0, instrumental_original_name: "" });
      render();
      toast("Backing track removed.");
    } catch (e) { toast(e.message); }
    return;
  }
  const del = ev.target.closest("[data-del]");
  if (del) {
    const t = tracks.find((x) => x.id === del.dataset.del);
    if (!confirm(`Delete “${t?.title || "this song"}”? This can't be undone.`)) return;
    try {
      await api(`/api/tv/music/${del.dataset.del}`, { method: "DELETE", body: {} });
      if (playing === del.dataset.del || playing === "inst:" + del.dataset.del) { audio.pause(); playing = null; }
      tracks = tracks.filter((x) => x.id !== del.dataset.del);
      render();
      toast("Deleted.");
    } catch (e) { toast(e.message); }
  }
});
audio.addEventListener("ended", () => { playing = null; render(); });

["dragenter", "dragover"].forEach((t) => document.addEventListener(t, (e) => {
  if (![...e.dataTransfer.types].includes("Files")) return;
  e.preventDefault();
  document.querySelectorAll(".mus-drop").forEach((d) => d.classList.add("drag"));
}));
["dragleave", "drop"].forEach((t) => document.addEventListener(t, (e) => {
  e.preventDefault();
  document.querySelectorAll(".mus-drop").forEach((d) => d.classList.remove("drag"));
}));
document.addEventListener("drop", async (e) => {
  if (!e.dataTransfer?.files?.length) return;
  try { await stems.addFiles(e.dataTransfer.files); } catch (err) { toast(err.message); }
});

const playback = document.getElementById("musPlayback");
if (playback) {
  playback.addEventListener("change", async (ev) => {
    if (ev.target.id === "musCrossfade" || ev.target.id === "musFadeSeconds") {
      try { await saveCrossfade(); } catch (e) { toast(e.message); }
    }
  });
}

load().catch((e) => { main.innerHTML = `<p class="ev-err">${esc(e.message)}</p>`; });
