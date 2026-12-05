// Guest hub, phase 1 (the customer app at /guest/). Guests sign in with their phone number (the account key), first name and a
// selfie; scanning a table's QR checks them in on that table's server screen (pos.html#tables) with their points and usual order.
// Points live here in D1 (not Square Loyalty): 1 point per $1 of the bill before tax and tip, posted when the bill closes, to the
// guest(s) the server marked as paying. Rewards come from an editable ladder; the guest shows a code and staff apply it.
// Table service (refill, call my server, ready for check) pops on the server screen with a timer and nudges managers when
// nobody answers. Angel Shot sends a priority manager alert (staff decide what to do; nothing ever calls 911 by itself).
//
// Phone numbers are NOT verified by text message: the app has no SMS provider. Until one is added, the server screen shows the
// guest's selfie next to every check-in and reward code, and flags a number that signed in on a new phone, so staff match the face.
import { HttpError, json, readJson, parseCookies } from "./lib/http.js";
import { randomToken, sha256 } from "./lib/crypto.js";
import { clientIp, assertNotLocked, recordFailure } from "./lib/ratelimit.js";
import { writeAudit } from "./lib/auth.js";
import { posAccess, posCall, getMenu, getSetting, putSetting, cleanText, routingContext, routeFor } from "./pos.js";
import { summarizeUsual } from "./pos-usual.js";
import { managerEligible } from "./stations/core.js";
import { pushToUsers, pushToGroup } from "./push.js";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { encode } from "uqr";
import { LOGO_PNG_B64 } from "./data/logo.js";

const COOKIE = "gc_guest";
const SESSION_DAYS = 365;
const REDEEM_MIN = 30;           // a reward code is good for 30 minutes
const CHECKIN_HOURS = 8;         // a check-in nobody closed drops off the server screen after 8 hours
const MAX_SELFIE = 250_000;
const STYLES = { neat: "Neat: walk them to their car", rocks: "On the rocks: get them a ride", lime: "With lime: police may be needed (staff decide)" };
const KINDS = { refill: "Refill", server: "Call my server", check: "Ready for check" };

const lc = (s) => String(s || "").trim().toLowerCase();
const asIso = (v) => (v ? (String(v).includes("T") ? String(v) : String(v).replace(" ", "T") + "Z") : null);
const phoneDigits = (s) => { let d = String(s || "").replace(/\D/g, ""); if (d.length === 11 && d[0] === "1") d = d.slice(1); return d; };
const sqlTime = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

