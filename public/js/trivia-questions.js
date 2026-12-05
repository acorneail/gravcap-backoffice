// Trivia Questions review (owner only): filter, edit, approve or reject questions, and ask for a host video clip that
// you preview and approve here. Only approved questions (and approved clips) reach the games.
import { api, esc, toast } from "./common.js";

const $v = document.getElementById("tqView");
const PAGE = 40;
const STATUS = { needs_review: ["pill-warn", "Needs review"], approved: ["pill-ok", "Approved"], rejected: ["pill-alert", "Rejected"] };
const VSTATUS = { none: null, queued: ["pill-warn", "🎬 Video queued"], ready: ["pill-forest", "🎬 Video to review"], approved: ["pill-ok", "🎬 Video approved"], rejected: ["pill-alert", "🎬 Video rejected"] };
let META = null, ALL = [], COUNTS = null, SEL = new Set();
let F = { q: "", genre: "", qtype: "", origin: "", status: "", video: "", page: 0 };

const genreLabel = (id) => META.genres.find((g) => g.id === id)?.label || id;
const typeLabel = (id) => META.qtypes.find((t) => t.id === id)?.label || id;
const pill = (m) => (m ? `<span class="pill ${m[0]}">${esc(m[1])}</span>` : "");
const matches = (r) => {
  if (F.genre && r.genre !== F.genre) return false;
  if (F.qtype && r.qtype !== F.qtype) return false;
  if (F.origin === "local" && !r.local) return false;
  if (F.origin === "other" && r.local) return false;
  if (F.status && r.status !== F.status) return false;
  if (F.video === "any" ? r.video_status === "none" : F.video && r.video_status !== F.video) return false;
  if (F.q) { const t = F.q.toLowerCase(); if (!(`${r.id} ${r.prompt} ${r.answer}`.toLowerCase().includes(t))) return false; }
  return true;
};
const filtered = () => ALL.filter(matches);

async function load() {
  const d = await api("/api/trivia/questions");
  META = d; ALL = d.questions; COUNTS = d.counts;
  SEL = new Set([...SEL].filter((id) => ALL.some((r) => r.id === id)));
  draw();
}

