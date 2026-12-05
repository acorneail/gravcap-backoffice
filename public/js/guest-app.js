// GravCap guest app (guest hub phase 1): phone + first name + selfie, table QR check-in, table service, points and rewards,
// and a discreet Angel Shot (a bar menu item, or press and hold the logo).
const view = document.getElementById("ghView"), meBox = document.getElementById("ghMe"), sheetBox = document.getElementById("ghSheet"), toastEl = document.getElementById("ghToast");
const qs = new URLSearchParams(location.search);
const tableToken = qs.get("t"), angelToken = qs.get("angel");
let me = null, selfie = null, poll = null;

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
async function api(path, body, method) {
  const res = await fetch(path, { method: method || (body !== undefined ? "POST" : "GET"), credentials: "same-origin", headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = {}; try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) { const e = new Error(data.error || `Something went wrong (${res.status}).`); e.status = res.status; throw e; }
  return data;
}
let tt;
function toast(msg) { toastEl.textContent = msg; toastEl.hidden = false; clearTimeout(tt); tt = setTimeout(() => { toastEl.hidden = true; }, 3200); }
const fmtPhone = (v) => { const d = String(v).replace(/\D/g, "").slice(0, 10); return d.length > 6 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d.length > 3 ? `(${d.slice(0, 3)}) ${d.slice(3)}` : d; };
const ago = (iso) => { const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };

// ---------------- selfie: resize on the phone to a small square JPEG ----------------
function readSelfie(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error("Couldn't read that picture."));
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Couldn't read that picture."));
      img.onload = () => {
        const S = 360, c = document.createElement("canvas"); c.width = S; c.height = S;
        const side = Math.min(img.naturalWidth, img.naturalHeight);
        c.getContext("2d").drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, S, S);
        resolve(c.toDataURL("image/jpeg", 0.8));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}

// ---------------- sheets ----------------
function closeSheet() { sheetBox.innerHTML = ""; }
function sheet(html) {
  sheetBox.innerHTML = `<div class="gh-sheet-wrap"><button class="gh-sheet-bg" type="button" aria-label="Close" data-x></button><div class="gh-sheet" role="dialog" aria-modal="true">${html}</div></div>`;
  sheetBox.querySelectorAll("[data-x]").forEach((b) => b.addEventListener("click", closeSheet));
  return sheetBox.querySelector(".gh-sheet");
}

function openAngel() {
  const atTable = me?.checkin?.table;
  const s = sheet(`<p class="gh-kicker">BAR MENU</p><h2>Angel Shot</h2><p class="gh-muted">How would you like it?</p>
    <div class="gh-opts">
      <label class="gh-opt"><input type="radio" name="as" value="neat" /><span>Neat</span></label>
      <label class="gh-opt"><input type="radio" name="as" value="rocks" /><span>On the rocks</span></label>
      <label class="gh-opt"><input type="radio" name="as" value="lime" /><span>With lime</span></label>
    </div>
    ${atTable ? "" : `<label class="gh-field"><span>Where are you sitting?</span><input id="asSpot" maxlength="40" placeholder="Table number, bar, patio, restroom…" /></label>`}
    <p class="gh-err" id="asErr"></p>
    <button class="gh-btn gold" type="button" id="asGo">Order</button>
    <button class="gh-btn ghost" type="button" data-x>Not now</button>`);
  s.querySelector("[data-x].gh-btn").addEventListener("click", closeSheet);
  s.querySelector("#asGo").addEventListener("click", async () => {
    const style = s.querySelector('input[name="as"]:checked')?.value;
    if (!style) { s.querySelector("#asErr").textContent = "Pick one."; return; }
    const b = s.querySelector("#asGo"); b.disabled = true;
    try {
      const r = await api("/api/guest/angel", { style, spot: s.querySelector("#asSpot")?.value || "", token: angelToken || "" });
      sheet(`<div class="gh-sent"><div class="gh-check">✓</div><h2>${esc(r.message || "Order sent")}</h2></div><button class="gh-btn" type="button" data-x>Done</button>`);
    } catch (e) { s.querySelector("#asErr").textContent = e.message; b.disabled = false; }
  });
}