// ---------------- guest sessions ----------------
function guestCookie(request, token, maxAge) {
  const secure = new URL(request.url).protocol === "https:" ? " Secure;" : "";
  return `${COOKIE}=${token}; Path=/api/guest; HttpOnly;${secure} SameSite=Lax; Max-Age=${maxAge}`;
}
async function startSession(env, request, guestId, newDevice) {
  const token = randomToken(32);
  await env.DB.prepare("INSERT INTO guest_sessions (token_hash, guest_id, new_device, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256(token), guestId, newDevice ? 1 : 0, new Date(Date.now() + SESSION_DAYS * 86400e3).toISOString()).run();
  return guestCookie(request, token, SESSION_DAYS * 86400);
}
async function sessionOf(env, request) {
  const token = parseCookies(request)[COOKIE];
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT g.*, s.new_device AS s_new_device, s.token_hash FROM guest_sessions s JOIN guest_accounts g ON g.id = s.guest_id WHERE s.token_hash = ? AND s.expires_at > ?`
  ).bind(await sha256(token), new Date().toISOString()).first();
  return row || null;
}
async function needGuest(env, request) {
  const g = await sessionOf(env, request);
  if (!g) throw new HttpError(401, "Sign in first.");
  return g;
}
function cleanSelfie(v) {
  if (v == null || v === "") return null;
  const s = String(v);
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s)) throw new HttpError(400, "That picture didn't come through. Take the selfie again.");
  if (s.length > MAX_SELFIE) throw new HttpError(413, "That picture is too big. Take the selfie again.");
  return s;
}

// ---------------- reward ladder + balances ----------------
export async function ladder(db) {
  return (await db.prepare("SELECT id, points, name, how, redeemable, note FROM reward_ladder ORDER BY points, position, id").all()).results;
}
/** Table check-in (and therefore points on a bill) stays off until Square is live. Default is off when the setting is missing. */
export async function checkinEnabled(db) { return (await getSetting(db, "hub_checkin")) === "1"; }

async function heldPoints(db, guestId) {
  await db.prepare("UPDATE reward_redemptions SET status = 'expired' WHERE status = 'pending' AND expires_at < ?").bind(new Date().toISOString()).run();
  const r = await db.prepare("SELECT COALESCE(SUM(points), 0) AS n FROM reward_redemptions WHERE guest_id = ? AND status = 'pending'").bind(guestId).first();
  return r.n || 0;
}
async function currentCheckin(db, guestId) {
  return db.prepare(`SELECT * FROM guest_checkins WHERE guest_id = ? AND status = 'here' AND checked_in_at > ? ORDER BY id DESC LIMIT 1`)
    .bind(guestId, sqlTime(Date.now() - CHECKIN_HOURS * 3600e3)).first();
}

async function meView(env, g) {
  const db = env.DB;
  const held = await heldPoints(db, g.id);
  const ci = await currentCheckin(db, g.id);
  const pending = (await db.prepare("SELECT id, reward_name, points, code, how, expires_at FROM reward_redemptions WHERE guest_id = ? AND status = 'pending' ORDER BY id DESC").bind(g.id).all()).results;
  const history = (await db.prepare("SELECT delta, reason, note, created_at FROM guest_points_ledger WHERE guest_id = ? ORDER BY id DESC LIMIT 20").bind(g.id).all()).results;
  return {
    guest: { id: g.id, first_name: g.first_name, phone_last4: g.phone_digits.slice(-4), selfie: g.selfie, points: g.points, available: Math.max(0, g.points - held), phone_verified: !!g.phone_verified_at },
    checkin: ci ? { id: ci.id, table: ci.table_label, since: asIso(ci.checked_in_at) } : null,
    ladder: await ladder(db), pending, history: history.map((h) => ({ ...h, created_at: asIso(h.created_at) })), sms_verification: false, checkin_enabled: await checkinEnabled(db)
  };
}

// ---------------- guest routes ----------------
async function guestMe(env, request) {
  const g = await sessionOf(env, request);
  if (!g) return { guest: null, ladder: await ladder(env.DB), sms_verification: false, checkin_enabled: await checkinEnabled(env.DB) };
  return meView(env, g);
}

async function guestSignup(env, request, body) {
  const db = env.DB, ip = clientIp(request);
  await assertNotLocked(db, { ip, kind: "guest_signup" });
  if (String(body.website || "")) throw new HttpError(400, "Something went wrong. Try again.");
  const digits = phoneDigits(body.phone);
  if (digits.length !== 10 || /^[01]/.test(digits)) { await recordFailure(db, { ip, kind: "guest_signup" }); throw new HttpError(400, "Enter a 10-digit mobile number."); }
  if (!body.age_ok) throw new HttpError(400, "GravCap's app is for guests 21 and over.");
  const first = cleanText(body.first_name, 30);
  const existing = await db.prepare("SELECT * FROM guest_accounts WHERE phone_digits = ?").bind(digits).first();
  let id, newDevice = false;
  if (existing) {
    // Same number on another phone: sign in, but keep the name and selfie already on file (staff see "new phone" and check the face).
    id = existing.id; newDevice = true;
    await recordFailure(db, { ip, kind: "guest_signup" }); // counts toward the per-phone-guess limit
  } else {
    if (!first) throw new HttpError(400, "Enter your first name.");
    const selfie = cleanSelfie(body.selfie);
    if (!selfie) throw new HttpError(400, "Take a selfie so your server knows who you are.");
    const r = await db.prepare("INSERT INTO guest_accounts (phone_digits, first_name, selfie, age_confirmed_at) VALUES (?, ?, ?, datetime('now'))").bind(digits, first, selfie).run();
    id = r.meta.last_row_id;
  }
  const cookie = await startSession(env, request, id, newDevice);
  const g = await db.prepare("SELECT * FROM guest_accounts WHERE id = ?").bind(id).first();
  return json({ ...(await meView(env, g)), returning: !!existing }, 200, { "set-cookie": cookie });
}

async function guestProfile(env, request, body) {
  const g = await needGuest(env, request);
  if (g.s_new_device) throw new HttpError(403, "Your name and selfie can be changed from the phone you signed up on, or ask a manager.");
  const first = cleanText(body.first_name, 30) || g.first_name;
  const selfie = body.selfie !== undefined ? cleanSelfie(body.selfie) || g.selfie : g.selfie;
  await env.DB.prepare("UPDATE guest_accounts SET first_name = ?, selfie = ?, updated_at = datetime('now') WHERE id = ?").bind(first, selfie, g.id).run();
  return meView(env, { ...g, first_name: first, selfie });
}

async function guestSignout(env, request) {
  const g = await sessionOf(env, request);
  if (g) await env.DB.prepare("DELETE FROM guest_sessions WHERE token_hash = ?").bind(g.token_hash).run();
  return json({ ok: true }, 200, { "set-cookie": guestCookie(request, "", 0) });
}

async function openTabsAt(db, label) {
  const since = sqlTime(Date.now() - 14 * 3600e3);
  return (await db.prepare("SELECT id, ticket_name, total_cents, user_id, user_name, is_example FROM pos_tabs WHERE state = 'open' AND paid_at IS NULL AND created_at >= ? AND lower(trim(table_label)) = ? ORDER BY id")
    .bind(since, lc(label)).all()).results;
}

async function guestCheckin(env, request, body) {
  const db = env.DB;
  const g = await needGuest(env, request);
  if (!(await checkinEnabled(db))) throw new HttpError(409, "Table check-in isn't on yet. You can still join rewards and use Angel Shot.");
  const table = await db.prepare("SELECT * FROM dining_tables WHERE qr_token = ? AND active = 1").bind(String(body.t || "")).first();
  if (!table) throw new HttpError(404, "That table code isn't active. Ask your server.");
  const cur = await currentCheckin(db, g.id);
  if (cur && lc(cur.table_label) === lc(table.label)) return meView(env, g);
  if (cur) await db.prepare("UPDATE guest_checkins SET status = 'left', closed_at = datetime('now') WHERE id = ? AND tab_id IS NULL").bind(cur.id).run();
  const tabs = await openTabsAt(db, table.label);
  await db.prepare("INSERT INTO guest_checkins (guest_id, table_label, tab_id, new_device) VALUES (?, ?, ?, ?)").bind(g.id, table.label, tabs.length === 1 ? tabs[0].id : null, g.s_new_device ? 1 : 0).run();
  return meView(env, g);
}

async function guestLeave(env, request) {
  const g = await needGuest(env, request);
  const cur = await currentCheckin(env.DB, g.id);
  if (cur && !cur.tab_id) await env.DB.prepare("UPDATE guest_checkins SET status = 'left', closed_at = datetime('now') WHERE id = ?").bind(cur.id).run();
  return meView(env, g);
}

/** The last drink on the guest's tab (for a one-tap refill), or null. */
async function lastDrink(env, tabId) {
  if (!tabId) return null;
  const tab = await env.DB.prepare("SELECT order_json FROM pos_tabs WHERE id = ?").bind(tabId).first();
  if (!tab?.order_json) return null;
  let order; try { order = JSON.parse(tab.order_json); } catch { return null; }
  const menu = await env.DB.prepare("SELECT json FROM pos_menu WHERE id = 1").first();
  const catalog = new Map(menu ? JSON.parse(menu.json).index : []);
  const ctx = await routingContext(env.DB);
  const lines = (order.line_items || []).filter((li) => li?.name);
  for (let i = lines.length - 1; i >= 0; i--) {
    const cat = catalog.get(lines[i].catalog_object_id)?.category;
    if (cat && routeFor(cat, ctx) === "drink") return [lines[i].name, lines[i].variation_name && lc(lines[i].variation_name) !== "regular" ? lines[i].variation_name : ""].filter(Boolean).join(" · ");
  }
  return null;
}

async function guestService(env, request, body) {
  const db = env.DB;
  const g = await needGuest(env, request);
  const kind = String(body.kind || "");
  if (!KINDS[kind]) throw new HttpError(400, "Pick Refill, Call my server or Ready for check.");
  const ci = await currentCheckin(db, g.id);
  if (!(await checkinEnabled(db))) throw new HttpError(409, "Table service isn't on yet. You can still use Angel Shot.");
  if (!ci) throw new HttpError(409, "Scan the QR code on your table first.");
  if (!ci.tab_id) { const tabs = await openTabsAt(db, ci.table_label); if (tabs.length === 1) { ci.tab_id = tabs[0].id; await db.prepare("UPDATE guest_checkins SET tab_id = ? WHERE id = ? AND tab_id IS NULL").bind(ci.tab_id, ci.id).run(); } }
  const open = await db.prepare("SELECT id FROM service_requests WHERE guest_id = ? AND kind = ? AND status = 'open'").bind(g.id, kind).first();
  if (open) return { ok: true, already: true, id: open.id };
  const detail = kind === "refill" ? await lastDrink(env, ci.tab_id) : null;
  if (kind === "refill" && !detail) throw new HttpError(409, "We don't see a drink on your tab yet. Tap Call my server instead.");
  const r = await db.prepare("INSERT INTO service_requests (guest_id, guest_name, table_label, kind, detail) VALUES (?, ?, ?, ?, ?)").bind(g.id, g.first_name, ci.table_label, kind, detail).run();
  const tab = ci.tab_id ? await db.prepare("SELECT user_id FROM pos_tabs WHERE id = ?").bind(ci.tab_id).first() : null;
  const msg = { title: `Table ${ci.table_label}: ${KINDS[kind]}`, body: `${g.first_name}${detail ? ` · ${detail}` : ""}`, url: "/pos.html#tables", tag: `svc-${r.meta.last_row_id}` };
  const send = tab ? pushToUsers(env, [tab.user_id], msg, { kind: "table_service", ttl: 600, urgency: "high" }) : pushToGroup(env, "server", msg, { kind: "table_service", ttl: 600, urgency: "high" });
  await send.catch((e) => console.error("service push failed", e && e.message));
  return { ok: true, id: r.meta.last_row_id, detail };
}

function newCode() {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const b = crypto.getRandomValues(new Uint8Array(6));
  return [...b].map((x) => A[x % A.length]).join("");
}

async function guestRedeem(env, request, body) {
  const db = env.DB;
  const g = await needGuest(env, request);
  const rung = await db.prepare("SELECT * FROM reward_ladder WHERE id = ?").bind(Number(body.reward_id) || 0).first();
  if (!rung) throw new HttpError(404, "That reward isn't on the list anymore.");
  if (!rung.redeemable) throw new HttpError(409, rung.note || "That reward isn't available yet.");
  const avail = g.points - (await heldPoints(db, g.id));
  if (avail < rung.points) throw new HttpError(409, `You need ${rung.points - avail} more points for that one.`);
  let code;
  for (let i = 0; i < 5; i++) { code = newCode(); if (!(await db.prepare("SELECT 1 x FROM reward_redemptions WHERE code = ?").bind(code).first())) break; }
  await db.prepare("INSERT INTO reward_redemptions (guest_id, reward_id, reward_name, points, how, code, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(g.id, rung.id, rung.name, rung.points, rung.how, code, new Date(Date.now() + REDEEM_MIN * 60000).toISOString()).run();
  return meView(env, g);
}
async function guestRedeemCancel(env, request, id) {
  const g = await needGuest(env, request);
  await env.DB.prepare("UPDATE reward_redemptions SET status = 'canceled' WHERE id = ? AND guest_id = ? AND status = 'pending'").bind(Number(id), g.id).run();
  return meView(env, g);
}

async function managerIds(db) {
  return (await db.prepare("SELECT u.id FROM users u WHERE u.disabled = 0 AND (u.role = 'admin' OR EXISTS (SELECT 1 FROM station_access a WHERE a.user_id = u.id AND a.station = 'manager'))").all()).results.map((r) => r.id);
}

async function angelToken(db) {
  let t = await getSetting(db, "angel_poster_token");
  if (!t) { t = randomToken(12); await putSetting(db, "angel_poster_token", t); }
  return t;
}

async function guestAngel(env, request, body) {
  const db = env.DB, ip = clientIp(request);
  const style = String(body.style || "");
  if (!STYLES[style]) throw new HttpError(400, "Pick one.");
  const g = await sessionOf(env, request);
  let spot = null;
  if (g) { const ci = await currentCheckin(db, g.id); spot = ci ? `Table ${ci.table_label}` : null; }
  if (!g && String(body.token || "") !== (await angelToken(db))) throw new HttpError(403, "Order this at the bar.");
  await assertNotLocked(db, { ip, kind: "guest_angel" });
  await recordFailure(db, { ip, kind: "guest_angel" }); // more than 8 in 15 minutes from one phone pauses it (abuse guard)
  const typed = cleanText(body.spot, 40);
  const where = [spot, typed && typed !== spot ? typed : null].filter(Boolean).join(" · ") || "Spot not given";
  const r = await db.prepare("INSERT INTO angel_alerts (guest_id, guest_name, table_label, style) VALUES (?, ?, ?, ?)").bind(g?.id ?? null, g?.first_name ?? null, where, style).run();
  await pushToUsers(env, await managerIds(db), { title: `PRIORITY: Angel Shot · ${where}`, body: STYLES[style], url: "/pos.html#tables", tag: `angel-${r.meta.last_row_id}` }, { kind: "angel_shot", ttl: 900, urgency: "high" })
    .catch((e) => console.error("angel push failed", e && e.message));
  return { ok: true, message: "Order sent" };
}

// ---------------- staff: server screen ----------------
async function staffAccess(env, user) {
  const a = await posAccess(env, user);
  const manager = await managerEligible(env.DB, user);
  if (!a.server && !a.can_bar && !manager) throw new HttpError(403, "Tables are for servers, bartenders and managers.");
  return { ...a, manager };
}
async function requireManager(env, user) {
  if (!(await managerEligible(env.DB, user))) throw new HttpError(403, "Managers only.");
}

async function usualFor(env, guestId, cache) {
  if (cache.has(guestId)) return cache.get(guestId);
  const rows = (await env.DB.prepare(
    `SELECT t.created_at, t.order_json FROM pos_tabs t WHERE t.state != 'canceled' AND t.paid_at IS NOT NULL AND t.order_json IS NOT NULL AND t.id IN (SELECT tab_id FROM guest_checkins WHERE guest_id = ? AND tab_id IS NOT NULL) ORDER BY t.id DESC LIMIT 30`
  ).bind(guestId).all()).results;
  const u = summarizeUsual(rows, { ctx: cache.ctx, catalog: cache.catalog });
  const out = { visits: u.visits, top: u.top.map((i) => ({ name: i.name, variation: i.variation, count: i.count })) };
  cache.set(guestId, out);
  return out;
}

async function tablesView(env, user) {
  const db = env.DB;
  const a = await staffAccess(env, user);
  await sweepHub(env).catch((e) => console.error("hub sweep failed", e && e.message));
  const since = sqlTime(Date.now() - CHECKIN_HOURS * 3600e3);
  const cis = (await db.prepare(
    `SELECT c.*, g.first_name, g.points, g.phone_verified_at, g.phone_digits, g.updated_at AS g_updated FROM guest_checkins c JOIN guest_accounts g ON g.id = c.guest_id
      WHERE c.status = 'here' AND c.checked_in_at > ? ORDER BY c.table_label, c.id`
  ).bind(since).all()).results;
  const menu = await db.prepare("SELECT json FROM pos_menu WHERE id = 1").first();
  const cache = new Map(); cache.ctx = await routingContext(db); cache.catalog = new Map(menu ? JSON.parse(menu.json).index : []);
  const byTable = new Map();
  const tabsAt = new Map();
  const table = (label) => { const k = lc(label); if (!byTable.has(k)) byTable.set(k, { label, guests: [], requests: [], tabs: [], paid_waiting: [] }); return byTable.get(k); };
  for (const c of cis) {
    const t = table(c.table_label);
    if (!tabsAt.has(lc(c.table_label))) tabsAt.set(lc(c.table_label), await openTabsAt(db, c.table_label));
    const open = tabsAt.get(lc(c.table_label));
    let tabId = c.tab_id;
    if (!tabId && open.length === 1) { tabId = open[0].id; await db.prepare("UPDATE guest_checkins SET tab_id = ? WHERE id = ? AND tab_id IS NULL").bind(tabId, c.id).run(); }
    const tab = tabId ? await db.prepare("SELECT id, ticket_name, total_cents, paid_at, state, is_example FROM pos_tabs WHERE id = ?").bind(tabId).first() : null;
    const held = await heldPoints(db, c.guest_id);
    t.guests.push({
      checkin_id: c.id, guest_id: c.guest_id, first_name: c.first_name, points: c.points, available: c.points - held, payer: !!c.payer,
      new_device: !!c.new_device, phone_verified: !!c.phone_verified_at, phone_last4: c.phone_digits.slice(-4), since: asIso(c.checked_in_at),
      selfie_url: `/api/hub/selfie/${c.guest_id}?v=${encodeURIComponent(c.g_updated || "")}`,
      tab: tab ? { id: tab.id, name: tab.ticket_name, total_cents: tab.total_cents, paid: !!tab.paid_at, example: !!tab.is_example } : null,
      usual: await usualFor(env, c.guest_id, cache)
    });
  }
  for (const [k, open] of tabsAt) byTable.get(k).tabs = open.map((t) => ({ id: t.id, name: t.ticket_name, total_cents: t.total_cents, server: t.user_name, example: !!t.is_example }));
  for (const t of byTable.values()) {
    const paidIds = [...new Set(t.guests.filter((g) => g.tab?.paid).map((g) => g.tab.id))];
    t.paid_waiting = paidIds.map((id) => { const gs = t.guests.filter((g) => g.tab?.id === id); return { tab_id: id, name: gs[0].tab.name, guests: gs.map((g) => g.first_name), points: null }; });
  }
  const reqs = (await db.prepare("SELECT * FROM service_requests WHERE status = 'open' ORDER BY created_at").all()).results;
  for (const r of reqs) table(r.table_label).requests.push({ id: r.id, kind: r.kind, label: KINDS[r.kind], detail: r.detail, guest: r.guest_name, since: asIso(r.created_at), nudged: !!r.manager_nudged_at });
  const angel = a.manager ? (await db.prepare("SELECT * FROM angel_alerts WHERE resolved_at IS NULL ORDER BY id DESC").all()).results.map((x) => ({ id: x.id, where: x.table_label, guest: x.guest_name, style: x.style, style_label: STYLES[x.style], since: asIso(x.created_at), ack_by: x.ack_by, ack_at: asIso(x.ack_at) })) : [];
  const tables = [...byTable.values()].sort((x, y) => String(x.label).localeCompare(String(y.label), "en", { numeric: true }));
  return { tables, angel, manager: a.manager, nudge_min: await nudgeMinutes(db), checkin_enabled: await checkinEnabled(db), now: new Date().toISOString() };
}

async function checkinFor(env, user, id) {
  await staffAccess(env, user);
  const c = await env.DB.prepare("SELECT * FROM guest_checkins WHERE id = ?").bind(Number(id)).first();
  if (!c) throw new HttpError(404, "That guest has left the table.");
  return c;
}
async function setPayer(env, user, id, body) {
  const c = await checkinFor(env, user, id);
  await env.DB.prepare("UPDATE guest_checkins SET payer = ? WHERE id = ?").bind(body.payer ? 1 : 0, c.id).run();
  return { ok: true };
}
async function setCheckinTab(env, user, id, body) {
  const c = await checkinFor(env, user, id);
  const tabId = Number(body.tab_id) || null;
  if (tabId && !(await env.DB.prepare("SELECT 1 x FROM pos_tabs WHERE id = ? AND state = 'open'").bind(tabId).first())) throw new HttpError(404, "That tab is closed.");
  await env.DB.prepare("UPDATE guest_checkins SET tab_id = ? WHERE id = ?").bind(tabId, c.id).run();
  return { ok: true };
}
async function staffLeave(env, user, id) {
  const c = await checkinFor(env, user, id);
  await env.DB.prepare("UPDATE guest_checkins SET status = 'left', closed_at = datetime('now') WHERE id = ?").bind(c.id).run();
  return { ok: true };
}
async function requestDone(env, user, id) {
  await staffAccess(env, user);
  await env.DB.prepare("UPDATE service_requests SET status = 'done', done_by = ?, done_at = datetime('now') WHERE id = ? AND status = 'open'").bind(user.name, Number(id)).run();
  return { ok: true };
}

async function selfie(env, user, guestId) {
  await staffAccess(env, user);
  const g = await env.DB.prepare("SELECT selfie FROM guest_accounts WHERE id = ?").bind(Number(guestId)).first();
  const m = g?.selfie && /^data:(image\/[a-z]+);base64,(.+)$/.exec(g.selfie);
  if (!m) return new Response(null, { status: 404 });
  const bytes = Uint8Array.from(atob(m[2]), (ch) => ch.charCodeAt(0));
  return new Response(bytes, { headers: { "content-type": m[1], "cache-control": "private, max-age=86400" } });
}

// ---------------- points on bill close ----------------
/** Bill subtotal in cents: the order total minus tax and tip (discounts already taken off). */
export function billSubtotal(order, tab = {}) {
  const total = order?.total_money?.amount ?? tab.total_cents ?? 0;
  const tax = order?.total_tax_money?.amount || 0;
  const tip = order?.total_tip_money?.amount || 0;
  return Math.max(0, total - tax - tip);
}
/** Pure: split points between payers (equal shares; the leftover point goes to the first payer). */
export function splitPoints(points, payerIds) {
  if (!payerIds.length) return [];
  const each = Math.floor(points / payerIds.length);
  return payerIds.map((id, i) => ({ id, points: each + (i === 0 ? points - each * payerIds.length : 0) }));
}

/** Called when a tab is paid (Terminal or register). Posts points to the guest(s) on that tab; with several guests and no payer marked it waits for the server. */
export async function postGuestPoints(env, tabId, { byName = null } = {}) {
  const db = env.DB;
  if (!(await checkinEnabled(db))) return { posted: false, reason: "checkin_off" };
  const tab = await db.prepare("SELECT * FROM pos_tabs WHERE id = ?").bind(Number(tabId)).first();
  if (!tab || !tab.paid_at) return { posted: false, reason: "not_paid" };
  const cis = (await db.prepare("SELECT * FROM guest_checkins WHERE tab_id = ? AND status = 'here' ORDER BY id").bind(tab.id).all()).results;
  if (!cis.length) return { posted: false, reason: "no_guests" };
  let payers = cis.filter((c) => c.payer);
  if (!payers.length && cis.length === 1) payers = cis;
  if (!payers.length) return { posted: false, reason: "needs_payer" };
  let order = {}; try { order = JSON.parse(tab.order_json || "{}"); } catch { /* use the tab total */ }
  const points = Math.floor(billSubtotal(order, tab) / 100);
  const shares = splitPoints(points, payers.map((c) => c.id));
  const note = `${tab.ticket_name || "Bill"}${payers.length > 1 ? ` (split ${payers.length} ways)` : ""}${tab.is_example ? " · sample bill (Square not connected)" : ""}`;
  for (const s of shares) {
    const c = cis.find((x) => x.id === s.id);
    const ins = await db.prepare("INSERT OR IGNORE INTO guest_points_ledger (guest_id, delta, reason, tab_id, checkin_id, note, by_name) VALUES (?, ?, 'bill', ?, ?, ?, ?)").bind(c.guest_id, s.points, tab.id, c.id, note, byName).run();
    if (ins.meta.changes) await db.prepare("UPDATE guest_accounts SET points = points + ?, updated_at = updated_at WHERE id = ?").bind(s.points, c.guest_id).run();
    await db.prepare("UPDATE guest_checkins SET status = 'closed', points_posted = ?, closed_at = datetime('now') WHERE id = ?").bind(s.points, c.id).run();
  }
  const others = cis.filter((c) => !shares.some((s) => s.id === c.id)).map((c) => c.id);
  for (const id of others) await db.prepare("UPDATE guest_checkins SET status = 'closed', points_posted = 0, closed_at = datetime('now') WHERE id = ?").bind(id).run();
  return { posted: true, points, shares };
}
async function staffPostPoints(env, user, tabId) {
  await staffAccess(env, user);
  const r = await postGuestPoints(env, tabId, { byName: user.name });
  if (!r.posted && r.reason === "needs_payer") throw new HttpError(409, "Tap Paying on the guest(s) who paid first.");
  if (!r.posted && r.reason === "not_paid") throw new HttpError(409, "That bill isn't paid yet.");
  return r;
}

// ---------------- redemption (staff) ----------------
async function lookupCode(env, user, code) {
  await staffAccess(env, user);
  const db = env.DB;
  const r = await db.prepare(
    `SELECT r.*, g.first_name, g.points AS g_points, g.phone_verified_at, g.updated_at AS g_updated FROM reward_redemptions r JOIN guest_accounts g ON g.id = r.guest_id WHERE r.code = ?`
  ).bind(String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "")).first();
  if (!r) throw new HttpError(404, "No reward with that code. Check the letters with the guest.");
  if (r.status === "pending" && new Date(r.expires_at) < new Date()) { await db.prepare("UPDATE reward_redemptions SET status = 'expired' WHERE id = ?").bind(r.id).run(); r.status = "expired"; }
  const ci = await currentCheckin(db, r.guest_id);
  const tabs = ci ? await openTabsAt(db, ci.table_label) : [];
  return {
    redemption: { id: r.id, code: r.code, reward: r.reward_name, points: r.points, how: r.how, status: r.status, applied_by: r.applied_by, applied_at: asIso(r.applied_at), discount_cents: r.discount_cents },
    guest: { id: r.guest_id, first_name: r.first_name, points: r.g_points, phone_verified: !!r.phone_verified_at, selfie_url: `/api/hub/selfie/${r.guest_id}?v=${encodeURIComponent(r.g_updated || "")}`, table: ci?.table_label || null },
    tabs: tabs.map((t) => ({ id: t.id, name: t.ticket_name, total_cents: t.total_cents, linked: ci?.tab_id === t.id }))
  };
}

async function applyCode(env, user, code, body) {
  const db = env.DB;
  const info = await lookupCode(env, user, code);
  const r = info.redemption;
  if (r.status !== "pending") throw new HttpError(409, r.status === "applied" ? `Already used (${r.applied_by}).` : r.status === "expired" ? "That code expired. The guest can make a new one in the app." : "The guest canceled that code.");
  const g = await db.prepare("SELECT points FROM guest_accounts WHERE id = ?").bind(info.guest.id).first();
  if (g.points < r.points) throw new HttpError(409, "The guest doesn't have enough points anymore.");
  let tabId = null, discount = null, squareNote = null;
  if (r.how === "square") {
    tabId = Number(body.tab_id) || null;
    discount = Math.round(Number(body.discount_cents));
    if (!tabId) throw new HttpError(400, "Pick the guest's tab.");
    if (!(discount > 0) || discount > 20000) throw new HttpError(400, "Enter the item's price on the check (the discount amount).");
    const tab = await db.prepare("SELECT * FROM pos_tabs WHERE id = ? AND state = 'open' AND paid_at IS NULL").bind(tabId).first();
    if (!tab) throw new HttpError(409, "That tab is closed. Pick an open tab.");
    if (discount > tab.total_cents) throw new HttpError(400, "The discount is more than the tab.");
    const { call } = await posCall(env);
    const menu = await getMenu(env);
    const body2 = (version) => ({ idempotency_key: `reward-${r.id}-${version}`, order: { location_id: menu.location_id, version, discounts: [{ uid: `reward-${r.id}`, name: `GravCap reward: ${r.reward}`.slice(0, 255), type: "FIXED_AMOUNT", amount_money: { amount: discount, currency: "USD" }, scope: "ORDER" }] } });
    let order;
    try {
      try { order = (await call("PUT", `/v2/orders/${encodeURIComponent(tab.order_id)}`, body2(tab.square_version))).order; }
      catch (e) {
        if (!/version|conflict/i.test(String(e && (e.message || e.code)))) throw e;
        const cur = (await call("GET", `/v2/orders/${encodeURIComponent(tab.order_id)}`)).order;
        order = (await call("PUT", `/v2/orders/${encodeURIComponent(tab.order_id)}`, body2(cur.version))).order;
      }
    } catch (e) {
      console.error("reward discount failed", e && e.message);
      throw new HttpError(502, "Square didn't take the discount, so the points were NOT used. Try again in a moment.");
    }
    await db.prepare("UPDATE pos_tabs SET square_version = ?, order_json = ?, total_cents = ?, updated_at = datetime('now') WHERE id = ?").bind(order.version ?? null, JSON.stringify(order), order.total_money?.amount ?? tab.total_cents, tab.id).run();
    squareNote = `Discount of $${(discount / 100).toFixed(2)} added to “${tab.ticket_name}” in Square.`;
  }
  const upd = await db.prepare("UPDATE reward_redemptions SET status = 'applied', applied_by = ?, applied_at = datetime('now'), tab_id = ?, discount_cents = ? WHERE id = ? AND status = 'pending'").bind(user.name, tabId, discount, r.id).run();
  if (!upd.meta.changes) throw new HttpError(409, "Someone already used that code.");
  await db.prepare("UPDATE guest_accounts SET points = points - ? WHERE id = ?").bind(r.points, info.guest.id).run();
  await db.prepare("INSERT INTO guest_points_ledger (guest_id, delta, reason, tab_id, redemption_id, note, by_name) VALUES (?, ?, 'redeem', ?, ?, ?, ?)").bind(info.guest.id, -r.points, tabId, r.id, r.reward, user.name).run();
  await writeAudit(db, { actor: user, action: "guest_reward_applied", detail: `${info.guest.first_name}: ${r.reward} (${r.points} pts)${squareNote ? ` · ${squareNote}` : " · handed over"}`, ip: null }).catch(() => {});
  return { ok: true, square_note: squareNote };
}

// ---------------- Angel Shot (managers) ----------------
async function angelAck(env, user, id) {
  await requireManager(env, user);
  await env.DB.prepare("UPDATE angel_alerts SET ack_by = ?, ack_at = datetime('now') WHERE id = ? AND ack_at IS NULL").bind(user.name, Number(id)).run();
  return { ok: true };
}
async function angelResolve(env, user, id, body) {
  await requireManager(env, user);
  const outcome = cleanText(body.outcome, 300);
  if (!outcome) throw new HttpError(400, "Write what staff did (for the incident log).");
  await env.DB.prepare("UPDATE angel_alerts SET resolved_by = ?, resolved_at = datetime('now'), outcome = ?, ack_by = COALESCE(ack_by, ?), ack_at = COALESCE(ack_at, datetime('now')) WHERE id = ?").bind(user.name, outcome, user.name, Number(id)).run();
  return { ok: true };
}

// ---------------- sweep: manager nudges, expired codes ----------------
async function nudgeMinutes(db) { const v = Number(await getSetting(db, "hub_nudge_min")); return v >= 1 && v <= 30 ? v : 3; }
export async function sweepHub(env) {
  const db = env.DB;
  const mins = await nudgeMinutes(db);
  const due = (await db.prepare("SELECT * FROM service_requests WHERE status = 'open' AND manager_nudged_at IS NULL AND created_at < ?").bind(sqlTime(Date.now() - mins * 60000)).all()).results;
  if (!due.length) return 0;
  const ids = await managerIds(db);
  for (const r of due) {
    const upd = await db.prepare("UPDATE service_requests SET manager_nudged_at = datetime('now') WHERE id = ? AND manager_nudged_at IS NULL").bind(r.id).run();
    if (!upd.meta.changes) continue;
    await pushToUsers(env, ids, { title: `No answer: Table ${r.table_label}`, body: `${KINDS[r.kind]} waiting over ${mins} min${r.guest_name ? ` (${r.guest_name})` : ""}`, url: "/pos.html#tables", tag: `svcn-${r.id}` }, { kind: "table_service_nudge", ttl: 600, urgency: "high" }).catch(() => {});
  }
  return due.length;
}

// ---------------- Guest hub admin (owners + managers) ----------------
async function adminView(env, user, request) {
  await requireManager(env, user);
  const db = env.DB;
  const base = new URL(request.url).origin;
  const tables = (await db.prepare("SELECT id, label, qr_token, active FROM dining_tables WHERE active = 1").all()).results
    .sort((a, b) => a.label.localeCompare(b.label, "en", { numeric: true })).map((t) => ({ id: t.id, label: t.label, url: `${base}/guest/?t=${t.qr_token}` }));
  const log = (await db.prepare("SELECT * FROM angel_alerts ORDER BY id DESC LIMIT 100").all()).results.map((x) => ({ ...x, style_label: STYLES[x.style], created_at: asIso(x.created_at), ack_at: asIso(x.ack_at), resolved_at: asIso(x.resolved_at) }));
  const stats = await db.prepare("SELECT COUNT(*) AS guests, COALESCE(SUM(points), 0) AS points FROM guest_accounts").first();
  return { ladder: await ladder(db), tables, angel_log: log, nudge_min: await nudgeMinutes(db), checkin_enabled: await checkinEnabled(db), angel_url: `${base}/guest/?angel=${await angelToken(db)}`, stats, sms_verification: false };
}
async function saveLadder(env, user, body) {
  await requireManager(env, user);
  const rungs = Array.isArray(body.rungs) ? body.rungs : [];
  if (!rungs.length || rungs.length > 20) throw new HttpError(400, "Keep between 1 and 20 rewards.");
  const clean = rungs.map((r, i) => {
    const points = Math.round(Number(r.points)), name = cleanText(r.name, 60);
    if (!(points >= 1 && points <= 100000) || !name) throw new HttpError(400, "Every reward needs points and a name.");
    if (/\b(beer|pint|shot|cocktail|wine|ale|ipa|lager|stout|liquor|alcohol|whiskey|vodka|flight|pitcher|growler)\b/i.test(name)) throw new HttpError(400, `“${name}” looks like an alcohol reward. Alcohol can't be a reward.`);
    return { id: Number(r.id) || null, points, name, how: r.how === "hand" ? "hand" : "square", redeemable: r.redeemable === false || r.redeemable === 0 ? 0 : 1, note: cleanText(r.note, 120) || null, position: i };
  });
  const db = env.DB;
  const keep = clean.filter((r) => r.id).map((r) => r.id);
  await db.prepare(`DELETE FROM reward_ladder ${keep.length ? `WHERE id NOT IN (${keep.map(() => "?").join(",")})` : ""}`).bind(...keep).run();
  for (const r of clean) {
    if (r.id) await db.prepare("UPDATE reward_ladder SET points = ?, name = ?, how = ?, redeemable = ?, note = ?, position = ?, updated_at = datetime('now') WHERE id = ?").bind(r.points, r.name, r.how, r.redeemable, r.note, r.position, r.id).run();
    else await db.prepare("INSERT INTO reward_ladder (points, name, how, redeemable, note, position) VALUES (?, ?, ?, ?, ?, ?)").bind(r.points, r.name, r.how, r.redeemable, r.note, r.position).run();
  }
  if (body.nudge_min !== undefined) { const n = Math.round(Number(body.nudge_min)); if (n >= 1 && n <= 30) await putSetting(db, "hub_nudge_min", n); }
  if (body.checkin_enabled !== undefined) await putSetting(db, "hub_checkin", body.checkin_enabled ? "1" : "0");
  await writeAudit(db, { actor: user, action: "guest_ladder_saved", detail: clean.map((r) => `${r.points} = ${r.name}`).join("; "), ip: null }).catch(() => {});
  return { ok: true, ladder: await ladder(db) };
}
async function addTables(env, user, body) {
  await requireManager(env, user);
  const raw = String(body.labels || "").trim();
  const labels = new Set();
  for (const part of raw.split(/[,\s]+/).filter(Boolean)) {
    const m = /^(\d{1,3})-(\d{1,3})$/.exec(part);
    if (m) { const a = +m[1], b = +m[2]; if (b < a || b - a > 99) throw new HttpError(400, "Use a range like 1-20."); for (let i = a; i <= b; i++) labels.add(String(i)); }
    else labels.add(cleanText(part, 12));
  }
  if (!labels.size) throw new HttpError(400, "Type table numbers, like 1-20 or Patio1.");
  for (const l of labels) {
    const ex = await env.DB.prepare("SELECT id FROM dining_tables WHERE label = ?").bind(l).first();
    if (ex) await env.DB.prepare("UPDATE dining_tables SET active = 1 WHERE id = ?").bind(ex.id).run();
    else await env.DB.prepare("INSERT INTO dining_tables (label, qr_token) VALUES (?, ?)").bind(l, randomToken(9)).run();
  }
  return { ok: true };
}
async function removeTable(env, user, id) {
  await requireManager(env, user);
  await env.DB.prepare("UPDATE dining_tables SET active = 0 WHERE id = ?").bind(Number(id)).run();
  return { ok: true };
}

