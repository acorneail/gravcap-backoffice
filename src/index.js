import { json, HttpError, readJson, redirect, requireString, isoDate, parseCookies } from "./lib/http.js";
import {
  getSessionUser, createSession, sessionCookie, clearSessionCookie, destroySession,
  createInvite, acceptInvite, lookupInvite, checkOrigin, requireRole, normEmail,
  startLogin, createTicket, readTicket, setTicketMeta, consumeTicket,
  beginPasskeyRegister, completePasskeyRegister, beginPasskeyAuth, completePasskeyAuth,
  listPasskeys, renamePasskey, removePasskey, resetTwoFactor, finishWithSession,
  twoFactorStatus, methodsFor, listAudit, writeAudit,
  clientIp
} from "./lib/auth.js";
import { assertNotLocked, recordFailure, clearFailures } from "./lib/ratelimit.js";
import { dateInTz, addDays, mondayOf, DEFAULT_TZ } from "./lib/time.js";
import { newState, consumeState, loadTokens, disconnect } from "./integrations/tokens.js";
import { squareConfig, squareCanWriteSchedule, squareAuthorizeUrl, squareExchangeCode, squareSyncAll } from "./integrations/square.js";
import { xeroConfig, xeroAuthorizeUrl, xeroExchangeCode, xeroSummary, selectTenant, pushBill } from "./integrations/xero.js";
import { loadExampleData, loadSquareExamples, clearExampleData, exampleStatus } from "./exampleData.js";
import { buildFixtures } from "./fixtures.js";
import { aggregatePours, computeVariance, purchasedBottlesByProduct, soldOzByProduct } from "../public/js/shared/analytics.js";
import { VENDORS, parseQuantity, parseDate, headerSignature } from "../public/js/shared/parsers.js";
import { mySchedule, createRequest, cancelRequest, listRequests, decideRequest, pendingCount } from "./schedule.js";
import { addShift, editShift, removeShift, markSquareDone, shiftHistory, listPendingSquare } from "./shifts.js";
import { sha256 } from "./lib/crypto.js";
import { registerRecipeRoutes } from "./recipes.js";
import { registerDeviceRoutes, getDevice, deviceGate, DEVICE_COOKIE } from "./devices.js";
import { registerKitchenRoutes } from "./kitchen.js";
import { registerCookRecipeRoutes } from "./cookRecipes.js";
import { registerServerTicketRoutes } from "./server-tickets.js";
import { registerDrinkRoutes, sweepDueNudges } from "./drinks.js";
import { registerPushRoutes } from "./push.js";
import { registerPosRoutes } from "./pos.js";
import { registerGuestHubRoutes, sweepHub } from "./guest-hub.js"; // guest hub phase 1: customer app at /guest/, server screen Tables, Angel Shot
import { registerManualRoutes, serveManual } from "./manuals.js";
import { registerHrRoutes, enforceDocsGate } from "./hr-docs.js";
import { registerSafetyRoutes, syncSafetyForUser } from "./safety-training.js";
import { registerStationRoutes } from "./stations/routes.js";
import { streamAssetFile } from "./stations/videos.js";
import { stationPage, STATION_PAGE_RE } from "./stations/core.js";
// --- events & tickets (merge: events branch) ---
import { registerEventRoutes, sweepEventOrders } from "./events.js";
import { registerRoomRoutes } from "./rooms.js";
import { previewGate, previewPage, PREVIEW_PAGE_RE, registerPreviewRoutes } from "./preview.js";
import { registerWatchVideoRoutes } from "./watch-videos.js";
import { TV_SCREENS_RE } from "./tv-screens.js";
import { TV_SWITCHER_RE, TV_VIEW_RE, tvSwitcherPage, tvViewPage, registerTvSwitcherRoutes } from "./tv-switcher.js"; // TV content switcher: floor map + the fixed /tv/1..6 TV pages
import { MUSIC_PAGE_RE, musicPage, registerTvMusicRoutes } from "./tv-music.js";
import { SCENES_PAGE_RE, scenesEditorPage, registerTvSceneRoutes } from "./tv-scenes.js";
import { registerAdvertiserRoutes } from "./advertisers.js"; // "Advertise on our TVs" page inquiries
import { registerWebsiteSignupRoutes } from "./website-signups.js"; // email signups from the public GravCap marketing site
import { registerTvFeedRoutes } from "./tv-feed.js"; // trivia TVs: ticker, Quickfire breaks, Rewards Club sign-up
import { registerTvTickerRoutes } from "./tv-ticker-sources.js"; // per-TV ticker source (events, weather, sports)
import { registerTriviaQuestionRoutes } from "./trivia-questions.js";
import { registerTriviaNightRoutes } from "./trivia-nights.js";
import { registerCardNightRoutes } from "./card-night.js"; // GravCap Card Night: staff start/control event card games on a TV
import { registerCommunityEventRoutes } from "./community-events.js"; // Community Events planning calendar (recurring Downtown Oxford events + GravCap notes)
import { registerCompetitionRoutes } from "./competition.js"; // Competition: competitor menus/prices + their events
import { DIGEST_PAGE_RE, weeklyDigestPage, registerWeeklyDigestRoutes, maybeSendWeeklyDigest } from "./weekly-digest.js";
import { registerWebsiteCmsRoutes } from "./website-cms.js"; // owners edit the public website (text, photos, sections, live events)
import { registerAutomationRoutes, runScheduledAutomations } from "./automations.js"; // weekly competitor menus, local events, flag email, signup/reward digest sections // weekly owner/manager digest (competitor events now; more sections later)

const SETTING_KEYS = [
  "variance_threshold_pct", "price_alert_pct",
  "xero_contact_sysco", "xero_contact_liquor", "xero_contact_brewing",
  "xero_account_sysco", "xero_account_liquor", "xero_account_brewing"
];

function tz(env) { return env.BUSINESS_TZ || DEFAULT_TZ; }

async function getSettings(db) {
  const rows = (await db.prepare("SELECT key, value FROM settings").all()).results;
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

function periodRange(period, env) {
  const today = dateInTz(new Date(), tz(env));
  if (period === "today") return { from: today, to: today };
  if (period === "month") return { from: today.slice(0, 8) + "01", to: today };
  return { from: addDays(today, -6), to: today };
}

// ---------------- route table ----------------
const routes = [];
function route(method, pattern, role, handler) {
  const keys = [];
  const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return "([^/]+)"; }) + "$");
  routes.push({ method, re, keys, role, handler });
}

