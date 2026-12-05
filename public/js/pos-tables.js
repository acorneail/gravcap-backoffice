// Server screen "Tables" (guest hub phase 1): guests checked in from the table QR (selfie, points, usual order), who's paying,
// table service requests with timers, reward codes, and (managers only) priority Angel Shot alerts with an incident log.
import { api, esc, money } from "./common.js";

let poll = null, tick = null, ctx = null, last = null;
const sinceSec = (iso) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export function stopTables() { clearInterval(poll); clearInterval(tick); poll = tick = null; document.body.classList.remove("ht-wide"); }

export async function showTables(c) {
  ctx = c;
  document.body.classList.add("ht-wide");
  await refresh();
  poll = setInterval(() => { if (!document.hidden && !document.querySelector(".pos-sheet")) refresh().catch(() => {}); }, 5000);
  tick = setInterval(updateTimers, 1000);
}

async function refresh() {
  const d = await api("/api/hub/tables");
  last = d;
  const reqCount = d.tables.reduce((n, t) => n + t.requests.length, 0);
  ctx.setNav(reqCount + d.angel.filter((a) => !a.ack_at).length);
  draw(d);
}

function updateTimers() {
  document.querySelectorAll("[data-since]").forEach((el) => {
    const s = sinceSec(el.dataset.since);
    el.textContent = clock(s);
    if (el.dataset.late && s >= Number(el.dataset.late) * 60) el.closest(".ht-req")?.classList.add("late");
  });
}

function draw(d) {
  const { view } = ctx;
  let html = "";
  for (const a of d.angel) {
    html += `<div class="ht-angel${a.ack_at ? " acked" : ""}" role="alert"><div><small>PRIORITY · ANGEL SHOT</small><b>${esc(a.where)}</b><span>${esc(a.style_label)}${a.guest ? ` · ${esc(a.guest)}` : ""}</span>
      <em>${a.ack_at ? `On it: ${esc(a.ack_by)}` : `Waiting <i data-since="${esc(a.since)}">${clock(sinceSec(a.since))}</i>`}</em></div>
      <div class="ht-angel-act">${a.ack_at ? `<button class="btn" type="button" data-resolve="${a.id}">Log what happened</button>` : `<button class="btn ht-onit" type="button" data-ack="${a.id}">On it</button>`}</div></div>`;
  }
  html += `<div class="ht-bar"><form class="ht-code" id="htCode"><label><span>Reward code</span><input id="htCodeIn" autocomplete="off" autocapitalize="characters" maxlength="8" placeholder="ABC123" /></label><button class="btn btn-primary" type="submit">Look up</button></form>
    ${d.manager ? `<a class="btn btn-outline btn-sm" href="/guest-hub.html">Guest hub settings</a>` : ""}</div>`;
  if (!d.checkin_enabled) html += `<div class="pos-banner">Guest table check-in is off until Square is connected. Guests won't appear here yet, and bills won't add points. Angel Shot still alerts managers.</div>`;
  if (d.tables.some((t) => t.guests.some((g) => g.tab?.example) || t.tabs.some((x) => x.example))) html += `<div class="pos-banner">EXAMPLE TABS: Square isn't connected, so the tabs and bills here are sample data. Points from sample bills are marked "sample bill".</div>`;
  if (!d.tables.length) html += `<div class="empty-state"><strong>No one is checked in right now</strong>Guests show up here when they scan the QR code on their table.</div>`;
  html += `<div class="ht-grid">${d.tables.map((t) => tableCard(t, d)).join("")}</div>`;
  view.innerHTML = html;
  wire(d);
}