// ---------------- printables (PDF) ----------------
const FOREST = rgb(0.075, 0.141, 0.102), GOLD = rgb(0.941, 0.663, 0.173), CREAM = rgb(0.98, 0.965, 0.93), INK = rgb(0.1, 0.1, 0.1);
function drawQr(page, text, x, y, size) {
  const { data, size: n } = encode(String(text), { ecc: "M", border: 0 });
  const q = 2, cell = size / (n + q * 2);
  page.drawRectangle({ x, y, width: size, height: size, color: rgb(1, 1, 1) });
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (data[r][c]) page.drawRectangle({ x: x + (c + q) * cell, y: y + size - (r + q + 1) * cell, width: cell + 0.02, height: cell + 0.02, color: INK });
}
const centered = (page, text, font, size, y, color, W) => page.drawText(text, { x: (W - font.widthOfTextAtSize(text, size)) / 2, y, size, font, color });

async function angelPosterPdf(env, user, request) {
  await requireManager(env, user);
  const url = `${new URL(request.url).origin}/guest/?angel=${await angelToken(env.DB)}`;
  const doc = await PDFDocument.create();
  doc.setTitle("Angel Shot restroom poster - GravCap Brewing");
  const W = 612, H = 792, page = doc.addPage([W, H]);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold), reg = await doc.embedFont(StandardFonts.Helvetica);
  const logo = await doc.embedPng(Uint8Array.from(atob(LOGO_PNG_B64), (c) => c.charCodeAt(0)));
  page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: FOREST });
  page.drawRectangle({ x: 24, y: 24, width: W - 48, height: H - 48, borderColor: GOLD, borderWidth: 3 });
  const lw = 70, lh = lw * (logo.height / logo.width);
  page.drawImage(logo, { x: (W - lw) / 2, y: H - 60 - lh, width: lw, height: lh });
  let y = H - 90 - lh;
  centered(page, "Feeling unsafe? On a date that's going wrong?", bold, 21, y, CREAM, W); y -= 30;
  centered(page, "Ask the bar for an", reg, 18, y, CREAM, W); y -= 50;
  centered(page, "ANGEL SHOT", bold, 50, y, GOLD, W); y -= 46;
  const rows = [["NEAT", "A staff member walks you to your car."], ["ON THE ROCKS", "We get you a ride home."], ["WITH LIME", "We call for help, including the police."]];
  for (const [a, b] of rows) { page.drawText(a, { x: 92, y, size: 17, font: bold, color: GOLD }); page.drawText(b, { x: 240, y, size: 15, font: reg, color: CREAM }); y -= 32; }
  y -= 8;
  centered(page, "No questions asked. Or order it quietly in the GravCap app:", reg, 14, y, CREAM, W); y -= 24;
  const qs = 190;
  drawQr(page, url, (W - qs) / 2, y - qs, qs);
  y -= qs + 26;
  centered(page, "Scan, tap Angel Shot, pick neat, on the rocks or with lime.", reg, 12.5, y, CREAM, W); y -= 18;
  centered(page, "Only managers see it. Your screen just says \"Order sent.\"", reg, 12.5, y, CREAM, W);
  centered(page, "In an emergency, call 911.", bold, 13, 48, GOLD, W);
  return new Response(await doc.save(), { headers: { "content-type": "application/pdf", "content-disposition": 'inline; filename="GravCap-Angel-Shot-poster.pdf"', "cache-control": "no-store" } });
}

