// Card night (owners/managers): start GravCap Card Night for a booked event or party-room reservation, put it on a TV, and run it
// (deal, pause, skip a stalled pit, end). The game runs in the trivia app; phones are the players' hands, the TV shows the tables.
import { api, esc, toast } from "./common.js";

const $v = document.getElementById("cnView");
let D = null, pick = { game: "holdem", room: "party-30", tv: "", booking: "", prize: "", heatMin: 15 }, timer = 0;
const when = (s) => new Date(`${s}:00`).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const PHASE = { idle: "Not running", lobby: "Lobby open — guests are joining", countdown: "Dealing in a few seconds", heat: "Opening pits are playing", advance: "Naming who advances", final: "Gravel Capital Final Table", champion: "Champion crowned" };

async function load() { D = await api("/api/card-night"); draw(); clearTimeout(timer); if (D.night) timer = setTimeout(load, 4000); }

function setupView() {
  const g = D.games, b = D.bookings;
  if (!pick.booking && b[0]) pick.booking = b[0].id;
  return `<div class="cn-grid">
    <section class="cn-card"><h2>1 · Booked event or reservation</h2>
      ${b.length ? `<div class="cn-list">${b.map((x) => `<label class="cn-opt ${pick.booking === x.id ? "on" : ""}"><input type="radio" name="bk" value="${esc(x.id)}" ${pick.booking === x.id ? "checked" : ""}/><div><b>${esc(x.title)}</b><span>${esc(when(x.starts_local))}${x.sub ? ` · ${esc(x.sub)}` : ""} · ${x.kind === "event" ? "Event" : "Party room"}</span></div></label>`).join("")}</div>`
        : `<p class="muted">No published events or held/confirmed party-room reservations in the next 7 days. Card Night is for booked events and reservations only.</p>`}
      <h2 class="cn-h2">2 · Game</h2>
      <div class="cn-games">${g.map((x) => `<button type="button" class="cn-game ${pick.game === x.id ? "on" : ""}" data-game="${x.id}"><b>${esc(x.name)}</b><span>${esc(x.blurb)}</span></button>`).join("")}</div>
    </section>
    <section class="cn-card"><h2>3 · Where</h2>
      <label class="ev-f"><span>Game room (the QR and the phones join this room)</span><select id="room">${D.rooms.map((r) => `<option value="${r.id}" ${pick.room === r.id ? "selected" : ""}>${esc(r.name)}</option>`).join("")}</select></label>
      <label class="ev-f"><span>Bar TV to show it on</span><select id="tv"><option value="">No bar TV (open the link on the room's TV)</option>${D.tvs.map((n) => `<option value="${n}" ${String(pick.tv) === String(n) ? "selected" : ""}>TV ${n}</option>`).join("")}</select><small>A bar TV goes back to what it was showing when you end the night. Pick one only if the event is actually in the bar.</small></label>
      <label class="ev-f"><span>Opening pit time (minutes)</span><input id="heat" type="number" min="5" max="30" value="${pick.heatMin}" /></label>
      <label class="ev-f"><span>Prize note (optional, shown on the winner screen)</span><input id="prize" maxlength="60" placeholder="e.g. A GravCap pint on the house" value="${esc(pick.prize)}" /></label>
      <div class="cn-warn">Free play: no money, buy-ins or cash value. Leave the prize blank if there isn't one.</div>
      <div class="cn-acts"><button class="btn btn-primary" id="go" ${b.length ? "" : "disabled"}>Start lobby</button></div>
    </section></div>`;
}
function liveView() {
  const n = D.night, s = D.live || {}, game = D.games.find((x) => x.id === n.game), ph = s.phase || "idle";
  const players = s.players || [];
  const stalled = (s.pits || []).filter((p) => p.waitingOn);
  return `<section class="cn-card cn-live"><div class="cn-livehd"><div><span class="pill pill-ok">● ${esc(PHASE[ph] || ph)}${s.paused ? " · paused" : ""}</span><h2>${esc(game?.name || n.game)} · ${esc(n.booking_title)}</h2>
      <p>${esc(D.rooms.find((r) => r.id === n.room)?.name || n.room)}${n.tv ? ` · on TV ${n.tv}` : " · no bar TV"} · ${players.length} player${players.length === 1 ? "" : "s"} joined${n.prize ? ` · Prize: ${esc(n.prize)}` : ""}</p>
      ${D.live_error ? `<div class="cn-warn">${esc(D.live_error)}</div>` : ""}</div></div>
    <p class="cn-link">TV link: <a href="${esc(D.tv_url)}" target="_blank" rel="noopener">${esc(D.tv_url)}</a></p>
    ${ph === "lobby" ? `<p class="muted">Guests scan the QR on the TV. ${game && players.length < game.min ? `${game.name} needs at least ${game.min} players to deal.` : "Deal when everyone's in. That closes the lobby."}</p>` : ""}
    ${s.champion ? `<p><b>Champion:</b> ${esc(s.champion.names.join(" & "))} · ${esc(s.champion.detail || "")}</p>` : ""}
    <div class="cn-acts">
      ${ph === "lobby" ? `<button class="btn btn-primary" data-ctl="start">Deal (close lobby)</button>` : ""}
      ${["countdown", "heat", "final"].includes(ph) ? (s.paused ? `<button class="btn btn-primary" data-ctl="resume">Resume</button>` : `<button class="btn btn-outline" data-ctl="pause">Pause</button>`) : ""}
      ${stalled.map((p) => `<button class="btn btn-outline" data-skip="${p.no}">Skip ${esc(p.waitingOn)}'s turn (${p.no ? `Pit ${p.no}` : "final table"})</button>`).join("")}
      <button class="btn btn-danger" id="end">End night${n.tv ? ` and put TV ${n.tv} back` : ""}</button>
    </div></section>`;
}
function draw() { $v.innerHTML = D.night ? liveView() : setupView(); }

$v.addEventListener("click", async (e) => {
  const t = e.target.closest("button, input[type=radio]"); if (!t) return;
  if (t.name === "bk") { pick.booking = t.value; draw(); return; }
  if (t.dataset.game) { pick.game = t.dataset.game; draw(); return; }
  try {
    if (t.id === "go") {
      Object.assign(pick, { room: $v.querySelector("#room").value, tv: $v.querySelector("#tv").value, heatMin: +$v.querySelector("#heat").value, prize: $v.querySelector("#prize").value });
      t.disabled = true; await api("/api/card-night/start", { method: "POST", body: pick }); toast("Lobby open. Guests can scan the QR on the TV."); return load();
    }
    if (t.dataset.ctl) { await api("/api/card-night/control", { method: "POST", body: { action: t.dataset.ctl } }); return load(); }
    if (t.dataset.skip) { await api("/api/card-night/control", { method: "POST", body: { action: "skip", pit: +t.dataset.skip } }); return load(); }
    if (t.id === "end") { if (!confirm("End card night for everyone?")) return; const r = await api("/api/card-night/end", { method: "POST" }); toast(r.restored ? `Ended. TV ${r.restored.tv} is back to its usual screen.` : "Card night ended."); return load(); }
  } catch (err) { t.disabled = false; toast(err.message || "That didn't work."); }
});
load().catch((e) => { $v.innerHTML = `<p class="muted">${esc(e.message || "Couldn't load.")}</p>`; });
