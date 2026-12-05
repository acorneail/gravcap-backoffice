// Owners: local businesses that asked to advertise on the trivia TVs (from the public /advertise page).
import { api, esc, toast } from "./common.js";

const $v = document.getElementById("aiView"), $t = document.getElementById("aiTabs");
const STATUS = { new: "New", contacted: "Contacted", won: "Won", lost: "Lost" };
const HOW = { phone: "Phone call", text: "Text message", email: "Email" };
let filter = "new", D = { inquiries: [], counts: { new: 0, contacted: 0, won: 0, lost: 0 } };

const when = (s) => { const d = new Date(String(s).replace(" ", "T") + "Z"); return d.toLocaleString("en-US", { timeZone: "America/Detroit", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };
const prettyPhone = (p) => { const d = String(p || "").replace(/\D/g, "").slice(-10); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p; };

function tabs() {
  const all = Object.values(D.counts).reduce((a, b) => a + b, 0);
  const items = [["new", "New", D.counts.new], ["contacted", "Contacted", D.counts.contacted], ["won", "Won", D.counts.won], ["lost", "Lost", D.counts.lost], ["all", "All", all]];
  $t.innerHTML = items.map(([k, l, n]) => `<a href="#${k}" data-f="${k}" class="${filter === k ? "on" : ""}">${l}${n ? ` <span class="ai-n">${n}</span>` : ""}</a>`).join("");
}
function card(r) {
  const contact = [
    r.phone ? `<a class="btn btn-outline btn-sm${r.preferred_contact === "phone" ? " pref" : ""}" href="tel:${esc(r.phone)}">Call ${esc(prettyPhone(r.phone))}</a><a class="btn btn-outline btn-sm${r.preferred_contact === "text" ? " pref" : ""}" href="sms:${esc(r.phone)}">Text</a>` : "",
    r.email ? `<a class="btn btn-outline btn-sm${r.preferred_contact === "email" ? " pref" : ""}" href="mailto:${esc(r.email)}">${esc(r.email)}</a>` : ""
  ].join("");
  return `<article class="card ai-card st-${esc(r.status)}" data-id="${r.id}">
    <div class="ai-top"><div><h2>${esc(r.business)}</h2><div class="ai-sub">${esc(r.name)} · <span class="pill pill-neutral">${esc(r.business_type)}</span></div></div><span class="ai-st ai-st-${esc(r.status)}">${esc(STATUS[r.status])}</span></div>
    <div class="ai-meta">Sent ${esc(when(r.created_at))} · prefers <b>${esc(HOW[r.preferred_contact])}</b></div>
    <div class="ai-contact">${contact}</div>
    ${r.message ? `<p class="ai-msg">${esc(r.message)}</p>` : ""}
    <div class="ai-edit">
      <label class="ev-f"><span>Status</span><select data-k="status">${Object.entries(STATUS).map(([k, l]) => `<option value="${k}" ${r.status === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label class="ev-f ai-notes"><span>Notes (only owners see these)</span><textarea data-k="notes" rows="2" maxlength="2000" placeholder="Called Tuesday, wants a 15 second video…">${esc(r.notes)}</textarea></label>
    </div>
    <div class="tvt-foot"><button type="button" class="btn btn-danger btn-sm" data-del="${r.id}">Delete</button><button type="button" class="btn btn-primary btn-sm" data-save="${r.id}">Save</button></div>
    ${r.updated_by ? `<div class="ai-by">Last updated ${esc(when(r.updated_at))} by ${esc(r.updated_by)}</div>` : ""}
  </article>`;
}
function render() {
  tabs();
  const list = D.inquiries.filter((r) => filter === "all" || r.status === filter);
  $v.innerHTML = list.length ? `<div class="ai-list">${list.map(card).join("")}</div>`
    : `<div class="card tvt-card"><p class="muted">${filter === "new" ? "No new inquiries." : "Nothing here yet."} When a local business sends the form on the Advertise page it will show up here.</p></div>`;
}
async function load() { D = await api("/api/advertisers/inquiries"); render(); }

addEventListener("hashchange", () => { filter = ["new", "contacted", "won", "lost", "all"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "new"; render(); });
if (["new", "contacted", "won", "lost", "all"].includes(location.hash.slice(1))) filter = location.hash.slice(1);

$v.addEventListener("click", async (ev) => {
  const b = ev.target.closest("button"); if (!b) return;
  const el = b.closest(".ai-card");
  try {
    if (b.dataset.save) {
      b.disabled = true;
      const r = await api(`/api/advertisers/inquiries/${b.dataset.save}`, { method: "PUT", body: { status: el.querySelector('[data-k="status"]').value, notes: el.querySelector('[data-k="notes"]').value } });
      D.counts = r.counts; await load(); toast("Saved.");
    } else if (b.dataset.del) {
      if (!confirm("Delete this inquiry? This can't be undone.")) return;
      b.disabled = true; const r = await api(`/api/advertisers/inquiries/${b.dataset.del}`, { method: "DELETE" }); D.counts = r.counts; await load(); toast("Deleted.");
    }
  } catch (e) { toast(e.message); b.disabled = false; }
});
load().catch((e) => { $v.innerHTML = `<div class="ev-err">${esc(e.message)}</div>`; });
