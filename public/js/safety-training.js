// Staff: watch a safety module, take the quiz, sign, celebrate or retake.
// Owners and managers also get a completion dashboard and a module editor.
import { api, esc, toast, signOut } from "./common.js";
import { openVideo, videoCaption, PLAY_ICON } from "./shared/step-video.js";
import { howtoCardHtml, bindHowto, replaceDialog } from "./shared/howto-video.js";

const view = document.getElementById("view");
const tabs = document.getElementById("tabs");
document.getElementById("signOutBtn").addEventListener("click", signOut);

let me = null;
const isAdmin = () => me && me.role === "admin";

function hash() {
  const h = location.hash.replace(/^#/, "");
  const q = new URLSearchParams(h.includes("=") && !h.includes("/") ? h.replace("&", "&&") : "");
  // patterns: mine | dashboard | modules | m/12 | edit/12 | new
  if (!h || h === "mine") return { r: "mine" };
  if (h === "dashboard" || h === "admin") return { r: "dashboard" };
  if (h === "modules") return { r: "modules" };
  if (h === "new") return { r: "edit", id: null };
  const m = /^(m|edit)\/(\d+)$/.exec(h);
  if (m) return { r: m[1] === "m" ? "take" : "edit", id: +m[2] };
  return { r: "mine" };
}

function drawTabs(active) {
  if (!isAdmin()) { tabs.hidden = true; tabs.innerHTML = ""; return; }
  tabs.hidden = false;
  const items = [["mine", "My training"], ["dashboard", "Dashboard"], ["modules", "Modules"]];
  tabs.innerHTML = items.map(([r, l]) => `<a class="rb-tab${active === r ? " active" : ""}" href="#${r}">${esc(l)}</a>`).join("");
}

async function boot() {
  const r = await api("/api/me");
  if (!r.user) { location.href = "/login.html"; return; }
  me = r.user;
  document.getElementById("adminLink").hidden = !isAdmin();
  window.addEventListener("hashchange", route);
  route();
}

async function route() {
  const { r, id } = hash();
  window.scrollTo(0, 0);
  view.innerHTML = `<p class="muted">Loading…</p>`;
  try {
    if (r === "take") { drawTabs("mine"); await takeView(id); }
    else if (r === "dashboard" && isAdmin()) { drawTabs("dashboard"); await dashView(); }
    else if (r === "modules" && isAdmin()) { drawTabs("modules"); await modulesView(); }
    else if (r === "edit" && isAdmin()) { drawTabs("modules"); await editView(id); }
    else { drawTabs("mine"); await mineView(); }
  } catch (e) {
    view.innerHTML = `<div class="card"><p class="error-text">${esc(e.message)}</p><p><a class="btn btn-outline btn-sm" href="#mine">Back</a></p></div>`;
  }
}

function statusPill(m) {
  if (m.status === "passed") return `<span class="pill pill-ok">Passed${m.passed_score != null ? ` · ${m.passed_score}%` : ""}</span>`;
  if (m.needs_retake) return `<span class="pill pill-warn">Needs a retake</span>`;
  if (m.last_attempt && m.last_attempt.finished_at && !m.last_attempt.passed) return `<span class="pill pill-alert">Quiz not passed</span>`;
  if (m.watched) return `<span class="pill pill-neutral">Watched · quiz due</span>`;
  return `<span class="pill pill-alert">Assigned</span>`;
}

async function mineView() {
  const d = await api("/api/safety/me");
  if (!d.modules.length) {
    view.innerHTML = `<div class="rb-head"><div><h2 class="rb-title">Safety Training</h2>
      <p class="st-lead">No modules are assigned to you right now. When your manager adds you to a position, the training that goes with it will show up here.</p></div></div>
      <div class="empty-state"><strong>Nothing assigned yet</strong>Food, brew, and bar safety modules are assigned by job.</div>`;
    return;
  }
  const pending = d.pending;
  view.innerHTML = `<div class="rb-head"><div><h2 class="rb-title">Safety Training</h2>
    <p class="st-lead">${pending ? `${pending} module${pending === 1 ? "" : "s"} still to complete. Watch the video, take the quiz, and sign your result.` : "You're up to date. You can reopen a module any time to review it."}</p></div></div>
    <div class="st-grid">${d.modules.map((m) => `<article class="st-card">
      <div class="st-card-top"><div><h3>${esc(m.title)}</h3><p>${esc(m.description || "")}</p></div>${statusPill(m)}</div>
      <div class="row-actions"><a class="btn ${m.status === "passed" ? "btn-outline" : "btn-primary"}" href="#m/${m.id}">${m.status === "passed" ? "Review" : m.needs_retake ? "Retake" : m.last_attempt && !m.last_attempt.passed ? "Continue" : "Open"}</a></div>
    </article>`).join("")}</div>`;
}

function moduleVideos(mod) {
  if (mod && mod.videos && mod.videos.length) return mod.videos;
  return mod && mod.video ? [mod.video] : [];
}

function videoBox(mod, { editable = false, defaultVideo = null, defaultVideos = null, heading = "Training video" } = {}) {
  const list = moduleVideos(mod);
  const defs = defaultVideos || mod.default_videos || (defaultVideo ? [defaultVideo] : []);
  if (!list.length) {
    if (!editable) return `<p class="muted">No video is attached to this module yet.</p>`;
    return `<div class="st-video">${howtoCardHtml(null, { editable: true, defaultVideo: defs[0] || null, heading })}</div>`;
  }
  return list.map((v, i) => `<div class="st-video">${howtoCardHtml(v, {
    editable,
    defaultVideo: defs[i] || (i === 0 ? defaultVideo : null) || null,
    heading: list.length > 1 ? `${heading} ${i + 1} of ${list.length}` : heading
  })}</div>`).join("");
}

function bindModuleVideos(root, mod, extra = {}) {
  const list = moduleVideos(mod);
  root.querySelectorAll("[data-howto]").forEach((el, i) => {
    bindHowto(el, {
      srcFor: extra.srcFor || ((v) => {
        if (mod.id) return `/api/safety/modules/${mod.id}/video?slot=${i}`;
        if (v && v.kind === "asset" && v.asset_key) return `/videos/${v.asset_key}.mp4`;
        return "";
      }),
      label: (list[i] && list[i].title) || mod.title,
      theme: "light",
      editable: !!extra.editable,
      getVideo: () => moduleVideos(mod)[i] || null,
      onReplace: extra.onReplace ? (video) => extra.onReplace(video, i) : undefined,
      onRemove: extra.onRemove ? () => extra.onRemove(i) : undefined,
      onDefault: extra.onDefault ? () => extra.onDefault(i) : undefined
    });
  });
}

async function takeView(id) {
  const mod = await api(`/api/safety/modules/${id}`);
  const go = (step, extra = {}) => renderTake(mod, step, extra);

  // If they just finished a signed attempt in this navigation, show result.
  const last = mod.last_attempt;
  const signedThis = last && last.signed_at && last.content_version === mod.content_version && last.finished_at;
  if (mod.status === "passed" && signedThis && last.passed) return go("celebrate", { result: last });
  if (signedThis && last.passed === false) return go("fail", { result: last });
  if (last && last.finished_at && !last.signed_at && last.content_version === mod.content_version) return go("sign", { result: last });
  if (mod.watched) return go("quiz");
  return go("watch");
}

function renderTake(mod, step, extra) {
  const back = `<a class="rb-back" href="#mine">‹ Safety Training</a>`;
  const head = `${back}<div class="rb-head"><div><h2 class="rb-title">${esc(mod.title)}</h2><p class="st-lead">${esc(mod.description || "")} Pass is ${mod.pass_threshold}%. This is a starter overview, not a certification.</p></div></div>`;

  if (step === "celebrate") {
    const r = extra.result;
    view.innerHTML = `${back}<div class="st-celebrate" role="status"><div class="st-burst"></div>
      <div class="st-score">${esc(String(r.score))}%</div>
      <h2>You passed ${esc(mod.title)}</h2>
      <p>Nice work. Your signed result is on file, with the date and time you finished. You can reopen this any time to review it.</p>
      <a class="btn btn-primary" href="#mine">Back to my training</a>
    </div>`;
    return;
  }

  if (step === "fail") {
    const r = extra.result;
    const missed = r.missed || [];
    view.innerHTML = `${head}<div class="st-fail">
      <h3>Not quite — ${esc(String(r.score))}% (pass is ${mod.pass_threshold}%)</h3>
      <p>Your signed attempt is on file. Review the questions you missed, then retake the quiz when you're ready.</p>
      <div class="st-missed">${missed.map((q) => `<fieldset class="st-q is-wrong"><legend>${esc(q.prompt)}</legend>
        ${(q.choices || []).map((c, i) => `<div class="${i === q.answer ? "is-right" : i === q.chosen ? "is-picked" : ""}">${i === q.answer ? "Correct: " : i === q.chosen ? "Your answer: " : ""}${esc(c)}</div>`).join("")}
      </fieldset>`).join("") || "<p>Review the video and try again.</p>"}</div>
      <div class="row-actions"><button class="btn btn-primary" type="button" data-retake>Retake the quiz</button>
        <a class="btn btn-outline" href="#mine">Back</a></div>
    </div>`;
    view.querySelector("[data-retake]").addEventListener("click", async () => {
      try {
        await api(`/api/safety/modules/${mod.id}/watched`, { method: "POST", body: {} });
        const fresh = await api(`/api/safety/modules/${mod.id}`);
        renderTake(fresh, "quiz", {});
      } catch (e) { toast(e.message); }
    });
    return;
  }

  if (step === "sign") {
    const r = extra.result;
    view.innerHTML = `${head}<div class="st-sign">
      <h3>${r.passed ? "You passed" : "Quiz finished"} — ${esc(String(r.score))}%</h3>
      <p>${esc(mod.attestation)}</p>
      <form id="stSign">
        <label class="filter-field"><span>Your full name (typed)</span><input class="input-control" name="typed_name" value="${esc(me.name)}" maxlength="80" required /></label>
        <label class="hr-check"><input type="checkbox" name="esign" required /><span>I agree to sign this electronically. My typed name has the same effect as a handwritten signature.</span></label>
        <p class="error-text" data-error hidden></p>
        <div class="row-actions"><button class="btn btn-primary" type="submit">Sign and finish</button></div>
      </form>
    </div>`;
    view.querySelector("#stSign").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.currentTarget, err = f.querySelector("[data-error]"); err.hidden = true;
      try {
        const signed = await api(`/api/safety/attempts/${r.attempt_id}/sign`, { method: "POST", body: { typed_name: f.typed_name.value, esign: f.esign.checked } });
        renderTake(mod, signed.passed ? "celebrate" : "fail", { result: { ...r, ...signed } });
      } catch (ex) { err.textContent = ex.message; err.hidden = false; }
    });
    return;
  }

  if (step === "quiz") {
    const quiz = mod.quiz || [];
    view.innerHTML = `${head}${videoBox(mod)}
      <form id="stQuiz" class="st-quiz">
        <h3>Quiz</h3>
        <p class="muted">Pass is ${mod.pass_threshold}%. Answer every question.</p>
        ${quiz.map((q, i) => `<fieldset class="st-q"><legend>${i + 1}. ${esc(q.prompt)}</legend>
          ${q.choices.map((c, n) => `<label class="st-choice"><input type="radio" name="${esc(q.id)}" value="${n}" required /> <span>${esc(c)}</span></label>`).join("")}
        </fieldset>`).join("")}
        <div class="row-actions"><button class="btn btn-primary" type="submit">Submit quiz</button></div>
      </form>`;
    bindModuleVideos(view, mod);
    view.querySelector("#stQuiz").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      const answers = {};
      for (const q of quiz) answers[q.id] = fd.get(q.id);
      const btn = e.currentTarget.querySelector("[type=submit]");
      btn.disabled = true;
      try {
        const result = await api(`/api/safety/modules/${mod.id}/quiz`, { method: "POST", body: { answers } });
        renderTake(mod, "sign", { result });
      } catch (ex) { toast(ex.message); btn.disabled = false; }
    });
    return;
  }

  // watch
  const nVideos = moduleVideos(mod).length;
  view.innerHTML = `${head}${videoBox(mod)}
    <p>${nVideos > 1 ? "Watch both videos, in order, then continue to the quiz. You can reopen them any time." : "Watch the video, then continue to the quiz. You can reopen the video any time."}</p>
    <div class="row-actions">
      ${nVideos === 1 ? `<button class="btn btn-outline" type="button" data-howto-play>Play video</button>` : ""}
      <button class="btn btn-primary" type="button" data-continue>${nVideos > 1 ? "I've watched both — continue to the quiz" : "I've watched this — continue to the quiz"}</button>
    </div>`;
  bindModuleVideos(view, mod);
  view.querySelector("[data-continue]").addEventListener("click", async (b) => {
    const btn = view.querySelector("[data-continue]");
    btn.disabled = true;
    try {
      await api(`/api/safety/modules/${mod.id}/watched`, { method: "POST", body: {} });
      const fresh = await api(`/api/safety/modules/${mod.id}`);
      renderTake(fresh, "quiz", {});
    } catch (e) { toast(e.message); btn.disabled = false; }
  });
}

