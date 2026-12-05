// Trivia night (owner only): schedule special trivia nights (date, start and end time in Eastern, game format, topic). Inside a
// night's window the bar TVs run it; at any other time they run the normal GravCap Quickfire.
import { api, esc, toast } from "./common.js";

const $v = document.getElementById("tnView");
let D = null, H = null, modal = null, chk = null;

const dayLabel = (ymd, long = false) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { weekday: long ? "long" : "short", month: long ? "long" : "short", day: "numeric", timeZone: "UTC" });
const fmt = (id) => D.formats.find((x) => x.id === id);
const f = (label, inner, cls = "") => `<label class="ev-f ${cls}"><span>${label}</span>${inner}</label>`;

async function load() { [D, H] = await Promise.all([api("/api/trivia/nights"), api("/api/trivia/hours")]); draw(); }

function warnHtml(c) {
  if (!c || c.level === "ok") return c ? `<div class="tn-check ok">✓ ${esc(c.message)}</div>` : "";
  return `<div class="tn-check ${c.level}">${c.level === "thin" ? "⚠ " : "ℹ "}${esc(c.message)}</div>`;
}
function card(n) {
  const live = n.status === "live";
  return `<article class="tn-card ${live ? "live" : ""}" data-id="${n.id}">
    <div class="tn-date"><b>${esc(dayLabel(n.date))}</b>${live ? `<span class="pill pill-ok">● On the bar TVs now</span>` : ""}</div>
    <div class="tn-main"><h3>${esc(n.name)}</h3>
      <div class="tn-facts"><span>🕖 ${esc(n.when)}</span><span>${n.format_icon} ${esc(n.format_name)}${n.questions ? ` · ${n.questions} questions` : ""}</span><span>🎯 ${esc(n.genre_label)}</span></div>
      ${warnHtml(n.check)}</div>
    <div class="tn-acts"><button class="btn btn-outline btn-sm" data-act="edit" data-id="${n.id}">Edit</button><button class="btn btn-danger btn-sm" data-act="del" data-id="${n.id}">Delete</button></div>
  </article>`;
}
function draw() {
  const upcoming = D.nights.filter((n) => n.status !== "past"), past = D.nights.filter((n) => n.status === "past").reverse();
  const next = upcoming.find((n) => n.status === "upcoming");
  const clock = (ms) => new Date(ms).toLocaleString("en-US", { weekday: "long", hour: "numeric", minute: "2-digit", timeZone: "America/Detroit" });
  const status = D.live
    ? `<div class="tn-status live"><div><span class="pill pill-ok">● Live now</span><h2>${esc(D.live.name)}</h2><p>${D.live.format_icon} ${esc(D.live.format_name)} · ${esc(D.live.genre_label)} · until ${esc(D.live.end ? D.live.when.split(" – ")[1] : "")}. The bar TVs are running this night. When it ends and the current game finishes, they go back to Quickfire.</p></div></div>`
    : `<div class="tn-status ${H.configured && !H.open_now ? "closed" : ""}"><div><span class="pill pill-neutral">${H.configured && !H.open_now ? "Closed" : "Normal"}</span><h2>${H.configured && !H.open_now ? "Trivia is on its idle screen" : "GravCap Quickfire is running"}</h2><p>${H.configured && !H.open_now ? `<b>The bar is closed right now</b>, so the TVs show the GravCap idle screen${H.next_open_ms ? ` until ${esc(clock(H.next_open_ms))}` : ""}. ` : ""}${next ? `Next trivia night: <b>${esc(next.name)}</b>, ${esc(dayLabel(next.date, true))}, ${esc(next.when)}.` : H.configured ? "No trivia night is scheduled. Quickfire runs all through the bar's open hours." : "No trivia night is scheduled. The bar TVs run Quickfire all the time."}</p></div></div>`;
  $v.innerHTML = `${status}
    ${hoursCard()}
    <div class="tn-head"><h2>Scheduled nights</h2><button class="btn btn-primary" data-act="new">+ Schedule a trivia night</button></div>
    ${upcoming.length ? `<div class="tn-list">${upcoming.map(card).join("")}</div>` : `<div class="tn-empty"><h3>No special nights scheduled</h3><p>Pick a date, a start and end time, a game and a topic. Outside the time you set, the bar TVs always run normal Quickfire.</p></div>`}
    ${past.length ? `<details class="tn-past"><summary>Recent nights (${past.length})</summary><ul>${past.map((n) => `<li><b>${esc(n.name)}</b> · ${esc(dayLabel(n.date))} · ${esc(n.format_name)} · ${esc(n.genre_label)}</li>`).join("")}</ul></details>` : ""}`;
}