function okSession(r) {
  const token = r.token;
  const body = { ...r };
  delete body.token;
  return json(body, 200, token ? { "set-cookie": sessionCookie(token) } : {});
}

async function actorFrom(env, request, body, purposes) {
  if (body?.ticket) return readTicket(env.DB, body.ticket, purposes);
  const user = await getSessionUser(env.DB, request);
  if (!user) throw new HttpError(401, "Please sign in.");
  return { user, row: null, meta: {} };
}

// ---- auth (public)
route("POST", "/api/auth/login", null, async ({ env, request }) => {
  const body = await readJson(request);
  return okSession(await startLogin(env.DB, body.email, body.password, { ip: clientIp(request), request }));
});
route("POST", "/api/auth/logout", null, async ({ env, request }) => {
  await destroySession(env.DB, request);
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
});
route("GET", "/api/me", null, async ({ user, env }) => {
  if (!user) return json({ user: null });
  return json({ user: await twoFactorStatus(env.DB, user.id) });
});
route("GET", "/api/invites/:token", null, async ({ env, params }) => {
  const inv = await lookupInvite(env.DB, params.token);
  if (!inv) throw new HttpError(404, "This invite link has expired or was already used.");
  return json(inv);
});
route("POST", "/api/invites/accept", null, async ({ env, request }) => {
  const ip = clientIp(request);
  await assertNotLocked(env.DB, { ip, kind: "invite" });
  const body = await readJson(request);
  try {
    const user = await acceptInvite(env.DB, body.token, body.password);
    await syncSafetyForUser(env, user.id, { reason: "hire", actor: null, notify: false });
    if (user.role === "admin") {
      const ticket = await createTicket(env.DB, user.id, "enroll");
      return json({ status: "enroll", ok: true, ticket, name: user.name, role: user.role });
    }
    const token = await createSession(env.DB, user.id);
    return json({ status: "ok", ok: true, role: user.role }, 200, { "set-cookie": sessionCookie(token) });
  } catch (e) {
    if (e instanceof HttpError && (e.status === 400 && /expired or was already used/.test(e.message))) {
      await recordFailure(env.DB, { ip, kind: "invite" });
    }
    throw e;
  }
});

// Two-step login and passkeys (ticket or existing session).
// A manager who set their password from an invite may already be in session mode: the passkey step hands out an
// "add_passkey" ticket, and enroll/complete must accept it too.
const SETUP_TICKETS = ["enroll", "add_passkey"];
const CODES_REMOVED = "Sign in with Touch ID or Face ID. Authenticator apps and backup codes are no longer used.";
route("POST", "/api/auth/2fa/totp/start", null, async () => { throw new HttpError(400, CODES_REMOVED); });
route("POST", "/api/auth/2fa/totp/confirm", null, async () => { throw new HttpError(400, CODES_REMOVED); });
route("POST", "/api/auth/2fa/verify", null, async ({ env, request }) => {
  const body = await readJson(request);
  const ip = clientIp(request);
  const { user } = await readTicket(env.DB, body.ticket, "verify");
  await assertNotLocked(env.DB, { email: user.email, ip, kind: "2fa" });
  await recordFailure(env.DB, { email: user.email, ip, kind: "2fa" });
  throw new HttpError(400, CODES_REMOVED);
});
route("POST", "/api/auth/passkey/register/options", null, async ({ env, request }) => {
  const body = await readJson(request);
  let ticket = body.ticket, user, meta = {};
  if (ticket) {
    const t = await readTicket(env.DB, ticket, ["enroll", "add_passkey"]);
    user = t.user; meta = t.meta;
  } else {
    user = await getSessionUser(env.DB, request);
    if (!user) throw new HttpError(401, "Please sign in.");
    ticket = await createTicket(env.DB, user.id, "add_passkey");
  }
  const options = await beginPasskeyRegister(env.DB, request, env, user);
  await setTicketMeta(env.DB, ticket, { ...meta, challenge: options.challenge, kind: "reg" });
  return json({ ticket, options });
});
route("POST", "/api/auth/passkey/register", null, async ({ env, request }) => {
  const body = await readJson(request);
  const t = await readTicket(env.DB, body.ticket, ["enroll", "add_passkey"]);
  if (!t.meta.challenge) throw new HttpError(400, "Start set-up again so a new passkey can be created.");
  await setTicketMeta(env.DB, body.ticket, { ...t.meta, challenge: null }); // single-use challenge
  const r = await completePasskeyRegister(env.DB, request, env, t.user, {
    response: body.credential, name: body.name, expectedChallenge: t.meta.challenge, ip: clientIp(request)
  });
  return json({ ticket: body.ticket, ...r });
});
route("POST", "/api/auth/passkey/auth/options", null, async ({ env, request }) => {
  const body = await readJson(request);
  const t = await readTicket(env.DB, body.ticket, "verify");
  const options = await beginPasskeyAuth(env.DB, request, env, t.user);
  await setTicketMeta(env.DB, body.ticket, { ...t.meta, challenge: options.challenge, kind: "auth" });
  return json({ options });
});
route("POST", "/api/auth/passkey/auth/verify", null, async ({ env, request }) => {
  const body = await readJson(request);
  const t = await readTicket(env.DB, body.ticket, "verify");
  if (!t.meta.challenge) throw new HttpError(400, "That step expired. Please sign in again.");
  await setTicketMeta(env.DB, body.ticket, { ...t.meta, challenge: null });
  return okSession(await completePasskeyAuth(env.DB, request, env, {
    response: body.credential, expectedChallenge: t.meta.challenge, expectedUserId: t.user.id, ip: clientIp(request), ticket: body.ticket
  }));
});
route("POST", "/api/auth/passkey/login/options", null, async ({ env, request }) => {
  await assertNotLocked(env.DB, { ip: clientIp(request), kind: "2fa" });
  const options = await beginPasskeyAuth(env.DB, request, env, null);
  const ticket = await createTicket(env.DB, null, "passkey_login", { challenge: options.challenge, kind: "auth" });
  return json({ ticket, options });
});
route("POST", "/api/auth/passkey/login/verify", null, async ({ env, request }) => {
  const body = await readJson(request);
  const ip = clientIp(request);
  const t = await env.DB.prepare("SELECT * FROM auth_tickets WHERE ticket_hash = ?").bind(await sha256(String(body.ticket || ""))).first();
  const meta = t?.meta ? JSON.parse(t.meta) : {};
  if (!t || t.used_at || new Date(t.expires_at) < new Date() || t.purpose !== "passkey_login" || !meta.challenge) {
    throw new HttpError(401, "That step expired. Please sign in again.");
  }
  await setTicketMeta(env.DB, body.ticket, { ...meta, challenge: null });
  return okSession(await completePasskeyAuth(env.DB, request, env, {
    response: body.credential, expectedChallenge: meta.challenge, ip, ticket: body.ticket, request
  }));
});
route("POST", "/api/auth/enroll/complete", null, async ({ env, request }) => {
  const body = await readJson(request);
  const t = await readTicket(env.DB, body.ticket, SETUP_TICKETS);
  if (t.row.purpose !== "enroll") {
    // Session mode: already signed in. Only close the step if this is that same person's session.
    const me = await getSessionUser(env.DB, request);
    if (!me || me.id !== t.user.id) throw new HttpError(401, "That step expired. Please sign in again.");
    if (me.needs_enroll) throw new HttpError(400, "Set up Touch ID or Face ID first.");
    await consumeTicket(env.DB, body.ticket);
    return json({ status: "ok", role: me.role });
  }
  return okSession(await finishWithSession(env.DB, t.user, body.ticket, request));
});
route("GET", "/api/auth/passkeys", "any", async ({ env, user }) => json({ passkeys: await listPasskeys(env.DB, user.id), ...(await methodsFor(env.DB, user)) }));
route("POST", "/api/auth/passkeys/:id", "any", async ({ env, user, params, request }) => json(await renamePasskey(env.DB, user, params.id, (await readJson(request)).name)));
route("DELETE", "/api/auth/passkeys/:id", "any", async ({ env, user, params, request }) => json(await removePasskey(env.DB, user, params.id, { ip: clientIp(request) })));
route("POST", "/api/auth/recovery/new", "any", async () => { throw new HttpError(400, "Authenticator apps and backup codes are no longer used."); });