// ---------------- list ----------------
function draw() {
  if (!COUNTS.total) {
    $v.innerHTML = `<div class="tq-empty"><h2>No questions loaded yet</h2><p>Load the trivia bank (656 questions) to review it here. Local questions start as “needs review”; the rest start approved. You can run this again safely: it never changes questions you've edited.</p><button class="btn btn-primary" data-act="import">Load the question bank</button></div>`;
    return;
  }
  const c = COUNTS, on = (k, v) => (F[k] === v ? " on" : "");
  const rows = filtered();
  const pages = Math.max(1, Math.ceil(rows.length / PAGE)); F.page = Math.min(F.page, pages - 1);
  const slice = rows.slice(F.page * PAGE, F.page * PAGE + PAGE);
  const allOnPage = slice.length && slice.every((r) => SEL.has(r.id));
  const opts = (list, cur, first) => `<option value="">${first}</option>` + list.map(([v, l]) => `<option value="${esc(v)}"${cur === v ? " selected" : ""}>${esc(l)}</option>`).join("");
  $v.innerHTML = `
  <div class="tq-tiles">
    <button class="tq-tile${on("status", "")}" data-tile="all"><b>${c.total}</b><span>All questions</span></button>
    <button class="tq-tile warn${on("status", "needs_review")}" data-tile="needs_review"><b>${c.needs_review}</b><span>Needs review</span></button>
    <button class="tq-tile warn${F.origin === "local" && F.status === "needs_review" ? " on" : ""}" data-tile="local_review"><b>${c.local_needs_review}</b><span>Local to review (of ${c.local})</span></button>
    <button class="tq-tile ok${on("status", "approved")}" data-tile="approved"><b>${c.approved}</b><span>Approved</span></button>
    <button class="tq-tile bad${on("status", "rejected")}" data-tile="rejected"><b>${c.rejected}</b><span>Rejected</span></button>
    <button class="tq-tile${F.video === "ready" ? " on" : ""}" data-tile="video_ready"><b>${c.video_ready}</b><span>Videos to review · ${c.video_queued} queued</span></button>
  </div>
  <div class="tq-filters">
    <label class="ev-f wide"><span>Search</span><input type="search" data-f="q" value="${esc(F.q)}" placeholder="Words in the question or answer, or an id" /></label>
    <label class="ev-f"><span>Category</span><select data-f="genre">${opts(META.genres.map((g) => [g.id, g.label]), F.genre, "All")}</select></label>
    <label class="ev-f"><span>Format</span><select data-f="qtype">${opts(META.qtypes.map((t) => [t.id, t.label]), F.qtype, "All")}</select></label>
    <label class="ev-f"><span>Where from</span><select data-f="origin">${opts([["local", "Local only"], ["other", "Not local"]], F.origin, "All")}</select></label>
    <label class="ev-f"><span>Status</span><select data-f="status">${opts([["needs_review", "Needs review"], ["approved", "Approved"], ["rejected", "Rejected"]], F.status, "All")}</select></label>
    <label class="ev-f"><span>Host video</span><select data-f="video">${opts([["any", "Has a request or clip"], ["none", "No video"], ["queued", "Queued"], ["ready", "Ready to review"], ["approved", "Approved"], ["rejected", "Rejected"]], F.video, "All")}</select></label>
  </div>
  <div class="tq-count"><span><b>${rows.length}</b> question${rows.length === 1 ? "" : "s"} match</span>
    ${rows.length > slice.length || rows.length > 0 ? `<button class="link" data-act="selAll">Select all ${rows.length}</button>` : ""}
    ${F.q || F.genre || F.qtype || F.origin || F.status || F.video ? `<button class="link" data-act="clear">Clear filters</button>` : ""}</div>
  ${SEL.size ? `<div class="tq-bulk" role="region" aria-label="Selected questions"><b>${SEL.size} selected</b>
    <button class="btn btn-sm btn-primary" data-act="bulk" data-s="approved">Approve selected</button>
    <button class="btn btn-sm btn-outline" data-act="bulk" data-s="rejected">Reject selected</button>
    <button class="btn btn-sm btn-outline" data-act="bulk" data-s="needs_review">Back to needs review</button>
    <button class="btn btn-sm btn-outline" data-act="selNone">Clear</button></div>` : ""}
  ${slice.length ? `<label class="tq-count"><input type="checkbox" data-act="selPage" ${allOnPage ? "checked" : ""} /> Select this page (${slice.length})</label>` : ""}
  <div class="tq-list">${slice.map(rowHtml).join("") || `<div class="tq-empty">No questions match these filters.</div>`}</div>
  ${pages > 1 ? `<div class="tq-pager"><button class="btn btn-outline btn-sm" data-pg="-1" ${F.page ? "" : "disabled"}>← Previous</button><span>Page ${F.page + 1} of ${pages}</span><button class="btn btn-outline btn-sm" data-pg="1" ${F.page < pages - 1 ? "" : "disabled"}>Next →</button></div>` : ""}`;
}
function rowHtml(r) {
  const host = r.host_persona ? META.hosts.find((h) => h.id === r.host_persona)?.name : "";
  return `<article class="tq-row ${r.status}" data-id="${esc(r.id)}">
    <input type="checkbox" data-sel="${esc(r.id)}" ${SEL.has(r.id) ? "checked" : ""} aria-label="Select ${esc(r.id)}" />
    <div><div class="tq-meta"><span class="id">${esc(r.id)}</span><span class="tq-tag">${esc(typeLabel(r.qtype))}</span><span class="tq-tag${r.local ? " local" : ""}">${r.local ? "📍 " : ""}${esc(genreLabel(r.genre))}</span>${pill(STATUS[r.status])}${pill(VSTATUS[r.video_status])}${host && r.video_status !== "none" ? `<span>${esc(host)}</span>` : ""}</div>
      <div class="tq-q">${esc(r.prompt)}</div><div class="tq-a">Answer: <b>${esc(r.answer)}</b></div></div>
    <div class="tq-acts"><button class="btn btn-sm btn-outline" data-act="edit" data-id="${esc(r.id)}">Edit</button>
      ${r.status !== "approved" ? `<button class="btn btn-sm btn-primary" data-act="set" data-id="${esc(r.id)}" data-s="approved">Approve</button>` : ""}
      ${r.status !== "rejected" ? `<button class="btn btn-sm btn-danger" data-act="set" data-id="${esc(r.id)}" data-s="rejected">Reject</button>` : ""}</div></article>`;
}