function tableCard(t, d) {
  const reqs = t.requests.map((r) => `<div class="ht-req ${r.kind}${r.nudged ? " late" : ""}"><div><b>${esc(r.label)}</b>${r.detail ? `<span>${esc(r.detail)}</span>` : ""}<small>${esc(r.guest || "")}${r.nudged ? " · manager nudged" : ""}</small></div>
    <i class="ht-timer" data-since="${esc(r.since)}" data-late="${d.nudge_min}">${clock(sinceSec(r.since))}</i><button class="btn btn-sm" type="button" data-done="${r.id}">${r.kind === "refill" ? "Refill confirmed" : "Done"}</button></div>`).join("");
  const guests = t.guests.map((g) => `<div class="ht-guest"><img src="${esc(g.selfie_url)}" alt="" width="64" height="64" loading="lazy" />
      <div class="ht-gmain"><div class="ht-gname"><b>${esc(g.first_name)}</b><span class="ht-pts">${g.points} pts</span>${g.new_device ? `<span class="ht-flag">New phone: check the face</span>` : ""}</div>
        <div class="ht-usual">${g.usual.top.length ? `Usually: ${g.usual.top.map((u) => `${esc(u.name)}${u.variation ? ` (${esc(u.variation)})` : ""} ×${u.count}`).join(" · ")}` : "First visit with the app"}</div>
        <div class="ht-gact">
          ${t.tabs.length > 1 || (!g.tab && t.tabs.length) ? `<select data-tabfor="${g.checkin_id}" aria-label="Tab for ${esc(g.first_name)}"><option value="">Pick their tab…</option>${t.tabs.map((x) => `<option value="${x.id}"${g.tab?.id === x.id ? " selected" : ""}>${esc(x.name)} · ${money(x.total_cents)}</option>`).join("")}</select>` : g.tab ? `<span class="ht-tab">${esc(g.tab.name)}${g.tab.paid ? " · paid" : ""}</span>` : `<span class="ht-tab none">No tab yet</span>`}
          <button class="ht-pay${g.payer ? " on" : ""}" type="button" data-payer="${g.checkin_id}" aria-pressed="${g.payer}">${g.payer ? "✓ Paying" : "Paying?"}</button>
          <button class="ht-left" type="button" data-left="${g.checkin_id}">Left</button></div></div></div>`).join("");
  const waiting = t.paid_waiting.map((w) => `<div class="ht-wait"><span>Bill closed: <b>${esc(w.name)}</b>. Tap <b>Paying</b> on who paid, then post the points.</span><button class="btn btn-primary btn-sm" type="button" data-post="${w.tab_id}">Post points</button></div>`).join("");
  return `<section class="ht-table"><header><h3>Table ${esc(t.label)}</h3><span>${t.guests.length} checked in</span></header>${reqs}${waiting}${guests}</section>`;
}

function wire(d) {
  const { view, toast } = ctx;
  const act = async (fn, ok) => { try { await fn(); if (ok) toast(ok); await refresh(); } catch (e) { toast(e.message); } };
  view.querySelectorAll("[data-done]").forEach((b) => b.addEventListener("click", () => act(() => api(`/api/hub/requests/${b.dataset.done}/done`, { method: "POST", body: {} }))));
  view.querySelectorAll("[data-payer]").forEach((b) => b.addEventListener("click", () => act(() => api(`/api/hub/checkins/${b.dataset.payer}/payer`, { method: "POST", body: { payer: b.getAttribute("aria-pressed") !== "true" } }))));
  view.querySelectorAll("[data-left]").forEach((b) => b.addEventListener("click", () => act(() => api(`/api/hub/checkins/${b.dataset.left}/leave`, { method: "POST", body: {} }))));
  view.querySelectorAll("[data-tabfor]").forEach((s) => s.addEventListener("change", () => act(() => api(`/api/hub/checkins/${s.dataset.tabfor}/tab`, { method: "POST", body: { tab_id: Number(s.value) || null } }))));
  view.querySelectorAll("[data-post]").forEach((b) => b.addEventListener("click", () => act(async () => { const r = await api(`/api/hub/tabs/${b.dataset.post}/points`, { method: "POST", body: {} }); toast(`${r.points} points posted.`); })));
  view.querySelectorAll("[data-ack]").forEach((b) => b.addEventListener("click", () => act(() => api(`/api/hub/angel/${b.dataset.ack}/ack`, { method: "POST", body: {} }), "Marked on it.")));
  view.querySelectorAll("[data-resolve]").forEach((b) => b.addEventListener("click", () => {
    const s = ctx.sheet(`<h2>Angel Shot: what happened?</h2><p class="pos-small">This goes in the incident log (Guest hub settings). Staff decide what to do; the app never calls 911 by itself.</p>
      <label class="pos-field"><span>What staff did</span><textarea id="htOut" maxlength="300" placeholder="Walked guest to car; other party asked to leave…"></textarea></label>
      <div class="pos-sticky"><button class="pos-big gold" type="button" id="htSave">Save and close the alert</button><button class="pos-ghost" type="button" data-close2>Cancel</button></div>`);
    s.querySelector("[data-close2]").addEventListener("click", ctx.close);
    s.querySelector("#htSave").addEventListener("click", () => act(async () => { await api(`/api/hub/angel/${b.dataset.resolve}/resolve`, { method: "POST", body: { outcome: s.querySelector("#htOut").value } }); ctx.close(); }, "Logged."));
  }));
  view.querySelector("#htCode").addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = view.querySelector("#htCodeIn").value.trim();
    if (!code) return;
    try { openRedeem(await api(`/api/hub/redeem/${encodeURIComponent(code)}`)); } catch (x) { toast(x.message); }
  });
}