// ---------------- admin dashboard ----------------
async function dashView() {
  const d = await api("/api/safety/admin/dashboard");
  let q = "", mod = "all", status = "all";
  const draw = () => {
    const rows = d.rows.filter((r) => {
      if (mod !== "all" && String(r.module_id) !== mod) return false;
      if (status === "pending" && r.passed) return false;
      if (status === "passed" && !r.passed) return false;
      if (q && !`${r.name} ${r.position} ${r.module}`.toLowerCase().includes(q.toLowerCase())) return false;
      return true;
    });
    view.innerHTML = `<div class="rb-head"><div><h2 class="rb-title">Safety training dashboard</h2>
      <p class="st-lead">Who has been assigned, who has watched, scored, signed, and when. Export a CSV for personnel files.</p></div>
      <a class="btn btn-outline" href="/api/safety/admin/export.csv">Download CSV</a></div>
      <div class="st-totals">
        <div><b>${d.totals.assigned}</b><span>Assignments</span></div>
        <div><b>${d.totals.passed}</b><span>Passed</span></div>
        <div><b>${d.totals.pending}</b><span>Still open</span></div>
      </div>
      <div class="st-filters">
        <label class="filter-field"><span>Search</span><input class="input-control" id="stQ" type="search" value="${esc(q)}" placeholder="Name or module" /></label>
        <label class="filter-field"><span>Module</span><select class="input-control" id="stMod"><option value="all">All</option>${d.modules.map((m) => `<option value="${m.id}"${String(m.id) === mod ? " selected" : ""}>${esc(m.title)}</option>`).join("")}</select></label>
        <label class="filter-field"><span>Status</span><select class="input-control" id="stSt"><option value="all">All</option><option value="pending"${status === "pending" ? " selected" : ""}>Not yet passed</option><option value="passed"${status === "passed" ? " selected" : ""}>Passed</option></select></label>
      </div>
      <div class="card st-dash"><table><thead><tr><th>Person</th><th>Module</th><th>Assigned</th><th>Watched</th><th>Score</th><th>Signed</th><th>Date</th></tr></thead>
      <tbody>${rows.map((r) => `<tr>
        <td><b>${esc(r.name)}</b><div class="small muted">${esc((r.groups || []).join(", ") || r.role)}${r.position ? " · " + esc(r.position) : ""}</div></td>
        <td>${esc(r.module)}${r.needs_retake ? ` <span class="pill pill-warn">Retake</span>` : ""}</td>
        <td>Yes</td>
        <td>${r.watched ? "Yes" : "—"}</td>
        <td>${r.score == null ? "—" : `${r.score}%${r.passed ? " · pass" : ""}`}</td>
        <td>${r.signed ? `Yes${r.signature_name ? ` · ${esc(r.signature_name)}` : ""}` : "—"}</td>
        <td>${esc((r.date || "").replace("T", " ").slice(0, 16) || "—")}</td>
      </tr>`).join("") || `<tr><td colspan="7">No rows match.</td></tr>`}</tbody></table></div>`;
    view.querySelector("#stQ").addEventListener("input", (e) => { q = e.target.value; draw(); view.querySelector("#stQ").focus(); });
    view.querySelector("#stMod").addEventListener("change", (e) => { mod = e.target.value; draw(); });
    view.querySelector("#stSt").addEventListener("change", (e) => { status = e.target.value; draw(); });
  };
  draw();
}

