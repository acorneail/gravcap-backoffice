// Enrollment and second-step sign-in screens. Written in plain steps for non-technical users.
import { api, esc } from "./common.js";
import { createPasskey, getPasskey, passkeyAbortMessage } from "./webauthn.js";

const goHome = (role) => { location.href = role === "admin" ? "/" : "/my-schedule.html"; };

function brand(title) {
  return `<div class="auth-brand">
    <img src="/assets/gravcap-logo.png" alt="Gravcap Brewing" width="206" height="240" />
    <div class="brand-name">GRAVCAP BREWING</div>
    <div class="brand-sub">${esc(title)}</div>
  </div>`;
}

function errBox() { return `<p class="error-text" data-err hidden role="alert"></p>`; }
function showErr(root, msg) { const el = root.querySelector("[data-err]"); if (!el) return; el.textContent = msg; el.hidden = !msg; }

export function startEnrollment(root, { ticket = null, name, role, session = false }) {
  root.hidden = false;
  const ctx = { ticket, name, role, session };
  renderChoice(root, ctx);
}

function renderChoice(root, ctx) {
  root.innerHTML = `<div class="auth-card auth-card-wide">
    ${brand("Add a second step to your login")}
    <p>Hi${ctx.name ? ` ${esc(ctx.name.split(" ")[0])}` : ""}. This keeps your manager account safer. Use the fingerprint or face unlock you already use on this Mac or phone.</p>
    ${errBox()}
    <button class="btn btn-primary" type="button" data-passkey id="setupPasskeyBtn">Set up Touch ID / Face ID</button>
  </div>`;
  root.querySelector("[data-passkey]").addEventListener("click", () => doRegisterPasskey(root, ctx));
}

async function doRegisterPasskey(root, ctx) {
  showErr(root, "");
  const btn = root.querySelector("[data-passkey]");
  if (btn) { btn.disabled = true; btn.textContent = "Waiting for Touch ID or Face ID…"; }
  try {
    const started = await api("/api/auth/passkey/register/options", { method: "POST", body: ctx.ticket ? { ticket: ctx.ticket } : {} });
    if (started.ticket) ctx.ticket = started.ticket;
    const cred = await createPasskey(started.options);
    const r = await api("/api/auth/passkey/register", { method: "POST", body: { ticket: ctx.ticket, credential: cred } });
    if (r.ticket) ctx.ticket = r.ticket;
    await completeEnroll(root, ctx);
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = "Set up Touch ID / Face ID"; }
    showErr(root, passkeyAbortMessage(e));
  }
}

async function completeEnroll(root, ctx) {
  try {
    if (ctx.ticket) await api("/api/auth/enroll/complete", { method: "POST", body: { ticket: ctx.ticket } });
    if (ctx.onDone) { ctx.onDone(); return; }
    goHome(ctx.role || "admin");
  } catch (e) { showErr(root, e.message); }
}

export function startSecondStep(root, { ticket, methods = [], name, role }) {
  root.hidden = false;
  renderPasskeyPrompt(root, { ticket, methods, name, role });
}

function renderPasskeyPrompt(root, ctx, waiting = false) {
  root.innerHTML = `<div class="auth-card">
    ${brand("Use Touch ID or Face ID")}
    <p>${waiting ? "Your computer or phone will ask for your fingerprint or face." : "To finish signing in, use the fingerprint or face unlock on this device."}</p>
    ${errBox()}
    <button class="btn btn-primary" type="button" data-passkey id="verifyPasskeyBtn" ${waiting ? "disabled" : ""}>${waiting ? "Waiting for Touch ID or Face ID…" : "Continue with Touch ID / Face ID"}</button>
  </div>`;
  const go = async () => {
    const btn = root.querySelector("[data-passkey]");
    btn.disabled = true; btn.textContent = "Waiting for Touch ID or Face ID…";
    showErr(root, "");
    try {
      const { options } = await api("/api/auth/passkey/auth/options", { method: "POST", body: { ticket: ctx.ticket } });
      const cred = await getPasskey(options);
      const r = await api("/api/auth/passkey/auth/verify", { method: "POST", body: { ticket: ctx.ticket, credential: cred } });
      goHome(r.role || ctx.role);
    } catch (e) {
      btn.disabled = false; btn.textContent = "Continue with Touch ID / Face ID";
      showErr(root, passkeyAbortMessage(e));
    }
  };
  root.querySelector("[data-passkey]").addEventListener("click", go);
  if (waiting) go();
}

export async function signInWithPasskey(errEl) {
  if (errEl) { errEl.hidden = true; }
  try {
    const started = await api("/api/auth/passkey/login/options", { method: "POST", body: {} });
    const cred = await getPasskey(started.options);
    const r = await api("/api/auth/passkey/login/verify", { method: "POST", body: { ticket: started.ticket, credential: cred } });
    goHome(r.role);
  } catch (e) {
    if (errEl) { errEl.textContent = passkeyAbortMessage(e); errEl.hidden = false; }
    else throw e;
  }
}

export function securityCardHtml(data) {
  const keys = data.passkeys || [];
  return `
    <p class="card-subtitle" style="margin-top:0;">Sign in with Touch ID or Face ID on a Mac or phone.</p>
    <h3 class="section-title">Passkeys on your devices</h3>
    ${keys.length ? `<ul class="passkey-list">${keys.map((k) => `<li>
      <div><strong>${esc(k.name)}</strong><div class="small muted">Added ${esc(new Date(String(k.created_at).replace(" ","T")+"Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }))}${k.last_used_at ? ` · last used ${esc(new Date(String(k.last_used_at).replace(" ","T")+"Z").toLocaleDateString("en-US", { month: "short", day: "numeric" }))}` : ""}</div></div>
      <span><button class="btn btn-link btn-sm" type="button" data-rename-pk="${k.id}" data-name="${esc(k.name)}">Rename</button>
      <button class="btn btn-danger btn-sm" type="button" data-del-pk="${k.id}">Remove</button></span>
    </li>`).join("")}</ul>` : `<p class="small muted">None yet.</p>`}
    <button class="btn btn-primary btn-sm" type="button" data-add-pk id="addPasskeyBtn">Add Touch ID / Face ID</button>`;
}
