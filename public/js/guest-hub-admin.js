// Guest hub settings (owners + managers): the reward ladder, table QR codes, Printables (Angel Shot poster, table QR sheets)
// and the Angel Shot incident log.
import { api, esc, toast, fmtTime, fmtDate } from "./common.js";

const view = document.getElementById("ghaView");
let d = null;
const when = (iso) => (iso ? `${fmtDate(iso)} ${fmtTime(iso)}` : "");

async function load() {
  try { d = await api("/api/hub/admin"); } catch (e) { view.innerHTML = `<div class="pos-banner err">${esc(e.message)}</div>`; return; }
  draw();
  if (location.hash) document.querySelector(location.hash)?.scrollIntoView();
}

function rungRow(r) {
  return `<tr data-id="${r.id || ""}"><td><input class="gha-pts" type="number" min="1" value="${esc(r.points)}" aria-label="Points" /></td><td><input class="gha-name" maxlength="60" value="${esc(r.name)}" aria-label="Reward" /></td>
    <td><select class="gha-how" aria-label="How it's given"><option value="square"${r.how === "square" ? " selected" : ""}>Discount on tab (Square)</option><option value="hand"${r.how === "hand" ? " selected" : ""}>Staff hand it over</option></select></td>
    <td><label class="gha-chk"><input type="checkbox" class="gha-on"${r.redeemable ? " checked" : ""} /> Available</label></td><td><input class="gha-note" maxlength="120" value="${esc(r.note || "")}" placeholder="Note shown to guests" aria-label="Note" /></td>
    <td><button class="btn btn-outline btn-sm" type="button" data-rm>Remove</button></td></tr>`;
}