async function tableQrPdf(env, user, request) {
  await requireManager(env, user);
  const origin = new URL(request.url).origin;
  const tables = (await env.DB.prepare("SELECT label, qr_token FROM dining_tables WHERE active = 1").all()).results.sort((a, b) => a.label.localeCompare(b.label, "en", { numeric: true }));
  if (!tables.length) throw new HttpError(409, "Add your tables first (Guest hub, Tables).");
  const doc = await PDFDocument.create();
  doc.setTitle("Table QR codes - GravCap Brewing");
  const bold = await doc.embedFont(StandardFonts.HelveticaBold), reg = await doc.embedFont(StandardFonts.Helvetica);
  const W = 612, H = 792, cols = 2, rowsN = 2, cw = W / cols, ch = H / rowsN;
  let page;
  tables.forEach((t, i) => {
    if (i % (cols * rowsN) === 0) page = doc.addPage([W, H]);
    const k = i % (cols * rowsN), cx = (k % cols) * cw, cy = H - (Math.floor(k / cols) + 1) * ch;
    page.drawRectangle({ x: cx + 14, y: cy + 14, width: cw - 28, height: ch - 28, color: FOREST });
    const title = `TABLE ${t.label}`.slice(0, 18);
    page.drawText(title, { x: cx + (cw - bold.widthOfTextAtSize(title, 26)) / 2, y: cy + ch - 62, size: 26, font: bold, color: GOLD });
    const sub = "Scan to check in, earn points and call your server";
    page.drawText(sub, { x: cx + (cw - reg.widthOfTextAtSize(sub, 10.5)) / 2, y: cy + ch - 82, size: 10.5, font: reg, color: CREAM });
    drawQr(page, `${origin}/guest/?t=${t.qr_token}`, cx + (cw - 200) / 2, cy + 64, 200);
    const foot = "GravCap Brewing · 1 point per $1 · 21+";
    page.drawText(foot, { x: cx + (cw - reg.widthOfTextAtSize(foot, 10)) / 2, y: cy + 38, size: 10, font: reg, color: CREAM });
    page.drawLine({ start: { x: cx, y: cy }, end: { x: cx + cw, y: cy }, thickness: 0.5, color: rgb(0.7, 0.7, 0.7), dashArray: [4, 4] });
  });
  return new Response(await doc.save(), { headers: { "content-type": "application/pdf", "content-disposition": 'inline; filename="GravCap-table-QR-codes.pdf"', "cache-control": "no-store" } });
}

