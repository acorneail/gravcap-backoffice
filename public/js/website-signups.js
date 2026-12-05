// Owners: email signups from the public GravCap marketing site.
import { api, esc, toast } from "./common.js";

const $v = document.getElementById("wsView");
const when = (s) => { const d = new Date(String(s).replace(" ", "T") + "Z"); return d.toLocaleString("en-US", { timeZone: "America/Detroit", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };
const utm = (r) => [r.utm_source, r.utm_medium, r.utm_campaign].filter(Boolean).join(" / ") || "—";

function render(rows) {
  if (!rows.length) {
    $v.innerHTML = `<div class="card ws-empty"><p class="muted">No signups yet. When someone fills in “Never miss a night” on the website, they’ll show up here.</p></div>`;
    return;
  }
  $v.innerHTML = `<p class="ev-note">${rows.length} signup${rows.length === 1 ? "" : "s"}</p>
    <div class="ws-wrap"><table class="ws-table">
      <thead><tr><th>When</th><th>Email</th><th>Source</th><th>Campaign</th><th>Referrer</th><th></th></tr></thead>
      <tbody>${rows.map((r) => `<tr data-id="${r.id}">
        <td>${esc(when(r.created_at))}</td>
        <td><a href="mailto:${esc(r.email)}">${esc(r.email)}</a></td>
        <td>${esc(r.source)}${r.form && r.form !== "newsletter" ? ` · ${esc(r.form)}` : ""}</td>
        <td class="ws-meta">${esc(utm(r))}</td>
        <td class="ws-meta">${esc((r.referrer || "—").slice(0, 80))}</td>
        <td><button type="button" class="btn btn-danger btn-sm" data-del="${r.id}">Delete</button></td>
      </tr>`).join("")}</tbody>
    </table></div>`;
}

async function load() { render((await api("/api/website/signups")).signups); }

$v.addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-del]"); if (!b) return;
  if (!confirm("Delete this signup? This can't be undone.")) return;
  b.disabled = true;
  try { await api(`/api/website/signups/${b.dataset.del}`, { method: "DELETE" }); toast("Deleted."); await load(); }
  catch (e) { toast(e.message); b.disabled = false; }
});
load().catch((e) => { $v.innerHTML = `<div class="ev-err">${esc(e.message)}</div>`; });