function draw() {
  view.innerHTML = `
  <section class="pos-card" id="checkin"><h2>Table check-in</h2>
    <p class="pos-small">When this is off, guests can still join the app and use Angel Shot, but they can't check in at a table, call their server from the app, or earn points on a bill. Keep it off until Square is connected, so sample bills don't add points.</p>
    <label class="gha-chk"><input type="checkbox" id="ghaCheckin"${d.checkin_enabled ? " checked" : ""} /> Guest table check-in is on</label></section>
  <section class="pos-card" id="rewards"><h2>Rewards ladder</h2><p class="pos-small">Guests earn 1 point per $1 of their bill before tax and tip (nothing from games). Alcohol can't be a reward. ${d.stats.guests} guest${d.stats.guests === 1 ? "" : "s"} signed up.</p>
    <div class="gha-scroll"><table class="gha-ladder"><thead><tr><th>Points</th><th>Reward</th><th>How</th><th></th><th>Note</th><th></th></tr></thead><tbody id="ghaRungs">${d.ladder.map(rungRow).join("")}</tbody></table></div>
    <p><button class="btn btn-outline btn-sm" type="button" id="ghaAdd">Add a reward</button></p>
    <label class="pos-field gha-nudge"><span>Nudge managers when a table request waits this many minutes</span><input id="ghaNudge" type="number" min="1" max="30" value="${d.nudge_min}" /></label>
    <button class="btn btn-primary" type="button" id="ghaSave">Save rewards</button></section>
  <section class="pos-card" id="tables"><h2>Table QR codes</h2><p class="pos-small">Each table's QR checks guests in to that table. Use the same table numbers servers type on a tab.</p>
    <div class="gha-tables">${d.tables.length ? d.tables.map((t) => `<span class="gha-tag">Table ${esc(t.label)} <button type="button" data-rmt="${t.id}" aria-label="Remove table ${esc(t.label)}">×</button></span>`).join("") : `<span class="pos-small">No tables yet.</span>`}</div>
    <form class="gha-addt" id="ghaAddT"><label class="pos-field"><span>Add tables</span><input id="ghaLabels" placeholder="1-20, Patio1, Bar" /></label><button class="btn btn-primary" type="submit">Add</button></form></section>
  <section class="pos-card" id="printables"><h2>Printables</h2>
    <ul class="gha-prints">
      <li><div><b>Angel Shot restroom poster</b><span>Letter size. The QR opens the Angel Shot order in the guest app.</span></div><a class="btn btn-primary btn-sm" href="/api/hub/printables/angel-poster.pdf" target="_blank" rel="noopener">Open PDF</a></li>
      <li><div><b>Table QR code sheets</b><span>Four tables per letter page, cut on the dashed lines. ${d.tables.length} table${d.tables.length === 1 ? "" : "s"}.</span></div>${d.tables.length ? `<a class="btn btn-primary btn-sm" href="/api/hub/printables/table-qr.pdf" target="_blank" rel="noopener">Open PDF</a>` : `<span class="pos-small">Add tables first</span>`}</li>
    </ul></section>
  <section class="pos-card" id="angel"><h2>Angel Shot incident log</h2><p class="pos-small">Every Angel Shot order, who answered and what staff did. Staff decide what to do; the app never calls 911 by itself.</p>
    ${d.angel_log.length ? `<div class="gha-scroll"><table class="gha-log"><thead><tr><th>When</th><th>Where</th><th>Asked for</th><th>Guest</th><th>On it</th><th>What staff did</th></tr></thead><tbody>${d.angel_log.map((a) => `<tr><td>${esc(when(a.created_at))}</td><td>${esc(a.table_label)}</td><td>${esc(a.style_label)}</td><td>${esc(a.guest_name || "Not signed in")}</td><td>${a.ack_at ? `${esc(a.ack_by)}<br><small>${esc(fmtTime(a.ack_at))}</small>` : `<b class="gha-open">Not answered</b>`}</td><td>${a.resolved_at ? `${esc(a.outcome)}<br><small>${esc(a.resolved_by)}, ${esc(fmtTime(a.resolved_at))}</small>` : "Open"}</td></tr>`).join("")}</tbody></table></div>` : `<p class="pos-small">No Angel Shot orders yet.</p>`}</section>`;
  const body = view.querySelector("#ghaRungs");
  const wireRm = () => body.querySelectorAll("[data-rm]").forEach((b) => { b.onclick = () => b.closest("tr").remove(); });
  wireRm();
  view.querySelector("#ghaAdd").addEventListener("click", () => { body.insertAdjacentHTML("beforeend", rungRow({ points: "", name: "", how: "square", redeemable: 1 })); wireRm(); });
  view.querySelector("#ghaSave").addEventListener("click", async () => {
    const rungs = [...body.querySelectorAll("tr")].map((tr) => ({ id: Number(tr.dataset.id) || null, points: Number(tr.querySelector(".gha-pts").value), name: tr.querySelector(".gha-name").value, how: tr.querySelector(".gha-how").value, redeemable: tr.querySelector(".gha-on").checked, note: tr.querySelector(".gha-note").value }));
    try { await api("/api/hub/ladder", { method: "PUT", body: { rungs, nudge_min: Number(view.querySelector("#ghaNudge").value), checkin_enabled: view.querySelector("#ghaCheckin").checked } }); toast("Rewards saved."); await load(); } catch (e) { toast(e.message); }
  });
  view.querySelector("#ghaCheckin").addEventListener("change", async (e) => {
    try { await api("/api/hub/ladder", { method: "PUT", body: { rungs: d.ladder, nudge_min: d.nudge_min, checkin_enabled: e.target.checked } }); toast(e.target.checked ? "Table check-in is on." : "Table check-in is off."); d.checkin_enabled = e.target.checked; }
    catch (x) { e.target.checked = !e.target.checked; toast(x.message); }
  });
    view.querySelector("#ghaAddT").addEventListener("submit", async (e) => { e.preventDefault(); try { await api("/api/hub/tables", { method: "POST", body: { labels: view.querySelector("#ghaLabels").value } }); toast("Tables added."); await load(); } catch (x) { toast(x.message); } });
  view.querySelectorAll("[data-rmt]").forEach((b) => b.addEventListener("click", async () => { try { await api(`/api/hub/tables/${b.dataset.rmt}/remove`, { method: "POST", body: {} }); await load(); } catch (x) { toast(x.message); } }));
}
load();