// ---------------- bar hours ----------------
const ampm = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
function hoursCard() {
  const rows = H.day_names.map((name, i) => {
    const d = H.days[i], sug = H.suggested[i], on = H.configured ? !!d : true, v = d || sug;
    return `<div class="th-row ${on ? "" : "off"}" data-day="${i}"><label class="th-day"><input type="checkbox" data-h="on" ${on ? "checked" : ""}> <b>${esc(name)}</b></label>
      <label class="th-t"><span>Opens</span><select data-h="open" ${on ? "" : "disabled"}>${timeOpts(v.open)}</select></label>
      <label class="th-t"><span>Closes</span><select data-h="close" ${on ? "" : "disabled"}>${timeOpts(v.close)}</select></label></div>`;
  }).join("");
  return `<section class="th-card"><div class="tn-head"><h2>Bar hours</h2><span class="pill ${H.configured ? "pill-ok" : "pill-neutral"}">${H.configured ? "Hours set" : "Not set: always on"}</span></div>
    <p class="th-note">${H.configured ? "During these hours the bar TVs run Quickfire on their own, even with nobody logged in. Outside them the TVs show the GravCap idle screen and no questions run. A host signing in, or a trivia night you schedule, takes over; Quickfire returns when they finish." : "No hours are set, so the bar TVs run Quickfire all day. Set your hours and the TVs show the GravCap idle screen when you are closed."} Times are Eastern. A close at or before the open means after midnight.</p>
    <div class="th-grid">${rows}</div>
    <div class="th-err tn-error" id="thErr" role="alert"></div>
    <div class="tn-actions"><button class="btn btn-primary" data-act="saveHours">Save hours</button><button class="btn btn-outline" data-act="copyHours">Copy the first open day to every day</button>${H.configured ? `<button class="btn btn-outline" data-act="clearHours">Run all day (clear hours)</button>` : ""}</div></section>`;
}
const readHours = () => [...$v.querySelectorAll(".th-row")].map((r) => (r.querySelector('[data-h="on"]').checked ? { open: r.querySelector('[data-h="open"]').value, close: r.querySelector('[data-h="close"]').value } : null));

// ---------------- form ----------------
const timeOpts = (cur) => { let o = ""; for (let m = 0; m < 24 * 60; m += 15) { const v = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; const h = Math.floor(m / 60); o += `<option value="${v}"${v === cur ? " selected" : ""}>${((h + 11) % 12) + 1}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}</option>`; } return o; };
function openForm(n) {
  closeModal();
  const v = n || { name: "", date: "", start: "19:00", end: "22:00", format: "classic", genre: "movies", questions: null };
  modal = document.createElement("div"); modal.className = "ev-modal tn-modal"; modal.dataset.id = n?.id || "";
  modal.innerHTML = `<div class="ev-modal-card" role="dialog" aria-label="${n ? "Edit" : "Schedule"} trivia night">
    <h3>${n ? "Edit trivia night" : "Schedule a trivia night"}</h3>
    <form class="tn-form" id="tnForm" novalidate>
      ${f("Date", `<input type="date" name="date" min="${esc(D.today)}" value="${esc(v.date)}" required />`)}
      <div class="two">${f("Starts (Eastern)", `<select name="start">${timeOpts(v.start)}</select>`)}${f("Ends (Eastern)", `<select name="end">${timeOpts(v.end)}</select>`)}</div>
      <p class="tn-hint" id="tnLen"></p>
      ${f("Game", `<select name="format">${D.formats.map((x) => `<option value="${x.id}"${x.id === v.format ? " selected" : ""}>${x.icon} ${esc(x.name)}</option>`).join("")}</select>`)}
      <p class="tn-hint" id="tnBlurb"></p>
      ${f("Topic", `<select name="genre">${D.genres.map((g) => `<option value="${esc(g.id)}"${g.id === v.genre ? " selected" : ""}>${esc(g.label)}</option>`).join("")}</select>`)}
      <div class="two" id="tnOpt">${f("Name on the TV (optional)", `<input name="name" maxlength="40" value="${esc(v.name)}" placeholder="Movie Night" />`)}<span id="tnQWrap">${f("Questions (optional)", `<input name="questions" inputmode="numeric" value="${esc(v.questions ?? "")}" placeholder="Usual length" />`)}</span></div>
      <div id="tnCheck" aria-live="polite"></div>
      <div class="tn-error" id="tnErr" role="alert"></div>
      <div class="tn-actions"><button type="button" class="btn btn-primary" data-m="save">${n ? "Save changes" : "Schedule it"}</button><button type="button" class="btn btn-outline" data-m="close">Cancel</button></div>
    </form></div>`;
  document.body.appendChild(modal); refreshForm();
}
function closeModal() { modal?.remove(); modal = null; }
const formVals = () => { const fd = new FormData(modal.querySelector("#tnForm")); return Object.fromEntries([...fd.entries()].map(([k, x]) => [k, String(x).trim()])); };
function refreshForm() {
  const b = formVals(), fm = fmt(b.format);
  modal.querySelector("#tnBlurb").textContent = fm.blurb;
  modal.querySelector("#tnQWrap").style.display = b.format === "bar" ? "none" : "";
  const [sh, sm] = b.start.split(":").map(Number), [eh, em] = b.end.split(":").map(Number);
  let mins = (eh * 60 + em) - (sh * 60 + sm); const next = mins <= 0; if (next) mins += 24 * 60;
  modal.querySelector("#tnLen").textContent = `${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ""}${next ? ", ends the next day" : ""}`;
  clearTimeout(chk); chk = setTimeout(async () => {
    try { const c = await api(`/api/trivia/nights/check?format=${encodeURIComponent(b.format)}&genre=${encodeURIComponent(b.genre)}${b.questions && b.format !== "bar" ? `&questions=${encodeURIComponent(b.questions)}` : ""}`); if (modal) modal.querySelector("#tnCheck").innerHTML = warnHtml(c); } catch { /* the form still saves */ }
  }, 150);
}
async function save() {
  const id = modal.dataset.id, b = formVals(), err = modal.querySelector("#tnErr"); err.textContent = "";
  const btn = modal.querySelector('[data-m="save"]'); btn.disabled = true;
  try {
    const body = { date: b.date, start: b.start, end: b.end, format: b.format, genre: b.genre, name: b.name, questions: b.format === "bar" ? null : b.questions };
    await api(id ? `/api/trivia/nights/${id}` : "/api/trivia/nights", { method: id ? "PUT" : "POST", body });
    closeModal(); await load(); toast(id ? "Trivia night updated" : "Trivia night scheduled");
  } catch (e) { err.textContent = e.message || "Couldn't save that."; btn.disabled = false; }
}