// press and hold the logo for the Angel Shot
(() => {
  const logo = document.getElementById("ghLogo"); let t = null;
  const start = (e) => { e.preventDefault(); t = setTimeout(() => { t = null; openAngel(); }, 700); };
  const stop = () => { if (t) clearTimeout(t); t = null; };
  logo.addEventListener("pointerdown", start); ["pointerup", "pointerleave", "pointercancel"].forEach((n) => logo.addEventListener(n, stop));
  logo.addEventListener("contextmenu", (e) => e.preventDefault());
})();

// ---------------- sign up / sign in ----------------
function drawJoin() {
  meBox.innerHTML = "";
  const checkinOff = me && me.checkin_enabled === false;
  view.innerHTML = `<section class="gh-hero"><h1>${checkinOff ? "Join GravCap" : tableToken ? "Check in to your table" : "Join GravCap"}</h1><p>${checkinOff ? "Join rewards now. Table check-in, points on your bill and calling your server open once we're connected to the register." : "Earn 1 point for every $1, call your server from your phone, and cash in rewards."}</p></section>
    ${checkinOff ? `<section class="gh-card gh-scan"><b>Table check-in isn't on yet</b><span>You can still join and order an Angel Shot.</span></section>` : ""}
    <form class="gh-card" id="joinForm" novalidate>
      <button class="gh-selfie" type="button" id="selfieBtn" aria-label="Take a selfie">${selfie ? `<img src="${selfie}" alt="Your selfie" />` : `<span>📷</span><b>Take a selfie</b><small>So your server knows who you are</small>`}</button>
      <input type="file" id="selfieIn" accept="image/*" capture="user" hidden />
      <label class="gh-field"><span>First name</span><input name="first_name" autocomplete="given-name" maxlength="30" /></label>
      <label class="gh-field"><span>Mobile number</span><input name="phone" type="tel" inputmode="tel" autocomplete="tel-national" placeholder="(248) 555-0123" /></label>
      <label class="gh-hp" aria-hidden="true"><span>Website</span><input name="website" tabindex="-1" autocomplete="off" /></label>
      <label class="gh-check21"><input type="checkbox" name="age_ok" /><span>I'm 21 or older.</span></label>
      <p class="gh-err" id="joinErr"></p>
      <button class="gh-btn gold" type="submit" id="joinGo">${!checkinOff && tableToken ? "Check in" : "Join"}</button>
      <p class="gh-fine">Your number is your account. Already joined on another phone? Just enter your number and tap ${!checkinOff && tableToken ? "Check in" : "Join"}.</p>
    </form>
    ${barMenu()}`;
  const f = view.querySelector("#joinForm"), inp = view.querySelector("#selfieIn");
  view.querySelector("#selfieBtn").addEventListener("click", () => inp.click());
  inp.addEventListener("change", async () => { const file = inp.files[0]; if (!file) return; try { selfie = await readSelfie(file); view.querySelector("#selfieBtn").innerHTML = `<img src="${selfie}" alt="Your selfie" />`; } catch (e) { toast(e.message); } });
  f.phone.addEventListener("input", () => { f.phone.value = fmtPhone(f.phone.value); });
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = view.querySelector("#joinErr"); err.textContent = "";
    const b = view.querySelector("#joinGo"); b.disabled = true;
    try {
      me = await api("/api/guest/signup", { first_name: f.first_name.value, phone: f.phone.value, selfie, age_ok: f.age_ok.checked, website: f.website.value });
      if (me.returning) toast(`Welcome back, ${me.guest.first_name}!`);
      await afterSignIn();
    } catch (x) { err.textContent = x.message; b.disabled = false; }
  });
  wireBarMenu();
}

async function afterSignIn() {
  if (tableToken && me.checkin_enabled) {
    try { me = await api("/api/guest/checkin", { t: tableToken }); toast(`You're checked in at Table ${me.checkin.table}.`); }
    catch (e) { toast(e.message); }
    history.replaceState(null, "", location.pathname + (angelToken ? `?angel=${encodeURIComponent(angelToken)}` : ""));
  } else if (tableToken && !me.checkin_enabled) {
    history.replaceState(null, "", location.pathname + (angelToken ? `?angel=${encodeURIComponent(angelToken)}` : ""));
  }
  drawHome();
}