// ---- employee (any signed-in user)
route("GET", "/api/me/schedule", "any", async ({ env, user }) => json(await mySchedule(env, user)));
route("POST", "/api/me/requests", "any", async ({ env, user, request }) => json(await createRequest(env, user, await readJson(request)), 201));
route("POST", "/api/me/requests/:id/cancel", "any", async ({ env, user, params }) => { await cancelRequest(env, user, +params.id); return json({ ok: true }); });

// ---- admin
route("GET", "/api/status", "admin", async ({ env }) => {
  const sq = squareConfig(env), xc = xeroConfig(env);
  const sqTok = await env.DB.prepare("SELECT meta, updated_at FROM oauth_tokens WHERE provider = 'square'").first();
  const xTok = await env.DB.prepare("SELECT meta, updated_at FROM oauth_tokens WHERE provider = 'xero'").first();
  const s = await getSettings(env.DB);
  const xMeta = xTok ? JSON.parse(xTok.meta) : {};
  return json({
    square: { mode: sq.mode, configured: sq.configured, connected: !!sqTok, schedule_write: squareCanWriteSchedule(env), last_sync: s.square_last_sync || null, redirect_uri: sq.redirectUri },
    xero: { mode: xc.mode, configured: xc.configured, connected: !!xTok, tenants: xMeta.tenants || [], tenant_id: xMeta.tenant_id || null, redirect_uri: xc.redirectUri, scopes: xc.scopes },
    example: await exampleStatus(env.DB),
    pending_requests: await pendingCount(env)
  });
});

route("POST", "/api/example-data/load", "admin", async ({ env }) => json(await loadExampleData(env.DB, { tz: tz(env) })));
route("POST", "/api/example-data/clear", "admin", async ({ env }) => { await clearExampleData(env.DB); return json({ ok: true }); });

route("GET", "/api/settings", "admin", async ({ env }) => {
  const s = await getSettings(env.DB);
  return json(Object.fromEntries(SETTING_KEYS.map((k) => [k, s[k] ?? ""])));
});
route("POST", "/api/settings", "admin", async ({ env, request }) => {
  const body = await readJson(request);
  const stmts = [];
  for (const k of SETTING_KEYS) {
    if (body[k] === undefined) continue;
    let v = String(body[k]).trim().slice(0, 120);
    if (k.endsWith("_pct")) {
      const n = parseFloat(v);
      if (!Number.isFinite(n) || n < 0 || n > 100) throw new HttpError(400, "Percentages must be between 0 and 100.");
      v = String(n);
    }
    stmts.push(env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(k, v));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return json({ ok: true });
});

// users / invites
route("GET", "/api/users", "admin", async ({ env }) => {
  const users = (await env.DB.prepare(`SELECT u.id, u.email, u.name, u.role, u.disabled, u.square_team_member_id, u.totp_enrolled_at,
            tm.name AS team_member_name, (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkey_count
       FROM users u LEFT JOIN team_members tm ON tm.id = u.square_team_member_id ORDER BY u.role, u.name`).all()).results
    .map((u) => ({ ...u, totp_enrolled: !!u.totp_enrolled_at, has_2fa: !!u.passkey_count }));
  const invites = (await env.DB.prepare("SELECT email, name, expires_at, created_at FROM invites WHERE used_at IS NULL AND expires_at > ? ORDER BY created_at DESC").bind(new Date().toISOString()).all()).results;
  return json({ users, invites });
});
route("POST", "/api/users/:id/reset-2fa", "admin", async ({ env, user, params, request }) => json(await resetTwoFactor(env.DB, user, params.id, { ip: clientIp(request) })));
route("GET", "/api/security-audit", "admin", async ({ env }) => json({ events: await listAudit(env.DB) }));
route("POST", "/api/invites", "admin", async ({ env, user, request }) => {
  const body = await readJson(request);
  const email = normEmail(requireString(body.email, "Email", 200));
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, "Enter a valid email.");
  const name = requireString(body.name, "Name", 120);
  let tmId = body.square_team_member_id || null;
  if (tmId && !(await env.DB.prepare("SELECT id FROM team_members WHERE id = ?").bind(tmId).first())) throw new HttpError(400, "Unknown team member.");
  const inv = await createInvite(env.DB, { email, name, squareTeamMemberId: tmId, createdBy: user.id });
  const origin = new URL(request.url).origin;
  return json({ invite_url: `${origin}/invite.html#${inv.token}`, expires_at: inv.expires_at }, 201);
});
route("POST", "/api/users/:id/enable", "admin", async ({ env, params }) => {
  const u = await env.DB.prepare("SELECT id, disabled FROM users WHERE id = ?").bind(+params.id).first();
  if (!u) throw new HttpError(404, "That login isn't here anymore.");
  if (!u.disabled) throw new HttpError(409, "That login is already on.");
  await env.DB.prepare("UPDATE users SET disabled = 0 WHERE id = ?").bind(u.id).run();   // they sign in again with their own password and 2-step
  return json({ ok: true });
});
route("POST", "/api/users/:id/disable", "admin", async ({ env, user, params }) => {
  if (+params.id === user.id) throw new HttpError(400, "You can't turn off your own login.");
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET disabled = 1 WHERE id = ?").bind(+params.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(+params.id)
  ]);
  return json({ ok: true });
});

