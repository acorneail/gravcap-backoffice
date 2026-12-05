import { api, esc, toast } from "./common.js";

const main = document.getElementById("scnMain");
let scenes = [], screens = [], formats = [], genres = [], current = {}, editing = null, draftName = "";

const isTrivia = (id) => String(id || "").startsWith("trivia:") || id === "trivia" || id === "bar";
const parts = (id) => {
  const m = String(id || "").match(/^trivia:([a-z0-9-]+):([a-z0-9]+)$/);
  return { format: m ? m[2] : "bar" };
};
const screenName = (id) => {
  if (isTrivia(id)) return (formats.find((f) => f.id === parts(id).format) || {}).name || "Trivia";
  return (screens.find((s) => s.id === id) || {}).name || id;
};
const SPEEDS = [["any", "Any speed"], ["slow", "Slow"], ["moderate", "Moderate"], ["upbeat", "Upbeat"]];
const speedOf = (t) => {
  const v = String((t && t.speed) || "any").toLowerCase();
  return SPEEDS.some(([id]) => id === v) ? v : "any";
};
const vocalsOf = (t) => (typeof t === "string" ? "on" : (String((t && t.vocals) || "on").toLowerCase() === "off" ? "off" : "on"));
const musicName = (t) => {
  const m = typeof t === "string" ? t : (t && t.music);
  if (!m || m === "off") return "Off";
  const genre = m === "all" ? "All songs" : m;
  const sp = typeof t === "string" ? "any" : speedOf(t);
  const label = (SPEEDS.find(([id]) => id === sp) || [])[1];
  const base = sp === "any" ? genre : `${genre} · ${label}`;
  return vocalsOf(t) === "off" ? `${base} · Vocals off` : base;
};
const vocalsOpts = (sel) => {
  const v = sel === "off" ? "off" : "on";
  return [["on", "On"], ["off", "Off"]].map(([id, name]) => `<option value="${id}"${id === v ? " selected" : ""}>${name}</option>`).join("");
};
const musicOpts = (sel) => {
  const v = sel || "off";
  const opts = [["off", "Off"], ["all", "All songs"], ...genres.map((g) => [g, g])];
  if (v !== "off" && v !== "all" && !genres.some((g) => g.toLowerCase() === v.toLowerCase())) opts.push([v, v]);
  return opts.map(([id, name]) => `<option value="${esc(id)}"${id === v ? " selected" : ""}>${esc(name)}</option>`).join("");
};
const speedOpts = (sel) => {
  const v = sel || "any";
  return SPEEDS.map(([id, name]) => `<option value="${esc(id)}"${id === v ? " selected" : ""}>${esc(name)}</option>`).join("");
};
const screenOpts = (id) => {
  const trivia = isTrivia(id);
  const top = [["trivia", "Trivia"], ...screens.map((s) => [s.id, s.name])];
  return top.map(([sid, name]) => `<option value="${esc(sid)}"${(trivia ? sid === "trivia" : sid === id) ? " selected" : ""}>${esc(name)}</option>`).join("");
};
const formatOpts = (id) => formats.map((f) => `<option value="${esc(f.id)}"${f.id === parts(id).format ? " selected" : ""}>${esc(f.name)}</option>`).join("");

function emptyTvs() {
  const o = {};
  for (let n = 1; n <= 6; n++) o[n] = { screen: (current[n] || {}).screen || "trivia:bar:bar", music: (current[n] || {}).music || "off", speed: (current[n] || {}).speed || "any", vocals: (current[n] || {}).vocals || "on" };
  return o;
}
function summarize(tvs) {
  return [1, 2, 3, 4, 5, 6].map((n) => `TV ${n}: ${screenName(tvs[n].screen)}${tvs[n].music && tvs[n].music !== "off" ? ` · ${musicName(tvs[n])}` : ""}`).join(" · ");
}

function editor(scene, isNew) {
  const tvs = scene.tvs || emptyTvs();
  const name = scene.name || draftName;
  const rows = [1, 2, 3, 4, 5, 6].map((n) => {
    const t = tvs[n] || { screen: "trivia:bar:bar", music: "off", speed: "any", vocals: "on" };
    const trivia = isTrivia(t.screen);
    const off = !t.music || t.music === "off";
    return `<div class="scn-row" data-tv="${n}">
      <span>TV ${n}</span>
      <select data-screen="${n}">${screenOpts(t.screen)}</select>
      <select data-format="${n}" ${trivia ? "" : "hidden"}>${formatOpts(t.screen)}</select>
      <div class="scn-audio">
        <select data-music="${n}" aria-label="Music for TV ${n}">${musicOpts(t.music)}</select>
        <select data-speed="${n}" aria-label="Speed for TV ${n}" ${off ? "hidden" : ""}>${speedOpts(speedOf(t))}</select>
        <select data-vocals="${n}" aria-label="Vocals for TV ${n}" ${off ? "hidden" : ""}>${vocalsOpts(vocalsOf(t))}</select>
      </div>
    </div>`;
  }).join("");
  return `<section class="mus-card" data-editor="${scene.id || "new"}">
    <h2>${isNew ? "New scene" : "Edit scene"}</h2>
    <div class="mus-tools"><input type="text" id="scnName" maxlength="60" placeholder="Scene name, e.g. Climb Ladder Trivia Night" value="${esc(name)}"></div>
    <div class="scn-grid">${rows}</div>
    <div class="mus-tools" style="margin-top:12px">
      <button type="button" class="btn btn-primary" id="scnSave">${isNew ? "Save scene" : "Save changes"}</button>
      <button type="button" class="btn btn-outline" id="scnCancel">Cancel</button>
    </div>
  </section>`;
}