function openRedeem(r) {
  const { toast } = ctx;
  const red = r.redemption, g = r.guest;
  const usable = red.status === "pending";
  const s = ctx.sheet(`<div class="ht-redeem"><img src="${esc(g.selfie_url)}" alt="" width="160" height="160" /><div><small>REWARD CODE ${esc(red.code)}</small><h2>${esc(red.reward)}</h2>
      <p><b>${esc(g.first_name)}</b>${g.table ? ` · Table ${esc(g.table)}` : ""} · ${red.points} points (has ${g.points})</p>
      <p class="ht-flag">Match the guest's face to this selfie before applying.</p></div></div>
    ${!usable ? `<div class="pos-banner err">${red.status === "applied" ? `Already used by ${esc(red.applied_by)}.` : red.status === "expired" ? "This code expired. The guest can make a new one in the app." : "The guest canceled this code."}</div>`
      : red.how === "square" ? (r.tabs.length ? `<label class="pos-field"><span>Guest's tab</span><select id="rdTab">${r.tabs.map((t) => `<option value="${t.id}"${t.linked ? " selected" : ""}>${esc(t.name)} · ${money(t.total_cents)}</option>`).join("")}</select></label>
          <label class="pos-field"><span>Item price on the check ($)</span><input id="rdAmt" inputmode="decimal" placeholder="Menu price of the item" /></label><p class="pos-small">This adds a discount for that amount to the tab in Square.</p>`
          : `<div class="pos-banner err">The guest has no open tab at their table. Start their order first, then apply the code.</div>`)
      : `<p class="pos-small">Hand this over in person, then tap below.</p>`}
    <div class="pos-sticky">${usable && (red.how !== "square" || r.tabs.length) ? `<button class="pos-big gold" type="button" id="rdGo">${red.how === "square" ? "Apply to Square" : "Mark handed over"}</button>` : ""}<button class="pos-ghost" type="button" data-close2>Close</button></div>`);
  s.querySelector("[data-close2]").addEventListener("click", ctx.close);
  s.querySelector("#rdGo")?.addEventListener("click", async () => {
    const b = s.querySelector("#rdGo"); b.disabled = true;
    try {
      const body = red.how === "square" ? { tab_id: Number(s.querySelector("#rdTab").value), discount_cents: Math.round(parseFloat(s.querySelector("#rdAmt").value) * 100) } : {};
      const out = await api(`/api/hub/redeem/${encodeURIComponent(red.code)}/apply`, { method: "POST", body });
      ctx.close(); toast(out.square_note || "Reward applied."); await refresh();
    } catch (e) { toast(e.message); b.disabled = false; }
  });
}