$v.addEventListener("change", (e) => {
  const t = e.target; if (t.dataset.h !== "on") return;
  const row = t.closest(".th-row"); row.classList.toggle("off", !t.checked); row.querySelectorAll("select").forEach((x) => { x.disabled = !t.checked; });
});
$v.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]"); if (!b) return;
  if (b.dataset.act === "copyHours") { const rows = [...$v.querySelectorAll(".th-row")]; const src = rows.find((r) => r.querySelector('[data-h="on"]').checked) || rows[0]; const o = src.querySelector('[data-h="open"]').value, c = src.querySelector('[data-h="close"]').value; rows.forEach((r) => { r.querySelector('[data-h="on"]').checked = true; r.classList.remove("off"); const a = r.querySelector('[data-h="open"]'), z = r.querySelector('[data-h="close"]'); a.disabled = z.disabled = false; a.value = o; z.value = c; }); return; }
  if (b.dataset.act === "saveHours") { const err = $v.querySelector("#thErr"); err.textContent = ""; try { H = await api("/api/trivia/hours", { method: "PUT", body: { days: readHours() } }); draw(); toast("Bar hours saved"); } catch (er) { err.textContent = er.message || "Couldn't save the hours."; } return; }
  if (b.dataset.act === "clearHours") { if (!confirm("Run Quickfire all day again? The TVs will stop showing the idle screen.")) return; try { H = await api("/api/trivia/hours", { method: "DELETE" }); draw(); toast("Hours cleared: Quickfire runs all day"); } catch (er) { toast(er.message || "Couldn't clear the hours."); } return; }
  if (b.dataset.act === "new") return openForm(null);
  const n = D.nights.find((x) => String(x.id) === b.dataset.id); if (!n) return;
  if (b.dataset.act === "edit") return openForm(n);
  if (b.dataset.act === "del") {
    if (!confirm(`Delete “${n.name}” on ${dayLabel(n.date)}?${n.status === "live" ? " It is on the bar TVs now: they go back to Quickfire after the current game." : ""}`)) return;
    try { await api(`/api/trivia/nights/${n.id}`, { method: "DELETE" }); await load(); toast("Trivia night deleted"); } catch (er) { toast(er.message || "Couldn't delete that."); }
  }
});
document.addEventListener("click", (e) => {
  if (!modal) return;
  if (e.target === modal) return closeModal();
  const b = e.target.closest("[data-m]"); if (!b || !modal.contains(b)) return;
  if (b.dataset.m === "close") closeModal(); else if (b.dataset.m === "save") save();
});
document.addEventListener("change", (e) => { if (modal && modal.contains(e.target)) refreshForm(); });
document.addEventListener("input", (e) => { if (modal && modal.contains(e.target) && e.target.name === "questions") refreshForm(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });

load().catch((e) => { $v.innerHTML = `<div class="tn-empty"><h3>Owners only</h3><p>${esc(e.message || "This page is for owners.")}</p><a class="btn btn-primary" href="/">Back office</a></div>`; });