function readEditor() {
  const name = document.getElementById("scnName")?.value || "";
  const tvs = {};
  for (let n = 1; n <= 6; n++) {
    const row = main.querySelector(`.scn-row[data-tv="${n}"]`);
    const screenSel = row.querySelector("[data-screen]").value;
    const format = row.querySelector("[data-format]").value || "bar";
    const music = row.querySelector("[data-music]").value;
    const speed = music === "off" ? "any" : (row.querySelector("[data-speed]").value || "any");
    const vocals = music === "off" ? "on" : (row.querySelector("[data-vocals]")?.value || "on");
    const screen = screenSel === "trivia" ? `trivia:bar:${format}` : screenSel;
    tvs[n] = { screen, music, speed, vocals };
  }
  return { name, tvs };
}

function render() {
  const list = scenes.map((s) => `<article class="scn-item" data-id="${s.id}">
    <header><b>${esc(s.name)}</b>
      <button type="button" class="btn btn-primary btn-sm" data-apply="${s.id}">Apply</button>
      <button type="button" class="btn btn-outline btn-sm" data-edit="${s.id}">Edit</button>
      <button type="button" class="btn btn-outline btn-sm" data-del="${s.id}">Delete</button>
    </header>
    <div class="sum">${esc(summarize(s.tvs))}</div>
  </article>`).join("");
  const showEd = editing !== null;
  main.innerHTML = `
    <section class="mus-card">
      <div class="mus-tools">
        <button type="button" class="btn btn-primary" id="scnNew">New scene</button>
        <button type="button" class="btn btn-outline" id="scnFromCurrent">Save current TVs as a scene</button>
      </div>
    </section>
    ${showEd ? editor(editing === "new" ? { name: draftName, tvs: emptyTvs() } : scenes.find((s) => s.id === editing) || { tvs: emptyTvs() }, editing === "new") : ""}
    <section class="mus-card">
      <h2>Saved scenes</h2>
      <div class="scn-list">${list || `<p class="mus-empty">No scenes yet. Save what the TVs are showing now, or start a new one.</p>`}</div>
    </section>`;
}

async function load() {
  const d = await api("/api/tv/scenes");
  scenes = d.scenes || [];
  screens = d.screens || [];
  formats = d.formats || [];
  genres = d.genres || [];
  current = d.current || {};
  render();
}

main.addEventListener("click", async (ev) => {
  if (ev.target.id === "scnNew") { editing = "new"; draftName = ""; render(); document.getElementById("scnName")?.focus(); return; }
  if (ev.target.id === "scnCancel") { editing = null; render(); return; }
  if (ev.target.id === "scnFromCurrent") {
    const name = prompt("Name this scene", "");
    if (!name) return;
    try {
      await api("/api/tv/scenes", { method: "POST", body: { name, from_current: true } });
      toast("Scene saved from the current TVs.");
      editing = null;
      await load();
    } catch (e) { toast(e.message); }
    return;
  }
  if (ev.target.id === "scnSave") {
    const body = readEditor();
    try {
      if (editing === "new") await api("/api/tv/scenes", { method: "POST", body });
      else await api(`/api/tv/scenes/${editing}`, { method: "PUT", body });
      toast("Scene saved.");
      editing = null;
      await load();
    } catch (e) { toast(e.message); }
    return;
  }
  const apply = ev.target.closest("[data-apply]");
  if (apply) {
    const s = scenes.find((x) => x.id === apply.dataset.apply);
    if (!confirm(`Apply “${s?.name}” to all six TVs now?`)) return;
    try {
      const r = await api(`/api/tv/scenes/${apply.dataset.apply}/apply`, { method: "POST", body: {} });
      toast(`${r.name || "Scene"} is on. The TVs will update within a few seconds.`);
      await load();
    } catch (e) { toast(e.message); }
    return;
  }
  const ed = ev.target.closest("[data-edit]");
  if (ed) { editing = ed.dataset.edit; render(); return; }
  const del = ev.target.closest("[data-del]");
  if (del) {
    const s = scenes.find((x) => x.id === del.dataset.del);
    if (!confirm(`Delete “${s?.name}”? This can't be undone.`)) return;
    try { await api(`/api/tv/scenes/${del.dataset.del}`, { method: "DELETE", body: {} }); toast("Deleted."); if (editing === del.dataset.del) editing = null; await load(); }
    catch (e) { toast(e.message); }
  }
});
main.addEventListener("change", (ev) => {
  const screen = ev.target.closest("[data-screen]");
  if (screen) {
    const row = screen.closest(".scn-row");
    const fmt = row.querySelector("[data-format]");
    fmt.hidden = screen.value !== "trivia";
  }
  const mus = ev.target.closest("[data-music]");
  if (mus) {
    const row = mus.closest(".scn-row");
    const spd = row.querySelector("[data-speed]");
    const voc = row.querySelector("[data-vocals]");
    if (spd) spd.hidden = mus.value === "off";
    if (voc) voc.hidden = mus.value === "off";
  }
});

load().catch((e) => { main.innerHTML = `<p class="ev-err">${esc(e.message)}</p>`; });