async function modulesView() {
  const d = await api("/api/safety/admin/modules");
  view.innerHTML = `<div class="rb-head"><div><h2 class="rb-title">Safety modules</h2>
    <p class="st-lead">Replace a video, edit the quiz, change who is auto-assigned, or add a module. When a video or quiz changes, you can reassign it so people take the new version.</p></div>
    <a class="btn btn-primary" href="#new">+ Add a module</a></div>
    <div class="st-grid">${d.modules.map((m) => `<article class="st-card"${m.active ? "" : " style=\"opacity:.65\""}>
      <div class="st-card-top"><div><h3>${esc(m.title)}</h3><p>${esc(m.description || "")}</p></div>
        <div class="st-meta">${m.builtin ? `<span class="pill pill-forest">Starter</span>` : `<span class="pill pill-neutral">Custom</span>`}${m.active ? "" : `<span class="pill pill-neutral">Archived</span>`}<span class="pill pill-neutral">Pass ${m.pass_threshold}%</span></div>
      </div>
      <div class="small muted" style="margin-bottom:8px;">Auto-assigned to: ${m.targets.length ? m.targets.map((t) => esc(labelTarget(t, d))).join(", ") : "nobody yet"}</div>
      <div class="row-actions"><a class="btn btn-forest btn-sm" href="#edit/${m.id}">Edit</a></div>
    </article>`).join("")}</div>`;
}