// ---------------- edit window ----------------
const f = (label, inner, cls = "") => `<label class="ev-f ${cls}"><span>${label}</span>${inner}</label>`;
const val = (name, v, extra = "") => `<input name="${name}" value="${esc(v ?? "")}" ${extra} />`;
function fieldsFor(r) {
  const d = r.data, t = r.qtype; const w = d.wrong || [];
  const wrongs = `<div class="two">${[0, 1, 2].map((i) => f(`Wrong answer ${i + 1}`, val(`w${i}`, w[i]))).join("")}</div>`;
  switch (t) {
    case "mc": return f("Question", `<textarea name="q">${esc(d.q)}</textarea>`) + `<div class="two">${f("Right answer", val("answer", d.answer))}${f("Difficulty", `<select name="difficulty">${[1, 2, 3].map((n) => `<option value="${n}"${(d.difficulty || 1) === n ? " selected" : ""}>${["", "1 Easy", "2 Medium", "3 Hard"][n]}</option>`).join("")}</select>`)}</div>` + wrongs;
    case "emoji": return `<div class="two">${f("Emoji clue", val("clue", d.clue))}${f("Right answer", val("answer", d.answer))}</div>` + wrongs;
    case "tf": return f("Statement", `<textarea name="q">${esc(d.q)}</textarea>`) + f("The statement is", `<div class="tq-radio"><label><input type="radio" name="tf" value="true" ${d.answer ? "checked" : ""}/> True</label><label><input type="radio" name="tf" value="false" ${d.answer ? "" : "checked"}/> False</label></div>`) + f("Explanation (shown after the answer)", `<textarea name="why">${esc(d.why || "")}</textarea>`);
    case "number": return f("Question", `<textarea name="q">${esc(d.q)}</textarea>`) + `<div class="two">${f("Right answer (a number)", val("answer", d.answer, 'inputmode="decimal"'))}${f("Unit (optional)", val("unit", d.unit || ""))}</div>`;
    case "decade": return f("Event", `<textarea name="q">${esc(d.q)}</textarea>`) + f("Decade (a year ending in 0, like 1970)", val("answer", d.answer, 'inputmode="numeric"'));
    case "toplist": return f("Question", `<textarea name="q">${esc(d.q)}</textarea>`) + f("Answers, best first (one per line; add other accepted spellings after a |, separated by commas)", `<textarea name="answers" class="tall">${esc((d.answers || []).map((a) => a.text + (a.aliases?.length ? " | " + a.aliases.join(", ") : "")).join("\n"))}</textarea>`) + `<label class="tq-radio"><input type="checkbox" name="ranked" ${d.ranked ? "checked" : ""}/> Earlier answers score more</label>`;
    case "timeline": return f("Title", val("q", d.q)) + f("Events, one per line as: year | event", `<textarea name="items" class="tall">${esc((d.items || []).map((i) => `${i.year} | ${i.text}`).join("\n"))}</textarea>`);
    default: return "";
  }
}
function readData(r, form) {
  const g = (n) => form.elements[n]?.value ?? "";
  const t = r.qtype; const out = {};
  if (t === "mc") Object.assign(out, { q: g("q"), answer: g("answer"), wrong: [g("w0"), g("w1"), g("w2")], difficulty: Number(g("difficulty")) });
  if (t === "emoji") Object.assign(out, { clue: g("clue"), answer: g("answer"), wrong: [g("w0"), g("w1"), g("w2")] });
  if (t === "tf") Object.assign(out, { q: g("q"), answer: form.elements.tf.value === "true", why: g("why") });
  if (t === "number") Object.assign(out, { q: g("q"), answer: g("answer"), unit: g("unit") });
  if (t === "decade") Object.assign(out, { q: g("q"), answer: Number(g("answer")) });
  if (t === "toplist") Object.assign(out, { q: g("q"), ranked: form.elements.ranked.checked, answers: g("answers").split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const [text, al] = l.split("|"); return { text: text.trim(), aliases: (al || "").split(",").map((s) => s.trim()).filter(Boolean) }; }) });
  if (t === "timeline") Object.assign(out, { q: g("q"), items: g("items").split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const i = l.indexOf("|"); return { year: Number(l.slice(0, i)), text: l.slice(i + 1).trim() }; }) });
  return out;
}
let modal = null;
async function openEdit(id) {
  const r = await api(`/api/trivia/questions/${encodeURIComponent(id)}`);
  closeModal();
  modal = document.createElement("div"); modal.className = "ev-modal tq-modal"; modal.dataset.id = id;
  document.body.appendChild(modal); paintModal(r);
}
function closeModal() { modal?.remove(); modal = null; }
function paintModal(r) {
  const [, sl] = STATUS[r.status];
  modal.innerHTML = `<div class="ev-modal-card" role="dialog" aria-label="Edit question ${esc(r.id)}">
    <h3>${esc(typeLabel(r.qtype))} <small>${esc(r.id)}</small> ${pill(STATUS[r.status])}</h3>
    ${r.review_note ? `<p class="tq-note">Note: ${esc(r.review_note)}</p>` : ""}
    <form class="tq-form" id="tqForm" novalidate>
      ${fieldsFor(r)}
      <div class="two">${f("Category", `<select name="genre">${META.genres.map((g) => `<option value="${g.id}"${g.id === r.genre ? " selected" : ""}>${esc(g.label)}</option>`).join("")}</select>`)}${f("Your note (optional)", val("note", r.review_note || ""))}</div>
      <div class="tq-actions"><button type="button" class="btn btn-primary" data-m="save" data-s="approved">Save and approve</button><button type="button" class="btn btn-outline" data-m="save">Save</button><button type="button" class="btn btn-danger" data-m="save" data-s="rejected">Reject</button><button type="button" class="btn btn-outline" data-m="close">Close</button></div>
    </form>
    <div class="tq-sec" id="tqVideo">${videoHtml(r)}</div></div>`;
}
function hostOptions(r, cur) { return META.hosts.map((h) => `<option value="${h.id}"${h.id === cur ? " selected" : ""}>${esc(h.name)}${h.id === r.suggested_host ? " · suggested" : ""}</option>`).join(""); }
function videoHtml(r) {
  const vs = r.video_status, h = r.host;
  const hostCard = (x) => (x ? `<div class="tq-host"><b>${esc(x.name)}</b><small>${esc(x.look)}</small></div>` : "");
  const say = `<p class="tq-say">Host says: “${esc(r.host_script)}”</p>`;
  const slot = r.video ? `<div class="tq-slot has"><video controls preload="metadata" playsinline src="${esc(r.video.url)}"></video></div>` : `<div class="tq-slot">The clip appears here when it's ready. You approve it before it can play anywhere.</div>`;
  let body = "";
  if (vs === "none" || vs === "rejected") {
    body = `${vs === "rejected" ? `<p class="tq-note">${esc(r.video_note || "The last clip was rejected.")}</p>` : ""}
      ${f("Host", `<select id="tqPersona">${hostOptions(r, r.suggested_host)}</select>`)}${hostCard(META.hosts.find((x) => x.id === r.suggested_host))}${say}
      ${f("Notes for the video maker (optional)", `<input id="tqVNote" placeholder="For example: funny, short" />`)}
      <div class="tq-actions"><button class="btn btn-primary" data-m="vreq">${vs === "rejected" ? "Request a new host video" : "Request host video"}</button></div>
      <p class="tq-note">Hosts are original GravCap characters, never real people. Requests are queued; the clip shows up here to preview.</p>`;
  } else if (vs === "queued") {
    body = `<p><span class="pill pill-warn">Queued</span> Waiting for the video maker${r.video_requested_by ? ` · asked by ${esc(r.video_requested_by)}` : ""}.</p>${say}
      ${f("Host", `<select id="tqPersona">${hostOptions(r, r.host_persona)}</select>`)}${hostCard(h)}
      <div class="tq-actions"><button class="btn btn-outline btn-sm" data-m="vpersona">Change host</button><button class="btn btn-outline btn-sm" data-m="vremove">Cancel request</button></div>
      <details style="margin-top:10px"><summary>I already have the clip: paste its link</summary><div class="two" style="margin-top:8px">${f("Link to the video (https)", `<input id="tqUrl" placeholder="https://…/clip.mp4" />`)}${f("Length in seconds", `<input id="tqSecs" inputmode="numeric" placeholder="12" />`)}</div><div class="tq-actions"><button class="btn btn-sm btn-primary" data-m="vattach">Attach clip</button></div></details>`;
  } else if (vs === "ready") {
    body = `<p><span class="pill pill-forest">Ready to review</span> ${h ? `Host: ${esc(h.name)}.` : ""} Press play, then approve or reject.</p>${say}
      ${f("If you reject: what to fix (optional)", `<input id="tqRNote" />`)}
      <div class="tq-actions"><button class="btn btn-primary" data-m="vapprove">Approve video</button><button class="btn btn-danger" data-m="vreject">Reject video</button><button class="btn btn-outline btn-sm" data-m="vremove">Remove</button></div>`;
  } else if (vs === "approved") {
    body = `<p><span class="pill pill-ok">Approved</span> ${h ? `${esc(h.name)} asks this question` : ""} ${r.status === "approved" ? "when host videos are on for a game." : "once you approve the question too."}</p>${say}
      <div class="tq-actions"><button class="btn btn-outline btn-sm" data-m="vremove">Remove this clip</button></div>`;
  }
  return `<h4>🎬 Host video ${pill(VSTATUS[vs])}</h4>${slot}${body}`;
}