// ---------------- home ----------------
function barMenu() {
  return `<section class="gh-card gh-menu"><h3>From the bar</h3>
    <button class="gh-mi" type="button" data-angel><span><b>Angel Shot</b><small>Ask how we make it</small></span><i>Order</i></button></section>`;
}
function wireBarMenu() { view.querySelectorAll("[data-angel]").forEach((b) => b.addEventListener("click", openAngel)); }

function drawHome() {
  const g = me.guest, ci = me.checkin;
  meBox.innerHTML = `<button class="gh-avatar" type="button" id="meBtn" aria-label="Your profile">${g.selfie ? `<img src="${g.selfie}" alt="" />` : esc(g.first_name[0] || "?")}</button>`;
  meBox.querySelector("#meBtn").addEventListener("click", openProfile);
  const next = me.ladder.filter((r) => r.redeemable).find((r) => r.points > g.available);
  const pend = me.pending.map((p) => `<div class="gh-code"><small>SHOW YOUR SERVER</small><b>${esc(p.code)}</b><span>${esc(p.reward_name)} · ${p.points} pts</span><em>Good until ${new Date(p.expires_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</em><button class="gh-link" type="button" data-cancel="${p.id}">Cancel</button></div>`).join("");
  view.innerHTML = `
    <section class="gh-points"><small>Hi ${esc(g.first_name)}</small><b>${g.available}</b><span>points${g.available !== g.points ? ` (${g.points - g.available} held for a reward code)` : ""}</span>
      ${next ? `<div class="gh-bar"><i style="width:${Math.min(100, Math.round((g.available / next.points) * 100))}%"></i></div><em>${next.points - g.available} to ${esc(next.name)}</em>` : ""}</section>
    ${pend}
    ${!me.checkin_enabled ? `<section class="gh-card gh-scan"><b>Table check-in isn't on yet</b><span>You can still join rewards and order an Angel Shot. Checking in at your table, calling your server and earning points on your bill open once we're connected to the register.</span></section>`
      : ci ? `<section class="gh-card gh-table"><div class="gh-table-h"><span>TABLE</span><b>${esc(ci.table)}</b><button class="gh-link" type="button" id="leaveBtn">Not here?</button></div>
        <div class="gh-svc">
          <button type="button" data-svc="refill"><span>🍺</span><b>Refill</b><small>Same again</small></button>
          <button type="button" data-svc="server"><span>🙋</span><b>Call my server</b><small>We'll come by</small></button>
          <button type="button" data-svc="check"><span>🧾</span><b>Ready for check</b><small>Bring the bill</small></button>
        </div></section>`
      : `<section class="gh-card gh-scan"><b>Scan the QR code on your table</b><span>to check in, earn points on your bill and call your server.</span></section>`}
    <section class="gh-card"><h3>Rewards</h3><p class="gh-muted">1 point for every $1 on your bill (before tax and tip).</p>
      <ul class="gh-ladder">${me.ladder.map((r) => `<li class="${g.available >= r.points && r.redeemable ? "ok" : ""}"><span class="pts">${r.points}</span><span class="nm">${esc(r.name)}${r.redeemable ? "" : `<small>${esc(r.note || "Coming soon")}</small>`}</span>${r.redeemable ? `<button type="button" data-redeem="${r.id}"${g.available >= r.points ? "" : " disabled"}>${g.available >= r.points ? "Get it" : `${r.points - g.available} to go`}</button>` : ""}</li>`).join("")}</ul></section>
    ${barMenu()}
    ${me.history.length ? `<section class="gh-card"><h3>Points history</h3><ul class="gh-hist">${me.history.map((h) => `<li><span>${esc(h.reason === "bill" ? "Bill" : h.reason === "redeem" ? "Reward" : "Adjustment")}${h.note ? ` · ${esc(h.note)}` : ""}<small>${esc(ago(h.created_at))}</small></span><b class="${h.delta < 0 ? "neg" : ""}">${h.delta > 0 ? "+" : ""}${h.delta}</b></li>`).join("")}</ul></section>` : ""}`;
  view.querySelectorAll("[data-svc]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try { const r = await api("/api/guest/service", { kind: b.dataset.svc }); toast(r.already ? "Already sent. Your server's on the way." : b.dataset.svc === "refill" ? `Refill sent${r.detail ? `: ${r.detail}` : ""}. Your server will confirm it.` : b.dataset.svc === "check" ? "Sent. Your server will bring the check." : "Sent. Your server's on the way."); }
    catch (e) { toast(e.message); }
    setTimeout(() => { b.disabled = false; }, 4000);
  }));
  view.querySelectorAll("[data-redeem]").forEach((b) => b.addEventListener("click", async () => {
    const r = me.ladder.find((x) => String(x.id) === b.dataset.redeem);
    const s = sheet(`<h2>${esc(r.name)}</h2><p class="gh-muted">Uses ${r.points} points. You'll get a code to show your server; it's good for 30 minutes.</p><button class="gh-btn gold" type="button" id="rdGo">Get my code</button><button class="gh-btn ghost" type="button" data-x>Not now</button>`);
    s.querySelector(".gh-btn.ghost").addEventListener("click", closeSheet);
    s.querySelector("#rdGo").addEventListener("click", async () => { try { me = await api("/api/guest/redeem", { reward_id: r.id }); closeSheet(); drawHome(); window.scrollTo(0, 0); } catch (e) { toast(e.message); } });
  }));
  view.querySelectorAll("[data-cancel]").forEach((b) => b.addEventListener("click", async () => { me = await api(`/api/guest/redeem/${b.dataset.cancel}/cancel`, {}); drawHome(); }));
  view.querySelector("#leaveBtn")?.addEventListener("click", async () => { me = await api("/api/guest/leave", {}); drawHome(); });
  wireBarMenu();
}