// Square
route("GET", "/api/square/connect", "admin", async ({ env, user }) => redirect(squareAuthorizeUrl(env, await newState(env, "square", user.id))));
route("GET", "/api/square/callback", "admin", async ({ env, user, url }) => {
  if (url.searchParams.get("error")) return redirect("/#settings?square=denied");
  await consumeState(env, "square", url.searchParams.get("state"), user.id);
  await squareExchangeCode(env, requireString(url.searchParams.get("code"), "code", 2000));
  return redirect("/#settings?square=connected");
});
route("POST", "/api/square/disconnect", "admin", async ({ env }) => { await disconnect(env, "square"); return json({ ok: true }); });
route("POST", "/api/square/sync", "admin", async ({ env }) => {
  const c = squareConfig(env);
  if (!c.configured || !(await loadTokens(env, "square"))) {
    await loadSquareExamples(env.DB, buildFixtures(new Date(), tz(env)));
    return json({ example: true, message: "Square isn't connected yet, so example staff, shifts and sales were refreshed." });
  }
  return json({ example: false, ...(await squareSyncAll(env)) });
});

// Xero
route("GET", "/api/xero/connect", "admin", async ({ env, user }) => redirect(xeroAuthorizeUrl(env, await newState(env, "xero", user.id))));
route("GET", "/api/xero/callback", "admin", async ({ env, user, url }) => {
  if (url.searchParams.get("error")) return redirect("/#settings?xero=denied");
  await consumeState(env, "xero", url.searchParams.get("state"), user.id);
  await xeroExchangeCode(env, requireString(url.searchParams.get("code"), "code", 2000));
  return redirect("/#settings?xero=connected");
});
route("POST", "/api/xero/disconnect", "admin", async ({ env }) => { await disconnect(env, "xero"); return json({ ok: true }); });
route("POST", "/api/xero/tenant", "admin", async ({ env, request }) => json(await selectTenant(env, (await readJson(request)).tenant_id)));

async function xeroData(env, period) {
  const today = dateInTz(new Date(), tz(env));
  const from = period === "ytd" ? today.slice(0, 5) + "01-01" : today.slice(0, 8) + "01";
  const xc = xeroConfig(env);
  if (!xc.configured || !(await loadTokens(env, "xero"))) {
    const fx = buildFixtures(new Date(), tz(env)).xero;
    return { example: true, from, to: today, pnl: fx.pnl[period === "ytd" ? "ytd" : "mtd"], bank: fx.bank, bills: fx.bills };
  }
  return { example: false, from, to: today, ...(await xeroSummary(env, { from, to: today })) };
}
route("GET", "/api/xero/summary", "admin", async ({ env, url }) => json(await xeroData(env, url.searchParams.get("period") || "mtd")));

// Dashboard
route("GET", "/api/dashboard", "admin", async ({ env, url }) => {
  const period = url.searchParams.get("period") || "week";
  const { from, to } = periodRange(period, env);
  const sales = (await env.DB.prepare(
    "SELECT bucket, SUM(gross_cents - discount_cents) AS net, SUM(quantity) AS qty, MAX(is_example) AS ex FROM sales_lines WHERE business_date BETWEEN ? AND ? AND is_void = 0 GROUP BY bucket"
  ).bind(from, to).all()).results;
  const cogs = (await env.DB.prepare(
    "SELECT vendor, SUM(total_cents) AS total, MAX(is_example) AS ex FROM uploads WHERE invoice_date BETWEEN ? AND ? GROUP BY vendor"
  ).bind(from, to).all()).results;
  const top = (await env.DB.prepare(
    "SELECT item_name, bucket, SUM(quantity) AS qty, SUM(gross_cents - discount_cents) AS net FROM sales_lines WHERE business_date BETWEEN ? AND ? AND is_void = 0 GROUP BY item_name, bucket ORDER BY net DESC LIMIT 6"
  ).bind(from, to).all()).results;
  const costs = await costChanges(env);
  let xero = null;
  try { xero = await xeroData(env, "mtd"); } catch (e) { xero = { error: e.message }; }
  let variance = null;
  try { variance = await varianceReport(env, {}); } catch { variance = null; }
  return json({
    period, from, to, sales, cogs, top,
    alerts: costs.rows.filter((r) => r.alert).slice(0, 5),
    variance_flags: variance ? variance.rows.filter((r) => r.flagged).map((r) => ({ name: r.name, var_oz: r.var_oz, var_pct: r.var_pct })) : [],
    variance_period: variance ? { from: variance.begin?.count_date, to: variance.end?.count_date } : null,
    pending_requests: await pendingCount(env),
    xero,
    example: (await exampleStatus(env.DB)).any
  });
});

// Pours
route("GET", "/api/pours", "admin", async ({ env, url }) => {
  const today = dateInTz(new Date(), tz(env));
  const to = url.searchParams.get("to") ? isoDate(url.searchParams.get("to"), "to") : addDays(today, -1);
  const from = url.searchParams.get("from") ? isoDate(url.searchParams.get("from"), "from") : addDays(to, -6);
  if (from > to) throw new HttpError(400, "Start date must be before end date.");
  const lines = (await env.DB.prepare(
    "SELECT business_date, team_member_id, bucket, quantity, gross_cents, discount_cents, is_void, is_example FROM sales_lines WHERE business_date BETWEEN ? AND ?"
  ).bind(from, to).all()).results;
  const agg = aggregatePours(lines, { bucket: url.searchParams.get("bucket") || "all", teamMemberId: url.searchParams.get("member") || "all" });
  const team = (await env.DB.prepare("SELECT id, name, job_title FROM team_members ORDER BY name").all()).results;
  const days = [];
  for (let d = from; d <= to && days.length < 62; d = addDays(d, 1)) days.push(d);
  return json({ from, to, days, team, ...agg, example: lines.some((l) => l.is_example) });
});

