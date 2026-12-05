// Owners: weekly automations, review queues (competitor menu changes, local events), the flag email switch.
import { api, esc, toast } from "./common.js";

const $v = document.getElementById("auView");
const money = (n) => (n === null || n === undefined ? "—" : `$${Number(n).toFixed(2)}`);
const when = (s) => (s ? new Date(String(s).replace(" ", "T") + (/[Z+]/.test(s) ? "" : "Z")).toLocaleString("en-US", { timeZone: "America/Detroit", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never");
const fmtDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });

async function load() {
  const [o, mc, le] = await Promise.all([api("/api/automation/overview"), api("/api/automation/menu-changes"), api("/api/automation/local-events")]);
  draw(o, mc.changes, le.events);
}

function lastRun(o, job) {
  const r = o.runs.find((x) => x.job === job);
  return r ? `Last run ${esc(when(r.finished_at || r.started_at))} (${esc(r.via)}, ${esc(r.status)})` : "Not run yet";
}

function draw(o, changes, events) {
  const s = o.summary;
  const fe = o.flag_email;
  $v.innerHTML = `
  <section class="au-card" id="menu">
    <h2>Competitor menu changes <small class="muted">${changes.length} to review</small></h2>
    <p class="muted">${esc(o.schedule.weekly)}. ${lastRun(o, "competitors")}. Accept updates the Competition page; Dismiss ignores it.</p>
    <div class="au-row"><button class="btn btn-outline btn-sm" data-run="competitors">Run the menu check now</button></div>
    ${changes.length ? `<ul class="au-list">${changes.map((c) => `<li><div class="au-main"><b><span class="au-tag ${esc(c.change_type)}">${esc(c.change_type)}</span>${esc(c.competitor)} · ${esc(c.item)}</b>
      <small>${c.change_type === "price" ? `${money(c.old_price)} → ${money(c.new_price)}` : c.change_type === "new" ? `${esc(c.category)} · ${money(c.new_price)}` : `was ${money(c.old_price)}; not on the page any more`} · from ${esc(c.source_kind)} <a href="${esc(c.source_url)}" target="_blank" rel="noopener">source</a></small></div>
      <div class="au-row"><button class="btn btn-sm" data-mc="${c.id}" data-a="accept">Accept</button><button class="btn btn-outline btn-sm" data-mc="${c.id}" data-a="dismiss">Dismiss</button></div></li>`).join("")}</ul>` : `<p class="muted">Nothing to review.</p>`}
  </section>

  <section class="au-card" id="events">
    <h2>Local events to approve <small class="muted">${events.length} pending</small></h2>
    <p class="muted">Oxford, Lake Orion and Lapeer public calendars. ${lastRun(o, "local_events")}. Approve adds the event to Recurring Events → Upcoming (category Local).</p>
    <div class="au-row"><button class="btn btn-outline btn-sm" data-run="local_events">Check calendars now</button></div>
    ${events.length ? `<ul class="au-list">${events.map((e) => `<li><div class="au-main"><b>${esc(fmtDay(e.start_date))}${e.start_time ? ` · ${esc(e.start_time)}` : ""} · ${esc(e.name)}</b>
      <small>${esc(e.town)}${e.location ? ` · ${esc(e.location)}` : ""}${e.url ? ` · <a href="${esc(e.url)}" target="_blank" rel="noopener">event page</a>` : ""}</small>${e.summary ? `<small>${esc(e.summary)}</small>` : ""}</div>
      <div class="au-row"><button class="btn btn-sm" data-le="${esc(e.uid)}" data-a="approve">Approve</button><button class="btn btn-outline btn-sm" data-le="${esc(e.uid)}" data-a="reject">Reject</button></div></li>`).join("")}</ul>` : `<p class="muted">Nothing pending.</p>`}
    <div class="au-wrap"><table class="au-table"><thead><tr><th>Town</th><th>Calendar</th><th>Last check</th></tr></thead><tbody>
      ${o.sources.map((x) => `<tr><td>${esc(x.town)}</td><td><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a></td><td>${esc(x.last_status || "not checked yet")}<br><small class="muted">${esc(when(x.last_checked_at))}</small></td></tr>`).join("")}
    </tbody></table></div>
  </section>

  <section class="au-card" id="flags">
    <h2>Couldn't read on its own <small class="muted">${o.flags.length} open</small></h2>
    <p class="muted">PDF and photo menus, blocked pages. Batched into one email to the assistant (${esc(fe.to)}), ${esc(o.schedule.flag_email)}. ${lastRun(o, "flag_email")}.</p>
    <div class="au-row"><label class="au-switch"><input type="checkbox" id="auFlagEmail" ${fe.enabled ? "checked" : ""} /> Weekly email to the assistant</label></div>
    <p class="${fe.ready ? "muted" : "ev-err"}" style="margin-top:8px">${esc(fe.ready ? fe.reason : `Email isn't sending yet: ${fe.reason}`)}</p>
    ${o.flags.length ? `<ul class="au-list">${o.flags.map((f) => `<li><div class="au-main"><b>${esc(f.title)}</b><small>${esc(f.reason)}</small><small><a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.url)}</a> · ${f.emailed_at ? `emailed ${esc(when(f.emailed_at))}` : "not emailed yet"}</small></div>
      <div class="au-row"><button class="btn btn-outline btn-sm" data-flag="${f.id}">Mark done</button></div></li>`).join("")}</ul>` : `<p class="muted">Nothing flagged.</p>`}
  </section>

  <section class="au-card" id="summary">
    <h2>This week: signups and rewards</h2>
    <p class="muted">Also in the Monday weekly digest.</p>
    <p><b>${s.new_count}</b> new website signup${s.new_count === 1 ? "" : "s"} in the last ${s.days} days (${s.total_signups} in all). <a href="/website-signups.html">See all</a></p>
    ${s.new_signups.length ? `<ul class="au-list">${s.new_signups.slice(0, 20).map((r) => `<li><div class="au-main">${esc(r.email)}<small>${esc(when(r.created_at))}</small></div></li>`).join("")}</ul>` : ""}
    <p style="margin-top:12px"><b>Close to a reward</b> (within ${s.close_gap} points):</p>
    ${s.close_to_reward.length ? `<div class="au-wrap"><table class="au-table"><thead><tr><th>Guest</th><th>Points</th><th>Next reward</th></tr></thead><tbody>${s.close_to_reward.map((g) => `<tr><td>${esc(g.first_name)} <small class="muted">…${esc(g.phone_last4)}</small></td><td>${g.points}</td><td>${g.gap} to ${esc(g.next_reward)} (${g.next_points})</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">Nobody is within ${s.close_gap} points of a reward right now.</p>`}
  </section>`;
}

$v.addEventListener("click", async (ev) => {
  const b = ev.target.closest("button");
  if (!b) return;
  b.disabled = true;
  try {
    if (b.dataset.run) {
      toast("Running… this can take a minute.");
      const r = await api(`/api/automation/run/${b.dataset.run}`, { method: "POST" });
      toast(r.skipped ? `Skipped: ${r.reason || r.skipped}` : "Done.");
    } else if (b.dataset.mc) {
      await api(`/api/automation/menu-changes/${b.dataset.mc}`, { method: "POST", body: { action: b.dataset.a } });
      toast(b.dataset.a === "accept" ? "Competition menu updated." : "Dismissed.");
    } else if (b.dataset.le) {
      await api(`/api/automation/local-events/${encodeURIComponent(b.dataset.le)}`, { method: "POST", body: { action: b.dataset.a } });
      toast(b.dataset.a === "approve" ? "Added to Recurring Events." : "Rejected.");
    } else if (b.dataset.flag) {
      await api(`/api/automation/flags/${b.dataset.flag}/resolve`, { method: "POST", body: { note: "done by owner" } });
      toast("Marked done.");
    }
    await load();
  } catch (e) { toast(e.message); b.disabled = false; }
});
$v.addEventListener("change", async (ev) => {
  if (ev.target.id !== "auFlagEmail") return;
  try { await api("/api/automation/settings", { method: "PUT", body: { flag_email_enabled: ev.target.checked } }); toast(ev.target.checked ? "Weekly email is on." : "Weekly email is off."); }
  catch (e) { toast(e.message); ev.target.checked = !ev.target.checked; }
});
load().catch((e) => { $v.innerHTML = `<div class="ev-err">${esc(e.message)}</div>`; });