async function modalAct(btn) {
  const id = modal.dataset.id, form = modal.querySelector("#tqForm");
  const cur = await api(`/api/trivia/questions/${encodeURIComponent(id)}`);
  const m = btn.dataset.m;
  const q = (s) => modal.querySelector(s)?.value ?? "";
  let r;
  try {
    if (m === "close") return closeModal();
    if (m === "save") {
      const body = { genre: form.elements.genre.value, data: readData(cur, form), review_note: form.elements.note.value };
      if (btn.dataset.s) body.status = btn.dataset.s;
      r = await api(`/api/trivia/questions/${encodeURIComponent(id)}`, { method: "PATCH", body });
      toast(btn.dataset.s === "approved" ? "Saved and approved." : btn.dataset.s === "rejected" ? "Saved and rejected." : "Saved.");
      if (btn.dataset.s) { closeModal(); await load(); return; }
    }
    if (m === "vreq") r = await api(`/api/trivia/questions/${encodeURIComponent(id)}/video-request`, { method: "POST", body: { persona: q("#tqPersona"), note: q("#tqVNote") } }), toast("Video requested. It's in the queue.");
    if (m === "vpersona") r = await api(`/api/trivia/questions/${encodeURIComponent(id)}/video-persona`, { method: "POST", body: { persona: q("#tqPersona") } }), toast("Host changed.");
    if (m === "vattach") r = await api(`/api/trivia/questions/${encodeURIComponent(id)}/video`, { method: "PUT", body: { url: q("#tqUrl"), secs: q("#tqSecs") } }), toast("Clip attached. Preview it below.");
    if (m === "vapprove") r = await api(`/api/trivia/questions/${encodeURIComponent(id)}/video-review`, { method: "POST", body: { decision: "approve" } }), toast("Video approved.");
    if (m === "vreject") r = await api(`/api/trivia/questions/${encodeURIComponent(id)}/video-review`, { method: "POST", body: { decision: "reject", note: q("#tqRNote") } }), toast("Video rejected.");
    if (m === "vremove") { if (!confirm("Remove this clip and its request?")) return; r = await api(`/api/trivia/questions/${encodeURIComponent(id)}/video`, { method: "DELETE" }); toast("Removed."); }
  } catch (e) { toast(e.message); return; }
  if (r) { paintModal(r); await load(); }
}