function labelTarget(t, d) {
  if (t.type === "group") return (d.groups.find((g) => g.key === t.value) || {}).label || t.value;
  if (t.type === "role") return (d.roles.find((g) => g.key === t.value) || {}).label || t.value;
  return `Position: ${t.value}`;
}

async function editView(id) {
  const catalog = await api("/api/safety/admin/modules");
  const peopleDash = await api("/api/safety/admin/dashboard");
  let existing = id ? catalog.modules.find((m) => m.id === id) : null;
  if (id && !existing) throw new Error("That module isn't here.");
  const st = existing ? structuredClone(existing) : {
    title: "", description: "", pass_threshold: catalog.default_pass_threshold, quiz: [blankQ()], targets: [], video: null, builtin: false, active: true, content_version: 1
  };
  if (!st.quiz.length) st.quiz = [blankQ()];

  const draw = (note = "") => {
    view.innerHTML = `<a class="rb-back" href="#modules">‹ Modules</a>
      <div class="rb-head"><div><h2 class="rb-title">${existing ? `Edit ${esc(st.title)}` : "New safety module"}</h2>
        <p class="st-lead">Videos can be the GravCap default, a clip you upload, or a YouTube link. The quiz should match the video. Pass threshold defaults to 80%.</p></div></div>
      <form class="st-mod-edit" id="stEdit">
        <label class="filter-field"><span>Title</span><input class="input-control" name="title" value="${esc(st.title)}" required maxlength="120" /></label>
        <label class="filter-field"><span>Description</span><textarea class="input-control" name="description" rows="2" maxlength="400">${esc(st.description || "")}</textarea></label>
        <label class="filter-field" style="max-width:160px;"><span>Pass threshold (%)</span><input class="input-control" name="pass_threshold" type="number" min="1" max="100" value="${esc(st.pass_threshold)}" /></label>
        <h3 class="rb-h3">Video</h3>
        ${videoBox(st, { editable: true, defaultVideo: existing && existing.default_video ? existing.default_video : null, defaultVideos: existing && existing.default_videos ? existing.default_videos : [], heading: "Module video" })}
        <h3 class="rb-h3">Quiz</h3>
        <p class="muted">Edits save as you go. Keep at least one question; pass is 80% of however many there are.</p>
        <div id="stQs">${st.quiz.map((q, i) => qEditHtml(q, i)).join("")}</div>
        <p><button class="btn btn-outline btn-sm" type="button" data-addq>+ Add a question</button></p>
        <p class="muted" data-quiz-status></p>
        <h3 class="rb-h3">Auto-assign to</h3>
        <p class="muted">New hires and anyone who moves into one of these jobs will get this module automatically. If they leave a job, unstarted modules for that job are dropped. Completed history is kept.</p>
        <div id="stTargets">${(st.targets.length ? st.targets : []).map((t, i) => targetRow(t, i, catalog)).join("")}</div>
        <p><button class="btn btn-outline btn-sm" type="button" data-addt>+ Add a rule</button></p>
        ${note ? `<div class="st-reassign" data-reassign>${note}</div>` : ""}
        <p class="error-text" data-error hidden></p>
        <div class="row-actions">
          <button class="btn btn-primary" type="submit">Save</button>
          ${existing && !existing.builtin ? `<button class="btn btn-danger" type="button" data-del>Delete module</button>` : ""}
          ${existing && existing.builtin ? `<button class="btn btn-outline" type="button" data-archive>${st.active ? "Archive" : "Restore"}</button>` : ""}
        </div>
      </form>`;
    bindEditor(catalog, peopleDash, st, existing, draw);
  };
  draw();
}