// Products, pour specs, counts, variance
route("GET", "/api/products", "admin", async ({ env }) => {
  const products = (await env.DB.prepare("SELECT * FROM products WHERE active = 1 ORDER BY name").all()).results;
  const specs = (await env.DB.prepare("SELECT * FROM pour_specs ORDER BY square_item_name").all()).results;
  const items = (await env.DB.prepare("SELECT DISTINCT item_name FROM sales_lines WHERE bucket = 'liquor' ORDER BY item_name").all()).results.map((r) => r.item_name);
  return json({ products: products.map((p) => ({ ...p, specs: specs.filter((s) => s.product_id === p.id) })), square_items: items });
});
route("POST", "/api/products", "admin", async ({ env, request }) => {
  const b = await readJson(request);
  const name = requireString(b.name, "Product name", 120);
  const size = requireString(b.size_label, "Bottle size", 30);
  const oz = parseQuantity(b.bottle_oz);
  if (!oz || oz <= 0 || oz > 300) throw new HttpError(400, "Bottle ounces must be a positive number.");
  const cost = Math.round((parseQuantity(b.bottle_cost) || 0) * 100);
  const r = await env.DB.prepare("INSERT INTO products (name, size_label, bottle_oz, bottle_cost_cents) VALUES (?, ?, ?, ?)").bind(name, size, oz, cost).run();
  return json({ id: r.meta.last_row_id }, 201);
});
route("POST", "/api/pour-specs", "admin", async ({ env, request }) => {
  const b = await readJson(request);
  const oz = parseQuantity(b.oz_per_sale);
  if (!oz || oz <= 0 || oz > 20) throw new HttpError(400, "Ounces per drink must be between 0 and 20.");
  const item = requireString(b.square_item_name, "Square item", 200);
  await env.DB.prepare("INSERT OR REPLACE INTO pour_specs (product_id, square_item_name, oz_per_sale) VALUES (?, ?, ?)").bind(+b.product_id, item, oz).run();
  return json({ ok: true }, 201);
});
route("DELETE", "/api/pour-specs/:id", "admin", async ({ env, params }) => { await env.DB.prepare("DELETE FROM pour_specs WHERE id = ?").bind(+params.id).run(); return json({ ok: true }); });

route("GET", "/api/counts", "admin", async ({ env }) => {
  const counts = (await env.DB.prepare("SELECT c.*, COUNT(l.product_id) AS products FROM bottle_counts c LEFT JOIN bottle_count_lines l ON l.count_id = c.id GROUP BY c.id ORDER BY c.count_date DESC LIMIT 60").all()).results;
  const last = counts[0] ? (await env.DB.prepare("SELECT product_id, bottles FROM bottle_count_lines WHERE count_id = ?").bind(counts[0].id).all()).results : [];
  return json({ counts, last_lines: last });
});
route("POST", "/api/counts", "admin", async ({ env, request }) => {
  const b = await readJson(request);
  const date = isoDate(b.count_date, "Count date");
  if (!["weekly", "monthly"].includes(b.count_type)) throw new HttpError(400, "Choose weekly or monthly.");
  const by = requireString(b.counted_by, "Counted by", 80);
  const lines = Array.isArray(b.lines) ? b.lines : [];
  if (!lines.length) throw new HttpError(400, "Enter at least one bottle count.");
  for (const l of lines) {
    const n = Number(l.bottles);
    if (!Number.isFinite(n) || n < 0 || n > 10000) throw new HttpError(400, "Counts must be 0 or more.");
    if (Math.abs(Math.round(n * 10) - n * 10) > 1e-6) throw new HttpError(400, "Count partial bottles in tenths (for example 4.3).");
  }
  const r = await env.DB.prepare("INSERT INTO bottle_counts (count_date, count_type, counted_by) VALUES (?, ?, ?)").bind(date, b.count_type, by).run();
  const id = r.meta.last_row_id;
  await env.DB.batch(lines.map((l) => env.DB.prepare("INSERT INTO bottle_count_lines (count_id, product_id, bottles, note) VALUES (?, ?, ?, ?)").bind(id, +l.product_id, Number(l.bottles), l.note ? String(l.note).slice(0, 200) : null)));
  return json({ id }, 201);
});

async function varianceReport(env, { beginId, endId }) {
  const counts = (await env.DB.prepare("SELECT * FROM bottle_counts ORDER BY count_date DESC, id DESC").all()).results;
  let end = endId ? counts.find((c) => c.id === endId) : counts[0];
  let begin = beginId ? counts.find((c) => c.id === beginId) : counts.find((c) => end && c.count_date < end.count_date);
  const settings = await getSettings(env.DB);
  const threshold = parseFloat(settings.variance_threshold_pct || "8");
  const products = (await env.DB.prepare("SELECT * FROM products WHERE active = 1 ORDER BY name").all()).results;
  if (!begin || !end) return { counts, begin: begin || null, end: end || null, threshold_pct: threshold, rows: [], totals: null, needs_counts: true };
  if (begin.count_date >= end.count_date) throw new HttpError(400, "The starting count must be before the ending count.");
  const lineMap = async (id) => Object.fromEntries((await env.DB.prepare("SELECT product_id, bottles FROM bottle_count_lines WHERE count_id = ?").bind(id).all()).results.map((r) => [r.product_id, r.bottles]));
  const purchases = (await env.DB.prepare(
    "SELECT l.product_id, l.quantity, l.units_per_case FROM upload_lines l JOIN uploads u ON u.id = l.upload_id WHERE u.vendor = 'liquor' AND u.invoice_date > ? AND u.invoice_date <= ? AND l.product_id IS NOT NULL"
  ).bind(begin.count_date, end.count_date).all()).results;
  const sales = (await env.DB.prepare(
    "SELECT item_name, quantity, team_member_id, is_void, is_example FROM sales_lines WHERE business_date > ? AND business_date <= ?"
  ).bind(begin.count_date, end.count_date).all()).results;
  const specs = (await env.DB.prepare("SELECT * FROM pour_specs").all()).results;
  const sold = soldOzByProduct(sales, specs);
  const names = Object.fromEntries((await env.DB.prepare("SELECT id, name FROM team_members").all()).results.map((t) => [t.id, t.name]));
  const bartenders = Object.fromEntries(Object.entries(sold.bartenders).map(([pid, ids]) => [pid, ids.map((i) => names[i] || i)]));
  const result = computeVariance({
    products, begin: await lineMap(begin.id), end: await lineMap(end.id), purchasedBottles: purchasedBottlesByProduct(purchases), soldOz: sold.oz, bartenders
  }, threshold);
  return { counts, begin, end, ...result, example: !!(begin.is_example || end.is_example || sales.some((s) => s.is_example)) };
}
route("GET", "/api/variance", "admin", async ({ env, url }) => json(await varianceReport(env, {
  beginId: url.searchParams.get("begin") ? +url.searchParams.get("begin") : null,
  endId: url.searchParams.get("end") ? +url.searchParams.get("end") : null
})));

