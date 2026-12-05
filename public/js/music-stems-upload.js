// The "Upload songs" card's stems support: stage MP3s and Suno stems zips, pair each zip to a song, let the user
// check the pairing, then save songs first and backing tracks second. Zip work runs in a Web Worker.
import { esc } from "./common.js";
import { normTitle, pairStems } from "./stems.js";

const MAX_ZIP = 60 * 1024 * 1024;
const MAX_BACKING = 20 * 1024 * 1024;
const fmtDur = (ms) => { const s = Math.max(0, Math.round((ms || 0) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const fmtMb = (n) => `${(n / (1024 * 1024)).toFixed(1)} MB`;
const isZip = (f) => /\.zip$/i.test(f.name) || /zip/i.test(f.type);
const isMp3 = (f) => /\.mp3$/i.test(f.name) || /audio\/mpeg/i.test(f.type);

export function createStemsUpload({ mountId, getTracks, getSpeed, immediateUpload, reload, toast }) {
  let seq = 0;
  const st = { songs: [], zips: [], busy: false, progress: null };

  // ---- heavy work off the main thread (falls back to the main thread if workers can't start) ----
  let worker, jobs = new Map(), fallback;
  function ensureWorker() {
    if (worker !== undefined) return worker;
    try {
      worker = new Worker("/js/stems-worker.js", { type: "module" });
      worker.onmessage = (ev) => {
        const { id, step, result, error } = ev.data || {};
        const j = jobs.get(id); if (!j) return;
        if (step) { j.onStep && j.onStep(step); return; }
        jobs.delete(id);
        error ? j.reject(new Error(error)) : j.resolve(result);
      };
      worker.onerror = () => {
        // Couldn't load the worker file: finish pending jobs on the main thread instead.
        worker = null;
        const pending = [...jobs.values()]; jobs.clear();
        pending.forEach((j) => runOnMain(j.file, j.kind, j.onStep).then(j.resolve, j.reject));
      };
    } catch { worker = null; }
    return worker;
  }
  async function runOnMain(file, kind, onStep) {
    fallback = fallback || Promise.all([import("./stems.js"), import("./mp3-frames.js")]);
    const [{ analyzeStemsZip }, { mp3FrameStats }] = await fallback;
    const buf = new Uint8Array(await file.arrayBuffer());
    if (kind === "mp3") return { duration_ms: mp3FrameStats(buf).duration_ms };
    return analyzeStemsZip(buf, file.name, onStep);
  }
  function run(file, kind, onStep) {
    const w = ensureWorker();
    if (!w) return runOnMain(file, kind, onStep);
    return new Promise((resolve, reject) => {
      const id = ++seq;
      jobs.set(id, { resolve, reject, onStep, file, kind });
      w.postMessage({ id, kind, file });
    });
  }

  // ---- staging ----
  function addFiles(files) {
    const list = [...files];
    const zips = list.filter(isZip), mp3s = list.filter(isMp3);
    if (!zips.length && !st.zips.length) {          // plain MP3s with nothing staged: upload straight away, as before
      if (!mp3s.length) { toast("Choose MP3 files or a Suno stems zip."); return; }
      return immediateUpload(mp3s);
    }
    if (!zips.length && !mp3s.length) { toast("Choose MP3 files or a Suno stems zip."); return; }
    for (const f of mp3s) {
      if (st.songs.some((s) => s.file.name === f.name && s.file.size === f.size)) continue;
      const song = { id: ++seq, file: f, name: f.name, duration_ms: 0, state: "ready", msg: "" };
      st.songs.push(song);
      run(f, "mp3").then((r) => { song.duration_ms = r.duration_ms; repair(); render(); }, () => {});
    }
    for (const f of zips) {
      if (st.zips.some((z) => z.file.name === f.name && z.file.size === f.size)) continue;
      const z = { id: ++seq, file: f, name: f.name, state: "reading", step: "Opening…", msg: "", info: null, data: null, backing: 0, target: "", how: "none", sure: false, manual: false };
      st.zips.push(z);
      if (f.size > MAX_ZIP) { z.state = "error"; z.msg = `This zip is ${fmtMb(f.size)}; the limit is ${fmtMb(MAX_ZIP)}.`; continue; }
      run(f, "zip", (s) => { z.step = s; render(); }).then((r) => {
        z.info = r; z.data = r.data.map((d) => (d instanceof Uint8Array ? d : new Uint8Array(d))); delete r.data;
        z.backing = r.backing; z.state = "ready"; repair(); render();
      }, (e) => { z.state = "error"; z.msg = e.message; render(); });
    }
    render();
  }

  const catalogSongs = () => (getTracks() || []).map((t) => ({ key: `cat:${t.id}`, name: t.title, duration_ms: t.duration_ms, source: "catalog", has: !!t.has_instrumental }));
  const newSongs = () => st.songs.map((s) => ({ key: `new:${s.id}`, name: s.name, duration_ms: s.duration_ms, source: "new" }));
  const allSongs = () => [...newSongs(), ...catalogSongs()];
  const songByKey = (k) => allSongs().find((s) => s.key === k);

  // Work out the pairing for zips the user hasn't touched, without taking a song a person already picked.
  function repair() {
    const open = st.zips.filter((z) => z.state === "ready" && !z.manual);
    const taken = new Set(st.zips.filter((z) => z.manual && z.target && z.target !== "skip").map((z) => z.target));
    const res = pairStems(open.map((z) => ({ name: z.name, duration_ms: z.info?.duration_ms || 0 })), allSongs().filter((s) => !taken.has(s.key)));
    open.forEach((z, i) => { z.target = res[i].key; z.how = res[i].how; z.sure = res[i].sure; });
  }

  // ---- review list ----
  function zipProblem(z) {
    if (z.state === "error") return z.msg;
    if (z.state !== "ready") return "";
    if (!z.target) return "Pick the song this belongs to, or choose “Don't use”.";
    if (z.target === "skip") return "";
    const dupe = st.zips.filter((o) => o !== z && o.state === "ready" && o.target === z.target).length;
    if (dupe) return "Another zip is also set to this song.";
    const size = z.data?.[z.backing]?.length || 0;
    if (size > MAX_BACKING) return `The backing track is ${fmtMb(size)}; the limit is ${fmtMb(MAX_BACKING)}.`;
    return "";
  }
  function zipNote(z) {
    if (z.state !== "ready" || !z.target || z.target === "skip") return "";
    const s = songByKey(z.target);
    const dur = z.info.duration_ms;
    if (s && s.duration_ms && Math.abs(s.duration_ms - dur) > 3000) return `Length is ${fmtDur(dur)} but the song is ${fmtDur(s.duration_ms)}. Check this is the right song.`;
    if (s && s.has) return "This song already has a backing track; saving replaces it.";
    return "";
  }
  const chip = (z) => {
    if (z.state === "reading") return `<span class="mus-chip">${esc(z.step)}</span>`;
    if (z.state === "error") return `<span class="mus-chip bad">Problem</span>`;
    if (z.state === "saving") return `<span class="mus-chip">${esc(z.msg || "Saving…")}</span>`;
    if (z.state === "done") return `<span class="mus-chip ok">Saved</span>`;
    if (z.target === "skip") return `<span class="mus-chip">Not used</span>`;
    if (!z.target) return `<span class="mus-chip warn">Pick a song</span>`;
    if (z.how === "name" && z.sure) return `<span class="mus-chip ok">Matched by name</span>`;
    if (z.how === "length") return `<span class="mus-chip warn">Matched by length. Check</span>`;
    return z.how === "similar" ? `<span class="mus-chip warn">Check match</span>` : `<span class="mus-chip">Chosen</span>`;
  };
  function targetSelect(z) {
    const opt = (s) => `<option value="${esc(s.key)}"${z.target === s.key ? " selected" : ""}>${esc(s.name.replace(/\.mp3$/i, ""))}${s.has ? " ✓" : ""}</option>`;
    const ns = newSongs(), cs = catalogSongs();
    return `<select data-stg-target="${z.id}" aria-label="Song for ${esc(z.name)}"${z.state === "saving" || z.state === "done" ? " disabled" : ""}>
      <option value=""${z.target ? "" : " selected"}>Pick a song…</option>
      ${ns.length ? `<optgroup label="In this upload">${ns.map(opt).join("")}</optgroup>` : ""}
      <optgroup label="Already in the catalog (✓ has a backing track)">${cs.map(opt).join("")}</optgroup>
      <option value="skip"${z.target === "skip" ? " selected" : ""}>Don't use this zip</option></select>`;
  }
  function backingLine(z) {
    if (z.state !== "ready" || !z.info) return "";
    const f = z.info.files, b = f[z.backing];
    if (z.sure) return `<span class="mus-stg-file">Backing track: ${esc(b.name)} · ${fmtDur(b.duration_ms)}</span>`;
    return `<label class="mus-stg-file">Backing track (not certain, check)
      <select data-stg-file="${z.id}">${f.map((x, i) => `<option value="${i}"${i === z.backing ? " selected" : ""}>${esc(x.name)} · ${fmtDur(x.duration_ms)} · ${x.avg_kbps} kbps${x.low_frac > 0.01 ? ` · has silent gaps` : ` · plays straight through`}</option>`).join("")}</select></label>`;
  }

  function counts() {
    const zipsToSave = st.zips.filter((z) => z.state === "ready" && z.target && z.target !== "skip");
    const songsToSave = st.songs.filter((s) => s.state === "ready" || s.state === "error");
    return { zipsToSave, songsToSave };
  }
  function blocked() {
    if (st.busy) return "Saving…";
    if (st.zips.some((z) => z.state === "reading")) return "Reading zips…";
    for (const z of st.zips) if (z.state === "ready" && zipProblem(z)) return zipProblem(z);
    const c = counts();
    if (!c.zipsToSave.length && !c.songsToSave.length) return "Nothing to save yet.";
    return "";
  }

  function render() {
    const el = document.getElementById(mountId);
    if (!el) return;
    if (!st.songs.length && !st.zips.length) { el.innerHTML = ""; return; }
    const c = counts();
    const why = blocked();
    const noZip = st.songs.filter((s) => !st.zips.some((z) => z.target === `new:${s.id}`));
    const rows = st.zips.map((z) => {
      const problem = z.state === "ready" ? zipProblem(z) : (z.state === "error" ? z.msg : "");
      const note = zipNote(z);
      return `<li class="mus-stg-row ${z.state}" data-zip-row="${z.id}">
        <div class="mus-stg-top"><b title="${esc(z.name)}">${esc(z.name)}</b>${chip(z)}
          ${z.state === "saving" || z.state === "done" ? "" : `<button type="button" class="mus-x" data-stg-remove="${z.id}" aria-label="Remove ${esc(z.name)}">✕</button>`}</div>
        ${z.state === "ready" || z.state === "saving" || z.state === "done" ? `<div class="mus-stg-pick"><span class="mus-stg-arrow" aria-hidden="true">→</span>${targetSelect(z)}</div>` : ""}
        ${backingLine(z)}
        ${z.state === "saving" && st.progress !== null ? `<div class="mus-bar" role="progressbar" aria-valuenow="${Math.round(st.progress * 100)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${Math.round(st.progress * 100)}%"></i></div>` : ""}
        ${problem && z.state !== "error" ? `<p class="mus-stg-msg bad">${esc(problem)}</p>` : ""}${z.state === "error" ? `<p class="mus-stg-msg bad">${esc(z.msg)}</p>` : ""}
        ${note && !problem ? `<p class="mus-stg-msg warn">${esc(note)}</p>` : ""}</li>`;
    }).join("");
    const songRows = st.songs.map((s) => `<li class="mus-stg-song ${s.state}"><span title="${esc(s.name)}">${esc(s.name.replace(/\.mp3$/i, ""))}</span>
      ${s.state === "done" ? `<span class="mus-chip ok">Added</span>` : s.state === "saving" ? `<span class="mus-chip">${esc(s.msg || "Uploading…")}</span>` : s.state === "error" ? `<span class="mus-chip bad">${esc(s.msg)}</span>` : ""}
      ${s.state === "saving" || s.state === "done" ? "" : `<button type="button" class="mus-x" data-stg-remove-song="${s.id}" aria-label="Remove ${esc(s.name)}">✕</button>`}</li>`).join("");
    el.innerHTML = `<div class="mus-stage" aria-live="polite">
      <h3>Review before saving</h3>
      ${st.songs.length ? `<p class="mus-stg-label">Songs in this upload (${st.songs.length})${noZip.length && st.zips.length ? `. ${noZip.length} without a backing track yet` : ""}</p><ul class="mus-stg-songs">${songRows}</ul>` : ""}
      ${st.zips.length ? `<p class="mus-stg-label">Stems zips (${st.zips.length})</p><ul class="mus-stg-list">${rows}</ul>` : ""}
      <div class="mus-stg-actions">
        <button type="button" class="btn btn-primary btn-sm" data-stg-save ${why ? "disabled" : ""}>${st.busy ? "Saving…" : `Save ${c.songsToSave.length ? `${c.songsToSave.length} song${c.songsToSave.length === 1 ? "" : "s"}` : ""}${c.songsToSave.length && c.zipsToSave.length ? " and " : ""}${c.zipsToSave.length ? `${c.zipsToSave.length} backing track${c.zipsToSave.length === 1 ? "" : "s"}` : ""}`}</button>
        <button type="button" class="btn btn-outline btn-sm" data-stg-clear ${st.busy ? "disabled" : ""}>Clear</button>
        ${why && !st.busy ? `<span class="mus-stg-why">${esc(why)}</span>` : ""}
      </div></div>`;
  }

  // ---- saving ----
  function post(url, fd, onProgress) {
    return new Promise((resolve) => {
      const x = new XMLHttpRequest();
      x.open("POST", url);
      x.withCredentials = true;
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      x.onload = () => { let data = {}; try { data = JSON.parse(x.responseText); } catch { /* empty */ } resolve({ ok: x.status >= 200 && x.status < 300, status: x.status, data }); };
      x.onerror = () => resolve({ ok: false, status: 0, data: { error: "The connection dropped. Try again." } });
      x.send(fd);
    });
  }

  async function save() {
    if (blocked()) return;
    st.busy = true;
    const { zipsToSave, songsToSave } = counts();
    const total = songsToSave.length + zipsToSave.length;
    let done = 0, failed = 0;
    const idByKey = new Map();
    for (const t of getTracks() || []) idByKey.set(`cat:${t.id}`, t.id);
    const bump = (frac = 0) => { st.progress = Math.min(1, (done + frac) / total); render(); };
    // 1. songs
    for (const s of songsToSave) {
      s.state = "saving"; s.msg = "Uploading…"; bump();
      const fd = new FormData();
      fd.append("files", s.file, s.file.name);
      fd.append("speed", getSpeed());
      const r = await post("/api/tv/music", fd, (f) => { s.msg = `Uploading ${Math.round(f * 100)}%`; bump(f); });
      const added = r.data?.added?.[0];
      if (r.ok && added) { s.state = "done"; idByKey.set(`new:${s.id}`, added.id); }
      else { s.state = "error"; s.msg = r.data?.errors?.[0]?.error || r.data?.error || "Couldn't save this song."; failed++; }
      done++; bump();
    }
    // 2. backing tracks
    for (const z of zipsToSave) {
      const id = idByKey.get(z.target);
      const song = songByKey(z.target);
      if (!id) { z.state = "error"; z.msg = `“${song?.name?.replace(/\.mp3$/i, "") || "The song"}” didn't upload, so its backing track wasn't saved.`; failed++; done++; bump(); continue; }
      z.state = "saving"; z.msg = "Uploading backing…"; bump();
      const title = (song?.name || normTitle(z.name)).replace(/\.mp3$/i, "");
      const fd = new FormData();
      fd.append("file", new Blob([z.data[z.backing]], { type: "audio/mpeg" }), `${title} (Instrumental).mp3`);
      const r = await post(`/api/tv/music/${id}/instrumental`, fd, (f) => { z.msg = `Uploading backing ${Math.round(f * 100)}%`; bump(f); });
      if (r.ok) { z.state = "done"; z.data = null; }
      else { z.state = "error"; z.msg = r.data?.error || "Couldn't save this backing track."; failed++; }
      done++; bump();
    }
    st.busy = false; st.progress = null;
    await reload();
    // Keep only what still needs attention.
    st.songs = st.songs.filter((s) => s.state === "error" || s.state === "ready");
    st.zips = st.zips.filter((z) => z.state === "error");
    st.songs.forEach((s) => { if (s.state === "error") s.state = "ready"; });
    repair(); render();
    const ok = total - failed;
    toast(failed ? `Saved ${ok} of ${total}. ${failed} need another look below.` : `Saved ${songsToSave.length ? `${songsToSave.length} song${songsToSave.length === 1 ? "" : "s"}` : ""}${songsToSave.length && zipsToSave.length ? " and " : ""}${zipsToSave.length ? `${zipsToSave.length} backing track${zipsToSave.length === 1 ? "" : "s"}. Vocals off now works for ${zipsToSave.length === 1 ? "it" : "them"}` : ""}.`);
  }

  // ---- events (delegated on the mount) ----
  function onChange(ev) {
    const t = ev.target.closest("[data-stg-target]");
    if (t) { const z = st.zips.find((x) => x.id === +t.dataset.stgTarget); if (z) { z.target = t.value; z.manual = true; z.how = "none"; z.sure = true; repair(); render(); } return; }
    const f = ev.target.closest("[data-stg-file]");
    if (f) { const z = st.zips.find((x) => x.id === +f.dataset.stgFile); if (z) { z.backing = +f.value; z.sure = true; render(); } }
  }
  function onClick(ev) {
    const rm = ev.target.closest("[data-stg-remove]");
    if (rm) { st.zips = st.zips.filter((z) => z.id !== +rm.dataset.stgRemove); repair(); render(); return; }
    const rs = ev.target.closest("[data-stg-remove-song]");
    if (rs) { st.songs = st.songs.filter((s) => s.id !== +rs.dataset.stgRemoveSong); repair(); render(); return; }
    if (ev.target.closest("[data-stg-clear]")) { st.songs = []; st.zips = []; render(); return; }
    if (ev.target.closest("[data-stg-save]")) save().catch((e) => { st.busy = false; st.progress = null; render(); toast(e.message || "Couldn't save."); });
  }
  return { addFiles, render, onChange, onClick, hasStaged: () => !!(st.songs.length || st.zips.length), _state: st };
}