function blankQ() { return { id: "", prompt: "", choices: ["", "", "", ""], answer: 0 }; }

function qEditHtml(q, i) {
  return `<div class="st-q-edit" data-qi="${i}">
    <div class="st-card-top"><strong>Question ${i + 1}</strong>
      <button class="btn-link" type="button" data-delq="${i}">Remove</button></div>
    <label class="filter-field"><span>Prompt</span><textarea class="input-control" data-qp rows="2">${esc(q.prompt)}</textarea></label>
    <div class="st-choices">${(q.choices || []).map((c, n) => `<label class="st-choice"><input type="radio" name="ans-${i}" value="${n}"${q.answer === n ? " checked" : ""} /> <input class="input-control" data-qc="${n}" value="${esc(c)}" placeholder="Choice ${n + 1}" /></label>`).join("")}</div>
  </div>`;
}

function targetRow(t, i, catalog) {
  const type = t.type || "group";
  return `<div class="st-map-row" data-ti="${i}">
    <select class="input-control" data-tt>
      <option value="group"${type === "group" ? " selected" : ""}>Group</option>
      <option value="role"${type === "role" ? " selected" : ""}>Role</option>
      <option value="position"${type === "position" ? " selected" : ""}>Position (job title)</option>
    </select>
    ${type === "group" ? `<select class="input-control" data-tv>${catalog.groups.map((g) => `<option value="${esc(g.key)}"${t.value === g.key ? " selected" : ""}>${esc(g.label)}</option>`).join("")}</select>`
      : type === "role" ? `<select class="input-control" data-tv>${catalog.roles.map((g) => `<option value="${esc(g.key)}"${t.value === g.key ? " selected" : ""}>${esc(g.label)}</option>`).join("")}</select>`
      : `<input class="input-control" data-tv value="${esc(t.value || "")}" placeholder="e.g. Line Cook" />`}
    <button class="btn-link" type="button" data-delt="${i}">Remove</button>
  </div>`;
}