function openProfile() {
  const g = me.guest;
  let pic = null;
  const s = sheet(`<h2>Your profile</h2>
    <button class="gh-selfie small" type="button" id="pfPic">${g.selfie ? `<img src="${g.selfie}" alt="" />` : "<b>Take a selfie</b>"}</button><input type="file" id="pfIn" accept="image/*" capture="user" hidden />
    <label class="gh-field"><span>First name</span><input id="pfName" maxlength="30" value="${esc(g.first_name)}" /></label>
    <p class="gh-muted">Phone ending ${esc(g.phone_last4)}</p><p class="gh-err" id="pfErr"></p>
    <button class="gh-btn gold" type="button" id="pfSave">Save</button><button class="gh-btn ghost" type="button" id="pfOut">Sign out on this phone</button>`);
  const inp = s.querySelector("#pfIn");
  s.querySelector("#pfPic").addEventListener("click", () => inp.click());
  inp.addEventListener("change", async () => { try { pic = await readSelfie(inp.files[0]); s.querySelector("#pfPic").innerHTML = `<img src="${pic}" alt="" />`; } catch (e) { toast(e.message); } });
  s.querySelector("#pfSave").addEventListener("click", async () => { try { me = await api("/api/guest/profile", { first_name: s.querySelector("#pfName").value, ...(pic ? { selfie: pic } : {}) }, "PUT"); closeSheet(); drawHome(); toast("Saved."); } catch (e) { s.querySelector("#pfErr").textContent = e.message; } });
  s.querySelector("#pfOut").addEventListener("click", async () => { await api("/api/guest/signout", {}); me = null; selfie = null; closeSheet(); drawJoin(); });
}

async function load() {
  try { me = await api("/api/guest/me"); } catch (e) { view.innerHTML = `<p class="gh-err">${esc(e.message)}</p>`; return; }
  if (!me.guest) drawJoin(); else await afterSignIn();
  if (angelToken) openAngel();
  clearInterval(poll);
  poll = setInterval(async () => { if (document.hidden || !me?.guest || sheetBox.innerHTML) return; try { const n = await api("/api/guest/me"); if (JSON.stringify(n) !== JSON.stringify(me)) { me = n; if (me.guest) drawHome(); } } catch { /* offline: try again next time */ } }, 30000);
}
load();