// ---------------- actions ----------------
async function setStatus(ids, status) {
  if (ids.length > 1 && status === "approved" && !confirm(`Approve ${ids.length} questions? They can then be used in games.`)) return;
  try {
    if (ids.length === 1) await api(`/api/trivia/questions/${encodeURIComponent(ids[0])}/status`, { method: "POST", body: { status } });
    else await api("/api/trivia/questions/bulk", { method: "POST", body: { ids, status } });
    toast(`${ids.length} question${ids.length === 1 ? "" : "s"} ${status === "approved" ? "approved" : status === "rejected" ? "rejected" : "set back to needs review"}.`);
    SEL = new Set(); await load();
  } catch (e) { toast(e.message); }
}
$v.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-tile],[data-act],[data-pg]"); if (!t) return;
  if (t.dataset.tile) {
    const k = t.dataset.tile; F = { ...F, page: 0, q: "", genre: "", qtype: "", origin: "", status: "", video: "" };
    if (k === "local_review") { F.origin = "local"; F.status = "needs_review"; } else if (k === "video_ready") F.video = "ready"; else if (k !== "all") F.status = k;
    return draw();
  }
  if (t.dataset.pg) { F.page += Number(t.dataset.pg); draw(); return window.scrollTo({ top: 0 }); }
  const a = t.dataset.act;
  if (a === "import") { try { t.disabled = true; const r = await api("/api/trivia/import", { method: "POST", body: {} }); toast(`${r.total} questions loaded.`); await load(); } catch (err) { toast(err.message); t.disabled = false; } }
  if (a === "clear") { F = { q: "", genre: "", qtype: "", origin: "", status: "", video: "", page: 0 }; draw(); }
  if (a === "selAll") { filtered().forEach((r) => SEL.add(r.id)); draw(); }
  if (a === "selNone") { SEL = new Set(); draw(); }
  if (a === "bulk") await setStatus([...SEL], t.dataset.s);
  if (a === "set") await setStatus([t.dataset.id], t.dataset.s);
  if (a === "edit") { try { await openEdit(t.dataset.id); } catch (err) { toast(err.message); } }
});
$v.addEventListener("change", (e) => {
  const el = e.target;
  if (el.dataset.f && el.tagName === "SELECT") { F[el.dataset.f] = el.value; F.page = 0; draw(); }
  if (el.dataset.sel) { el.checked ? SEL.add(el.dataset.sel) : SEL.delete(el.dataset.sel); draw(); }
  if (el.dataset.act === "selPage") { const rows = filtered().slice(F.page * PAGE, F.page * PAGE + PAGE); rows.forEach((r) => (el.checked ? SEL.add(r.id) : SEL.delete(r.id))); draw(); }
});
let tq; $v.addEventListener("input", (e) => {
  if (e.target.dataset.f !== "q") return;
  clearTimeout(tq); tq = setTimeout(() => { F.q = e.target.value.trim(); F.page = 0; const pos = e.target.selectionStart; draw(); const i = $v.querySelector('[data-f="q"]'); i.focus(); i.setSelectionRange(pos, pos); }, 200);
});
document.addEventListener("click", (e) => {
  if (!modal) return;
  if (e.target === modal) return closeModal();
  const b = e.target.closest("[data-m]"); if (b && modal.contains(b)) modalAct(b);
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });

load().catch((e) => { $v.innerHTML = `<div class="tq-empty"><h2>Owners only</h2><p>${esc(e.message || "This page is for owners.")}</p><a class="btn btn-primary" href="/">Back office</a></div>`; });