// ---------------- routes ----------------
export function registerGuestHubRoutes(route) {
  // guest app (no staff login; the guest cookie is checked inside)
  route("GET", "/api/guest/me", null, async ({ env, request }) => json(await guestMe(env, request)));
  route("POST", "/api/guest/signup", null, async ({ env, request }) => guestSignup(env, request, await readJson(request, 400_000)));
  route("PUT", "/api/guest/profile", null, async ({ env, request }) => json(await guestProfile(env, request, await readJson(request, 400_000))));
  route("POST", "/api/guest/signout", null, async ({ env, request }) => guestSignout(env, request));
  route("POST", "/api/guest/checkin", null, async ({ env, request }) => json(await guestCheckin(env, request, await readJson(request))));
  route("POST", "/api/guest/leave", null, async ({ env, request }) => json(await guestLeave(env, request)));
  route("POST", "/api/guest/service", null, async ({ env, request }) => json(await guestService(env, request, await readJson(request))));
  route("POST", "/api/guest/redeem", null, async ({ env, request }) => json(await guestRedeem(env, request, await readJson(request))));
  route("POST", "/api/guest/redeem/:id/cancel", null, async ({ env, request, params }) => json(await guestRedeemCancel(env, request, params.id)));
  route("POST", "/api/guest/angel", null, async ({ env, request }) => json(await guestAngel(env, request, await readJson(request))));
  // server screen (pos.html#tables)
  route("GET", "/api/hub/tables", "any", async ({ env, user }) => json(await tablesView(env, user)));
  route("POST", "/api/hub/checkins/:id/payer", "any", async ({ env, user, params, request }) => json(await setPayer(env, user, params.id, await readJson(request))));
  route("POST", "/api/hub/checkins/:id/tab", "any", async ({ env, user, params, request }) => json(await setCheckinTab(env, user, params.id, await readJson(request))));
  route("POST", "/api/hub/checkins/:id/leave", "any", async ({ env, user, params }) => json(await staffLeave(env, user, params.id)));
  route("POST", "/api/hub/requests/:id/done", "any", async ({ env, user, params }) => json(await requestDone(env, user, params.id)));
  route("POST", "/api/hub/tabs/:id/points", "any", async ({ env, user, params }) => json(await staffPostPoints(env, user, params.id)));
  route("GET", "/api/hub/selfie/:id", "any", async ({ env, user, params }) => selfie(env, user, params.id));
  route("GET", "/api/hub/redeem/:code", "any", async ({ env, user, params }) => json(await lookupCode(env, user, params.code)));
  route("POST", "/api/hub/redeem/:code/apply", "any", async ({ env, user, params, request }) => json(await applyCode(env, user, params.code, await readJson(request))));
  route("POST", "/api/hub/angel/:id/ack", "any", async ({ env, user, params }) => json(await angelAck(env, user, params.id)));
  route("POST", "/api/hub/angel/:id/resolve", "any", async ({ env, user, params, request }) => json(await angelResolve(env, user, params.id, await readJson(request))));
  // Guest hub admin page (owners + managers)
  route("GET", "/api/hub/admin", "any", async ({ env, user, request }) => json(await adminView(env, user, request)));
  route("PUT", "/api/hub/ladder", "any", async ({ env, user, request }) => json(await saveLadder(env, user, await readJson(request))));
  route("POST", "/api/hub/tables", "any", async ({ env, user, request }) => json(await addTables(env, user, await readJson(request))));
  route("POST", "/api/hub/tables/:id/remove", "any", async ({ env, user, params }) => json(await removeTable(env, user, params.id)));
  route("GET", "/api/hub/printables/angel-poster.pdf", "any", async ({ env, user, request }) => angelPosterPdf(env, user, request));
  route("GET", "/api/hub/printables/table-qr.pdf", "any", async ({ env, user, request }) => tableQrPdf(env, user, request));
}