// Uploads
route("GET", "/api/mappings/:vendor", "admin", async ({ env, params }) => {
  const row = await env.DB.prepare("SELECT mapping, headers, updated_at FROM column_mappings WHERE vendor = ?").bind(params.vendor).first();
  return json(row ? { mapping: JSON.parse(row.mapping), headers: row.headers, updated_at: row.updated_at } : { mapping: null });
});
route("GET", "/api/uploads", "admin", async ({ env }) => json({
  uploads: (await env.DB.prepare("SELECT * FROM uploads ORDER BY invoice_date DESC, id DESC LIMIT 100").all()).results
}));
route("GET", "/api/uploads/:id", "admin", async ({ env, params }) => {
  const upload = await env.DB.prepare("SELECT * FROM uploads WHERE id = ?").bind(+params.id).first();
  if (!upload) throw new HttpError(404, "Upload not found.");
  const lines = (await env.DB.prepare("SELECT * FROM upload_lines WHERE upload_id = ?").bind(upload.id).all()).results;
  return json({ upload, lines });
});
route("POST", "/api/uploads", "admin", async ({ env, user, request }) => {
  const b = await readJson(request, 5_000_000);
  if (!VENDORS[b.vendor]) throw new HttpError(400, "Choose Sysco, liquor distributor or brewing supplies.");
  const fileName = requireString(b.file_name, "File name", 200);
  const invoiceDate = parseDate(b.invoice_date) || dateInTz(new Date(), tz(env));
  const lines = Array.isArray(b.lines) ? b.lines : [];
  if (!lines.length) throw new HttpError(400, "No line items to save.");
  if (lines.length > 5000) throw new HttpError(400, "That file has more than 5,000 lines.");
  const clean = lines.map((l, i) => {
    const q = Number(l.quantity), u = Math.round(Number(l.unit_cost_cents)), e = Math.round(Number(l.ext_cents));
    if (!l.description || !Number.isFinite(q) || !Number.isFinite(u) || !Number.isFinite(e)) throw new HttpError(400, `Line ${i + 1} is missing a description, quantity or price.`);
    return { sku: l.sku ? String(l.sku).slice(0, 60) : null, description: String(l.description).slice(0, 300), quantity: q, unit: l.unit ? String(l.unit).slice(0, 40) : null, units_per_case: Number(l.units_per_case) > 0 ? Number(l.units_per_case) : 1, unit_cost_cents: u, ext_cents: e };
  });
  const products = b.vendor === "liquor" ? (await env.DB.prepare("SELECT id, name FROM products").all()).results : [];
  const match = (desc) => products.find((p) => desc.toLowerCase().includes(p.name.toLowerCase()))?.id || null;
  const total = clean.reduce((s, l) => s + l.ext_cents, 0);
  if (b.mapping && Array.isArray(b.headers)) {
    await env.DB.prepare("INSERT OR REPLACE INTO column_mappings (vendor, mapping, headers, updated_at) VALUES (?, ?, ?, datetime('now'))")
      .bind(b.vendor, JSON.stringify(b.mapping), headerSignature(b.headers)).run();
  }
  const r = await env.DB.prepare(
    "INSERT INTO uploads (vendor, file_name, invoice_number, invoice_date, total_cents, line_count, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(b.vendor, fileName, b.invoice_number ? String(b.invoice_number).slice(0, 60) : null, invoiceDate, total, clean.length, user.id).run();
  const id = r.meta.last_row_id;
  const stmts = clean.map((l) => env.DB.prepare(
    "INSERT INTO upload_lines (upload_id, sku, description, quantity, unit, units_per_case, unit_cost_cents, ext_cents, product_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, l.sku, l.description, l.quantity, l.unit, l.units_per_case, l.unit_cost_cents, l.ext_cents, match(l.description)));
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  return json({ id, total_cents: total, lines: clean.length }, 201);
});
route("POST", "/api/upload-lines/:id", "admin", async ({ env, params, request }) => {
  const b = await readJson(request);
  await env.DB.prepare("UPDATE upload_lines SET product_id = ? WHERE id = ?").bind(b.product_id ? +b.product_id : null, +params.id).run();
  return json({ ok: true });
});
route("POST", "/api/uploads/:id/xero", "admin", async ({ env, params }) => {
  const upload = await env.DB.prepare("SELECT * FROM uploads WHERE id = ?").bind(+params.id).first();
  if (!upload) throw new HttpError(404, "Upload not found.");
  if (upload.xero_invoice_id) throw new HttpError(409, "This upload was already sent to Xero.");
  const lines = (await env.DB.prepare("SELECT * FROM upload_lines WHERE upload_id = ?").bind(upload.id).all()).results;
  const s = await getSettings(env.DB);
  const xc = xeroConfig(env);
  let invoiceId, status;
  if (!xc.configured || !(await loadTokens(env, "xero"))) {
    invoiceId = `EXAMPLE-BILL-${upload.id}`;
    status = "example_draft";
  } else {
    invoiceId = await pushBill(env, upload, lines, {
      contactName: s[`xero_contact_${upload.vendor}`] || VENDORS[upload.vendor].xeroContact,
      accountCode: s[`xero_account_${upload.vendor}`] || null
    });
    status = "draft_in_xero";
  }
  await env.DB.prepare("UPDATE uploads SET xero_status = ?, xero_invoice_id = ? WHERE id = ?").bind(status, invoiceId, upload.id).run();
  return json({ status, xero_invoice_id: invoiceId });
});

async function costChanges(env) {
  const s = await getSettings(env.DB);
  const pct = parseFloat(s.price_alert_pct || "5");
  const rows = (await env.DB.prepare(
    `SELECT u.vendor, u.invoice_date, u.is_example, l.sku, l.description, l.unit, l.unit_cost_cents
       FROM upload_lines l JOIN uploads u ON u.id = l.upload_id ORDER BY u.invoice_date DESC, u.id DESC`
  ).all()).results;
  const groups = new Map();
  for (const r of rows) {
    const key = `${r.vendor}|${r.sku || r.description.toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const out = [];
  for (const list of groups.values()) {
    const [latest, prev] = list;
    const change = prev && prev.unit_cost_cents ? ((latest.unit_cost_cents - prev.unit_cost_cents) / prev.unit_cost_cents) * 100 : null;
    out.push({
      vendor: latest.vendor, sku: latest.sku, description: latest.description, unit: latest.unit,
      latest_cents: latest.unit_cost_cents, latest_date: latest.invoice_date,
      prev_cents: prev ? prev.unit_cost_cents : null, change_pct: change === null ? null : Math.round(change * 10) / 10,
      alert: change !== null && Math.abs(change) >= pct, history: list.slice(0, 6).map((x) => x.unit_cost_cents).reverse(),
      is_example: !!latest.is_example
    });
  }
  out.sort((a, b) => (b.alert - a.alert) || Math.abs(b.change_pct || 0) - Math.abs(a.change_pct || 0));
  return { threshold_pct: pct, rows: out };
}
route("GET", "/api/costs", "admin", async ({ env }) => json(await costChanges(env)));

// Staff & schedules
route("GET", "/api/staff", "admin", async ({ env }) => {
  const team = (await env.DB.prepare(
    "SELECT tm.*, u.email AS login_email, u.disabled AS login_disabled FROM team_members tm LEFT JOIN users u ON u.square_team_member_id = tm.id ORDER BY tm.name"
  ).all()).results;
  const s = await getSettings(env.DB);
  return json({ team, last_sync: s.square_last_sync || null, square: squareConfig(env).mode });
});
route("GET", "/api/schedule", "admin", async ({ env, url }) => {
  const today = dateInTz(new Date(), tz(env));
  const week = mondayOf(url.searchParams.get("week") ? isoDate(url.searchParams.get("week"), "week") : today);
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const shifts = (await env.DB.prepare(
    "SELECT id, team_member_id, job_title, note, start_at, end_at, is_example, pending_square, edited_by_name, edited_at, square_result FROM shifts WHERE status != 'REMOVED' AND start_at >= ? AND start_at < ? ORDER BY start_at"
  ).bind(new Date(Date.parse(addDays(week, -1) + "T00:00:00Z")).toISOString(), new Date(Date.parse(addDays(week, 8) + "T00:00:00Z")).toISOString()).all()).results
    .map((s) => ({ ...s, date: dateInTz(new Date(s.start_at), tz(env)) }))
    .filter((s) => s.date >= days[0] && s.date <= days[6]);
  const team = (await env.DB.prepare("SELECT id, name, job_title, is_example FROM team_members WHERE status = 'ACTIVE' ORDER BY name").all()).results;
  return json({ week, days, today, team, shifts, pending_square: await listPendingSquare(env), timezone: tz(env) });
});

// Manager shift editing (admin only: employees get 403 from the route table)
route("POST", "/api/shifts", "admin", async ({ env, user, request }) => json(await addShift(env, user, await readJson(request)), 201));
route("PUT", "/api/shifts/:id", "admin", async ({ env, user, params, request }) => json(await editShift(env, user, params.id, await readJson(request))));
route("DELETE", "/api/shifts/:id", "admin", async ({ env, user, params }) => json(await removeShift(env, user, params.id)));
route("POST", "/api/shifts/:id/square-done", "admin", async ({ env, user, params }) => json(await markSquareDone(env, user, params.id)));
route("GET", "/api/shifts/:id/history", "admin", async ({ env, params }) => json({ history: await shiftHistory(env, params.id) }));

// Schedule requests (admin)
route("GET", "/api/requests", "admin", async ({ env, url }) => json({ requests: await listRequests(env, url.searchParams.get("status") || "pending"), pending: await pendingCount(env) }));
route("POST", "/api/requests/:id/decide", "admin", async ({ env, user, params, request }) => json(await decideRequest(env, user, +params.id, await readJson(request))));

// Staff groups, recipe books and approvals (src/recipes.js)
registerRecipeRoutes(route);
registerDeviceRoutes(route);
registerKitchenRoutes(route);
registerCookRecipeRoutes(route);
registerServerTicketRoutes(route);
registerDrinkRoutes(route);
registerPushRoutes(route);
registerPosRoutes(route);
registerManualRoutes(route);
registerStationRoutes(route);
// HR documents, e-signatures, the required-documents gate, clock-in alerts, pay portal link (src/hr-docs.js)
// --- events & tickets + party/karaoke rooms (merge: events branch) ---
registerEventRoutes(route);
registerRoomRoutes(route);
registerPreviewRoutes(route);
registerTvSwitcherRoutes(route); // TV content switcher + photo slideshow (src/tv-switcher.js)
registerTvMusicRoutes(route); // music catalog + per-TV soundtrack
registerTvSceneRoutes(route); // named TV scenes
registerTvFeedRoutes(route); // trivia TV ticker + Quickfire breaks (src/tv-feed.js)
registerTvTickerRoutes(route); // per-TV ticker switcher (src/tv-ticker-sources.js)
registerTriviaQuestionRoutes(route); // owner-only Trivia Questions review + host videos; /api/trivia/service/* uses a shared secret
registerGuestHubRoutes(route); // guest hub phase 1 (src/guest-hub.js)
registerCardNightRoutes(route); // owner/manager Card Night start page (public/card-night.html)
registerTriviaNightRoutes(route); // owner-only Trivia night schedule; /api/trivia/service/nights uses the same shared secret
registerCommunityEventRoutes(route); // owner/manager Community Events calendar (src/community-events.js)
registerCompetitionRoutes(route);
registerWeeklyDigestRoutes(route); // weekly digest preview + sender settings (src/weekly-digest.js)
registerAdvertiserRoutes(route); // local-business advertiser inquiries (src/advertisers.js)
registerWebsiteSignupRoutes(route); // website email signups (src/website-signups.js)
registerWebsiteCmsRoutes(route); // Website editor (src/website-cms.js)
registerAutomationRoutes(route); // Automations page + review queues (src/automations.js)
registerWatchVideoRoutes(route); // "Watch video" links for menu items and brewing steps (owner sets them)   // owner-only station previews (src/preview.js)
registerHrRoutes(route, { squareLive: async (env) => !!(await loadTokens(env, "square")) && squareConfig(env).configured });
registerSafetyRoutes(route);

// ---------------- fetch handler ----------------
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "cross-origin-resource-policy": "same-origin"
};

// Preview pages get the static pages' CSP from public/_headers (it allows the YouTube player and thumbnails for
// step and menu videos) plus the rest of the security headers. Camera stays off in a preview.
const PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://i.ytimg.com; media-src 'self' blob:; frame-src https://www.youtube-nocookie.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";
function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  out.headers.set("content-security-policy", PAGE_CSP);
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/manuals/")) {
      const m = await serveManual(request, env);
      const out = new Response(m.body, m);
      // A PDF must open in the browser's own viewer. The page CSP (object-src 'none') and X-Frame-Options: DENY make
      // Chrome refuse to show it and download the file instead, so a PDF gets the other security headers, no CSP,
      // and SAMEORIGIN framing.
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (k !== "content-security-policy") out.headers.set(k, v);
      out.headers.delete("content-security-policy");
      out.headers.set("x-frame-options", "SAMEORIGIN");
      if (out.status === 200) { out.headers.set("content-type", "application/pdf"); out.headers.set("content-disposition", out.headers.get("content-disposition") || "inline"); }
      return out;
    }
    if (TV_SWITCHER_RE.test(url.pathname)) return tvSwitcherPage(request, env); // owners and managers only: floor map with a dropdown over each TV
    if (MUSIC_PAGE_RE.test(url.pathname)) return musicPage(request, env);
    if (SCENES_PAGE_RE.test(url.pathname)) return scenesEditorPage(request, env);
    if (TV_VIEW_RE.test(url.pathname)) return tvViewPage(env); // the TVs themselves (/tv/1 ... /tv/6) and /tv/photos
    if (TV_SCREENS_RE.test(url.pathname)) return Response.redirect(new URL("/tv-switcher", request.url), 302); // old Live TV screens page; the switcher replaces it
    if (DIGEST_PAGE_RE.test(url.pathname)) return weeklyDigestPage(request, env); // owners and managers: weekly digest preview
    if (PREVIEW_PAGE_RE.test(url.pathname)) return withSecurityHeaders(await previewPage(request, env)); // owners only
    if (STATION_PAGE_RE.test(url.pathname)) return stationPage(request, env);   // Manager / Prep Station: only on its enrolled iPad
    if (url.pathname.startsWith("/media/")) {
      const res = await streamAssetFile(env, request, url.pathname);
      // ASSETS HEAD responses omit Content-Length; a 1-byte Range probe (already honored by streamAssetFile) gives the size.
      if (request.method === "HEAD" && !request.headers.get("range") && !res.headers.get("content-length")) {
        const probe = await streamAssetFile(env, new Request(request.url, { method: "HEAD", headers: { range: "bytes=0-0" } }), url.pathname);
        const total = (probe.headers.get("content-range") || "").split("/")[1];
        if (total && total !== "*") {
          const headers = new Headers(res.headers);
          headers.set("content-length", total);
          headers.set("accept-ranges", "bytes");
          return new Response(null, { status: 200, headers });
        }
      }
      return res;
    }
    if (url.pathname.startsWith("/videos/")) return streamAssetFile(env, request, url.pathname);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    let res;
    try {
      if (url.pathname !== "/api/square/webhook" && !url.pathname.startsWith("/api/trivia/service/") && url.pathname !== "/api/public/website/signup" && !url.pathname.startsWith("/api/public/automation/flags/")) checkOrigin(request); // website signups are forwarded by the gravcap-site worker (no browser Origin); trivia service routes carry a bearer secret; Square's webhook has no Origin and is HMAC-checked
      await previewGate(request, env, url); // owner station preview: owners only, and every write is refused (src/preview.js)
      const match = routes.find((r) => r.method === request.method && r.re.test(url.pathname));
      if (!match) throw new HttpError(404, "Not found.");
      const m = url.pathname.match(match.re);
      const params = Object.fromEntries(match.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      let user = await getSessionUser(env.DB, request);
      if (!user && match.role) {
        // An iPad signed in with a device login: it may reach only its own screen's routes (403 for everything else).
        const device = await getDevice(env.DB, request);
        if (device) user = deviceGate(device, request.method, url.pathname, match.role);
      }
      if (typeof match.role === "string" && match.role.startsWith("device:")) {
        requireRole(user, "any");
        if (!user.device && user.role !== "admin") throw new HttpError(403, "This screen is for the iPad logins and managers.");
      }
      if (match.role === "any") requireRole(user, "any");
      if (match.role === "admin") requireRole(user, "admin");
      // A dedicated Manager or Prep iPad never shows back-office data, even when someone also signed in to the back office
      // in that iPad's browser: with a station device cookie, only its own station routes (and sign-out) answer.
      if (user && match.role && !/^\/api\/(mstation|pstation|auth)\//.test(url.pathname) && parseCookies(request)[DEVICE_COOKIE]) {
        const device = await getDevice(env.DB, request);
        if (device && (device.kind === "manager" || device.kind === "prep")) throw new HttpError(403, "This iPad is a dedicated station. Use the back office on another device.", "station_only");
      }
      if (user?.needs_enroll && match.role && !url.pathname.startsWith("/api/auth/")) {
        throw new HttpError(403, "Set up two-step login first.");
      }
      // An employee with unsigned required documents can reach only the signing screens (managers are exempt).
      if (user && match.role) await enforceDocsGate(env.DB, user, url.pathname);
      res = await match.handler({ request, env, url, params, user });
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error("Unhandled error", e && e.stack ? e.stack : e);
      res = json({ error: status === 500 ? "Something went wrong. Try again." : e.message, ...(e && e.code ? { code: e.code } : {}) }, status);
    }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
    if (out.headers.get("x-gc-corp") === "cross-origin") { out.headers.set("cross-origin-resource-policy", "cross-origin"); out.headers.delete("x-gc-corp"); } // events branch: ticket-email QR pictures load in mail apps
    return out;
  },
  // Cron (every minute): fires drink check-ins that are due even when no iPad or phone is open.
  // Weekly crons (src/automations.js): Mondays 11:00 UTC competitor menus + local events, 14:00 UTC flag email.
  async scheduled(event, env, ctx) {
    if (event && event.cron && event.cron !== "* * * * *") {
      ctx.waitUntil(runScheduledAutomations(env, event.cron).then((r) => console.log("automations", event.cron, JSON.stringify(r).slice(0, 2000))).catch((e) => console.error("scheduled automations failed", e && e.message)));
      return;
    }
    ctx.waitUntil(sweepDueNudges(env).catch((e) => console.error("scheduled drink sweep failed", e && e.message)));
    ctx.waitUntil(sweepEventOrders(env).catch((e) => console.error("scheduled event ticket sweep failed", e && e.message))); // events branch
    ctx.waitUntil(import("./pos-pay.js").then((m) => m.sweepCheckouts(env)).catch((e) => console.error("scheduled terminal sweep failed", e && e.message)));
    ctx.waitUntil(sweepHub(env).catch((e) => console.error("scheduled guest hub sweep failed", e && e.message))); // unanswered table requests nudge managers
    ctx.waitUntil(maybeSendWeeklyDigest(env).catch((e) => console.error("scheduled weekly digest failed", e && e.message)));
  }
};