function readForm(st) {
  const f = view.querySelector("#stEdit");
  st.title = f.title.value;
  st.description = f.description.value;
  st.pass_threshold = +f.pass_threshold.value;
  st.quiz = [...view.querySelectorAll("[data-qi]")].map((el) => {
    const choices = [...el.querySelectorAll("[data-qc]")].map((i) => i.value);
    const ans = el.querySelector("input[type=radio]:checked");
    return { id: "", prompt: el.querySelector("[data-qp]").value, choices, answer: ans ? +ans.value : 0 };
  });
  st.targets = [...view.querySelectorAll("[data-ti]")].map((el) => ({ type: el.querySelector("[data-tt]").value, value: el.querySelector("[data-tv]").value }));
}

function bindEditor(catalog, peopleDash, st, existing, draw) {
  const form = view.querySelector("#stEdit");
  let quizTimer = 0;
  const quizReady = () => st.quiz.every((q) => String(q.prompt || "").trim() && (q.choices || []).filter((c) => String(c || "").trim()).length >= 2);
  const persistQuiz = async () => {
    const status = view.querySelector("[data-quiz-status]");
    if (!existing) { if (status) status.textContent = "Questions save when you create the module."; return; }
    if (!quizReady()) { if (status) status.textContent = "Finish the question to save."; return; }
    try {
      const saved = await api(`/api/safety/admin/modules/${existing.id}`, { method: "PUT", body: { quiz: st.quiz } });
      existing = saved.module;
      st.quiz = saved.module.quiz;
      if (status) status.textContent = "Quiz saved.";
      if (saved.needs_reassign && !view.querySelector("[data-reassign]")) {
        const box = document.createElement("div");
        box.className = "st-reassign";
        box.dataset.reassign = "";
        box.innerHTML = reassignHtml(saved.module, peopleDash);
        (status || view.querySelector("#stQs")).after(box);
        box.querySelector("[data-skip-reassign]")?.addEventListener("click", () => { location.hash = "#modules"; });
        box.querySelector("[data-go-reassign]")?.addEventListener("click", () => view.querySelector("[data-go-reassign]")?.click());
        // re-bind reassign on the form's existing handlers by redrawing once
        draw(reassignHtml(saved.module, peopleDash));
      }
    } catch (e) { if (status) status.textContent = e.message; toast(e.message); }
  };
  const queueQuizSave = () => { readForm(st); clearTimeout(quizTimer); quizTimer = setTimeout(persistQuiz, 700); };
  view.querySelector("[data-addq]")?.addEventListener("click", () => { readForm(st); st.quiz.push(blankQ()); draw(); });
  view.querySelectorAll("[data-delq]").forEach((b) => b.addEventListener("click", () => { readForm(st); st.quiz.splice(+b.dataset.delq, 1); if (!st.quiz.length) st.quiz = [blankQ()]; draw(); persistQuiz(); }));
  view.querySelector("#stQs")?.addEventListener("input", queueQuizSave);
  view.querySelector("#stQs")?.addEventListener("change", queueQuizSave);
  view.querySelector("[data-addt]")?.addEventListener("click", () => { readForm(st); st.targets.push({ type: "group", value: "cook" }); draw(); });
  view.querySelectorAll("[data-delt]").forEach((b) => b.addEventListener("click", () => { readForm(st); st.targets.splice(+b.dataset.delt, 1); draw(); }));
  view.querySelectorAll("[data-tt]").forEach((s) => s.addEventListener("change", () => { readForm(st); draw(); }));
  const applyModule = (r, { quizToast } = {}) => {
    existing = r.module;
    st.video = r.module.video;
    st.videos = r.module.videos || (r.module.video ? [r.module.video] : []);
    const bits = [];
    if (r.needs_reassign) bits.push(reassignHtml(r.module, peopleDash));
    draw(bits.filter(Boolean).join(""));
    if (quizToast) toast(quizToast);
  };
  const persistSlot = async (slot, body, okMsg) => {
    if (!existing) {
      const list = moduleVideos(st).slice();
      if (body.restore_default && st.default_videos && st.default_videos[slot]) list[slot] = st.default_videos[slot];
      else if (body.video === null) list.splice(slot, 1);
      else if (body.video) { if (slot < list.length) list[slot] = body.video; else list.push(body.video); }
      st.videos = list;
      st.video = list[0] || null;
      draw();
      return;
    }
    const r = await api(`/api/safety/admin/modules/${existing.id}/video`, { method: "POST", body: { slot, ...body } });
    applyModule(r, { quizToast: okMsg });
  };
  bindModuleVideos(view, st, {
    editable: true,
    async onReplace(video, slot) { readForm(st); await persistSlot(slot, { video }, "Video saved."); },
    async onRemove(slot) { readForm(st); await persistSlot(slot, { video: null }, "Video removed."); },
    async onDefault(slot) {
      readForm(st);
      if (!existing) {
        const defs = (existing && existing.default_videos) || st.default_videos || [];
        if (defs[slot]) { const list = moduleVideos(st).slice(); list[slot] = defs[slot]; st.videos = list; st.video = list[0] || null; draw(); }
        return;
      }
      const r = await api(`/api/safety/admin/modules/${existing.id}/video`, { method: "POST", body: { slot, restore_default: true } });
      applyModule(r, { quizToast: "Default video restored." });
    }
  });
  // Video replace on each slot saves immediately.
  // Override replace to stay local (the default howto replaceDialog calls onReplace).
  view.querySelector("[data-del]")?.addEventListener("click", async () => {
    if (!confirm("Delete this module and its assignments? Attempt history is removed too.")) return;
    try { await api(`/api/safety/admin/modules/${existing.id}`, { method: "DELETE" }); toast("Deleted."); location.hash = "#modules"; } catch (e) { toast(e.message); }
  });
  view.querySelector("[data-archive]")?.addEventListener("click", async () => {
    try {
      await api(`/api/safety/admin/modules/${existing.id}`, { method: "PUT", body: { title: st.title, description: st.description, pass_threshold: st.pass_threshold, quiz: st.quiz, active: !st.active } });
      toast(st.active ? "Archived." : "Restored."); location.hash = "#modules";
    } catch (e) { toast(e.message); }
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    readForm(st);
    const err = form.querySelector("[data-error]"); err.hidden = true;
    const body = { title: st.title, description: st.description, pass_threshold: st.pass_threshold, quiz: st.quiz };
      if (!existing && st.video) body.video = st.video;
    try {
      const saved = existing
        ? await api(`/api/safety/admin/modules/${existing.id}`, { method: "PUT", body })
        : await api("/api/safety/admin/modules", { method: "POST", body });
      const mid = saved.module.id;
      await api(`/api/safety/admin/modules/${mid}/targets`, { method: "PUT", body: { targets: st.targets.filter((t) => t.value) } });
      if (saved.needs_reassign) {
        st.video = saved.module.video;
        st.videos = saved.module.videos || (saved.module.video ? [saved.module.video] : []);
        st.quiz = saved.module.quiz;
        existing = saved.module;
        draw(reassignHtml(saved.module, peopleDash));
        toast("Saved. Choose who should retake the new version.");
      } else {
        toast("Saved.");
        location.hash = "#modules";
      }
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  });
  view.querySelector("[data-skip-reassign]")?.addEventListener("click", () => { location.hash = "#modules"; });
  view.querySelector("[data-go-reassign]")?.addEventListener("click", async () => {
    const scope = view.querySelector("[name=re_scope]").value;
    const body = { scope };
    if (scope === "selected") body.user_ids = [...view.querySelectorAll("[data-uid]:checked")].map((i) => +i.value);
    if (scope === "group" || scope === "position" || scope === "role") body.target_value = view.querySelector("[name=re_value]").value;
    try {
      const r = await api(`/api/safety/admin/modules/${existing.id}/reassign`, { method: "POST", body });
      toast(`Reassigned to ${r.count} ${r.count === 1 ? "person" : "people"}.`);
      location.hash = "#dashboard";
    } catch (e) { toast(e.message); }
  });
}

function reassignHtml(mod, dash) {
  const assigned = dash.rows.filter((r) => r.module_id === mod.id);
  const people = dash.people;
  return `<h3>The video or quiz changed</h3>
    <p>Assign the new version so people take it again? Earlier signed attempts stay in the history.</p>
    <label class="filter-field"><span>Reassign to</span>
      <select class="input-control" name="re_scope">
        <option value="assigned">Everyone currently assigned (${assigned.length})</option>
        <option value="group">A staff group</option>
        <option value="position">A job title</option>
        <option value="selected">Selected people</option>
      </select>
    </label>
    <label class="filter-field" style="margin-top:8px;"><span>Group or job title</span>
      <input class="input-control" name="re_value" placeholder="cook, or Line Cook" />
    </label>
    <div style="margin-top:8px;max-height:200px;overflow:auto;">${people.map((p) => `<label class="st-choice"><input type="checkbox" data-uid value="${p.id}" /> ${esc(p.name)}${p.position ? ` <span class="muted">· ${esc(p.position)}</span>` : ""}</label>`).join("")}</div>
    <div class="row-actions" style="margin-top:10px;"><button class="btn btn-primary" type="button" data-go-reassign>Reassign now</button>
      <button class="btn btn-outline" type="button" data-skip-reassign>Not now</button></div>`;
}

boot().catch((e) => { view.innerHTML = `<p class="error-text">${esc(e.message)}</p>`; });
