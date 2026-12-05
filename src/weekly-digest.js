// Weekly digest email for owners and managers (admin role).
//
// Sectioned and pluggable: registerDigestSection() adds a block, in order. A section is
// included only when its builder returns content. Future sections — pour stats, inventory
// stats, sales analytics, and expenses analytics — should be registered only when they
// have real data to show. Do not register empty placeholders.
//
// Sends Mondays at 8:00 AM America/New_York. Cloudflare cron is UTC, so the existing
// every-minute trigger checks the Eastern wall clock (EST or EDT) and a week_id row
// makes the send run at most once.
import { json, HttpError, readJson } from "./lib/http.js";
import { getSessionUser } from "./lib/auth.js";
import { isOwner, deniedPage } from "./preview.js";
import { dateInTz, addDays, mondayOf } from "./lib/time.js";
import { sendViaBrevo } from "./events-email.js";

export const DIGEST_TZ = "America/New_York";
export const DIGEST_PAGE_RE = /^\/weekly-digest(?:\/(email))?\/?$/;
export const DIGEST_DEFAULTS = {
  from_name: "GravCap Brewing",
  from_email: "",
  reply_to: "you@example.com"
};
const NEW_DAYS = 7;
const UPCOMING_DAYS = 14;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const NOSTORE = { "cache-control": "no-store" };
const HTML_HDR = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const nowIso = (d = new Date()) => d.toISOString();

// ---------------- section registry ----------------
/** @type {{ id: string, title: string, build: (ctx: object) => Promise<{ id: string, title: string, html: string, text: string } | null> }[]} */
export const digestSections = [];
export function registerDigestSection(section) {
  if (!section?.id || typeof section.build !== "function") throw new Error("A digest section needs an id and a build function.");
  if (digestSections.some((s) => s.id === section.id)) throw new Error(`Digest section "${section.id}" is already registered.`);
  digestSections.push(section);
}

// Planned, not registered until each one has real content (no empty placeholders in the email):
//   pour-stats, inventory-stats, sales-analytics, expenses-analytics

// ---------------- settings, recipients, readiness ----------------
export async function getDigestSettings(db) {
  const rows = (await db.prepare("SELECT key, value FROM settings WHERE key IN ('digest_from_name', 'digest_from_email', 'digest_reply_to')").all()).results || [];
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const from_name = String(m.digest_from_name ?? DIGEST_DEFAULTS.from_name).trim() || DIGEST_DEFAULTS.from_name;
  const from_email = String(m.digest_from_email ?? "").trim().toLowerCase();
  const reply_to = String(m.digest_reply_to ?? DIGEST_DEFAULTS.reply_to).trim().toLowerCase() || DIGEST_DEFAULTS.reply_to;
  return { from_name, from_email, reply_to };
}

export async function saveDigestSettings(db, patch) {
  const cur = await getDigestSettings(db);
  const next = { ...cur };
  if (patch.from_name !== undefined) {
    const name = String(patch.from_name || "").trim();
    if (!name || name.length > 80) throw new HttpError(400, "Enter a From name (up to 80 characters).");
    next.from_name = name;
  }
  if (patch.from_email !== undefined) {
    const email = String(patch.from_email || "").trim().toLowerCase();
    if (email && !EMAIL_RE.test(email)) throw new HttpError(400, "Enter a valid From address, or leave it blank until sending is set up.");
    next.from_email = email;
  }
  if (patch.reply_to !== undefined) {
    const email = String(patch.reply_to || "").trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw new HttpError(400, "Enter a valid Reply-To address.");
    next.reply_to = email;
  }
  const rows = [
    ["digest_from_name", next.from_name],
    ["digest_from_email", next.from_email],
    ["digest_reply_to", next.reply_to]
  ];
  for (const [k, v] of rows) {
    await db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, v).run();
  }
  return next;
}

export async function listDigestRecipients(db) {
  const rows = (await db.prepare(
    "SELECT id, email, name FROM users WHERE role = 'admin' AND disabled = 0 AND email IS NOT NULL AND trim(email) != '' ORDER BY name, email"
  ).all()).results || [];
  return rows.map((r) => ({ id: r.id, email: r.email, name: r.name || r.email }));
}

/** Whether the weekly digest can actually send. Independent of EVENT_TICKETS (that's for ticket email). */
export function digestReadiness(env, settings) {
  if (!env.BREVO_API_KEY) return { live: false, reason: "Sending isn't set up yet. The app already uses Brevo for ticket email; add the BREVO_API_KEY secret and a verified From address. Until then, this page is a preview only." };
  if (!settings.from_email) return { live: false, reason: "Add the From address (a sender verified in Brevo). Replies can still go to your Gmail." };
  return { live: true, reason: `Ready to send through Brevo as ${settings.from_name} <${settings.from_email}>, replies to ${settings.reply_to}.` };
}

function brevoCfg(settings) {
  return { email_from_name: settings.from_name, email_from: settings.from_email, email_reply_to: settings.reply_to };
}

// ---------------- time window (DST-safe) ----------------
export function digestLocalParts(date = new Date(), tz = DIGEST_TZ) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", weekday: "short",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t).value;
  return { weekday: get("weekday"), hour: +get("hour"), minute: +get("minute"), date: `${get("year")}-${get("month")}-${get("day")}` };
}

/** True throughout Monday 8:00–8:59 in tz, whether that hour is UTC-5 (EST) or UTC-4 (EDT). */
export function isDigestSendWindow(date = new Date(), tz = DIGEST_TZ) {
  const p = digestLocalParts(date, tz);
  return p.weekday === "Mon" && p.hour === 8;
}

export function digestWeekId(date = new Date(), tz = DIGEST_TZ) {
  return mondayOf(dateInTz(date, tz));
}

// ---------------- competitor events section ----------------
function fbId(url) {
  const m = String(url).match(/facebook\.com\/events\/(\d+)/);
  return m ? m[1] : url;
}
function isOccurrence(url) { return /[?&]event_time_id=/.test(url); }

export function groupCompetitorEvents(rows) {
  const by = new Map();
  for (const r of rows) {
    const id = fbId(r.url);
    if (!by.has(id)) by.set(id, []);
    by.get(id).push(r);
  }
  const groups = [];
  for (const [id, list] of by) {
    const dates = [...new Set(list.map((r) => r.start_date).filter(Boolean))].sort();
    const parent = list.find((r) => !isOccurrence(r.url)) || list[0];
    const newest = list.reduce((a, b) => (String(a.added_at) > String(b.added_at) ? a : b));
    groups.push({
      id,
      name: parent.name,
      venue: parent.venue || "",
      location: parent.location || "",
      url: parent.url,
      dates,
      date_text: parent.date_text || "",
      added_at: newest.added_at || ""
    });
  }
  groups.sort((a, b) => (a.dates[0] || "").localeCompare(b.dates[0] || "") || a.name.localeCompare(b.name));
  return groups;
}

export function formatDigestDay(iso) {
  if (!iso) return "";
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
}

function formatDateList(dates) {
  if (!dates?.length) return "";
  const years = new Set(dates.map((d) => d.slice(0, 4)));
  const withYear = years.size > 1 || [...years][0] !== String(new Date().getUTCFullYear());
  return dates.map((d) => {
    const opts = { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", ...(withYear && d.slice(0, 4) !== String(new Date().getUTCFullYear()) ? { year: "numeric" } : {}) };
    return new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", opts);
  }).join("; ");
}

function isNewSince(iso, now, days) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return false;
  const age = now.getTime() - t;
  // Allow added_at a little ahead of "now" so Eastern timestamps still count on the same calendar day.
  return age <= days * 86400000 && age >= -2 * 86400000;
}

export async function loadCompetitorEventBuckets(db, { now = new Date(), tz = DIGEST_TZ } = {}) {
  const today = dateInTz(now, tz);
  const until = addDays(today, UPCOMING_DAYS);
  const rows = (await db.prepare(
    "SELECT url, name, category, venue, location, start_date, end_date, date_text, added_at FROM community_upcoming_events WHERE category = 'Competition'"
  ).all()).results || [];
  const newGroups = groupCompetitorEvents(rows.filter((r) => isNewSince(r.added_at, now, NEW_DAYS)));
  const upcomingGroups = groupCompetitorEvents(rows.filter((r) => r.start_date && r.start_date >= today && r.start_date <= until));
  return { today, until, newGroups, upcomingGroups };
}

function eventLines(groups) {
  return groups.map((g) => ({
    name: g.name,
    url: g.url,
    when: formatDateList(g.dates) || g.date_text || "Date TBA",
    venue: g.venue || ""
  }));
}

function eventsHtml(groups, empty) {
  if (!groups.length) return `<p style="margin:0; font-family:Arial, Helvetica, sans-serif; font-size:15px; line-height:24px; color:#e8e0cc;">${esc(empty)}</p>`;
  const items = eventLines(groups).map((g) => {
    const name = g.url
      ? `<a href="${esc(g.url)}" style="color:#f4ebd0; text-decoration:underline;">${esc(g.name)}</a>`
      : esc(g.name);
    const meta = [g.when, g.venue].filter(Boolean).join(" · ");
    return `<tr><td style="padding:0 0 14px 0;">
      <div style="font-family:Georgia, 'Times New Roman', Times, serif; font-size:17px; line-height:24px; color:#f4ebd0;">${name}</div>
      <div style="font-family:Arial, Helvetica, sans-serif; font-size:13px; line-height:20px; color:#b8b0a0; padding-top:2px;">${esc(meta)}</div>
    </td></tr>`;
  }).join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${items}</table>`;
}

function eventsText(groups, empty) {
  if (!groups.length) return empty;
  return eventLines(groups).map((g) => {
    const meta = [g.when, g.venue].filter(Boolean).join(" · ");
    return `- ${g.name}\n  ${meta}${g.url ? `\n  ${g.url}` : ""}`;
  }).join("\n");
}

async function buildCompetitorEvents(ctx) {
  const { newGroups, upcomingGroups } = await loadCompetitorEventBuckets(ctx.db, { now: ctx.now, tz: ctx.tz });
  const html = `
    <p style="margin:0 0 18px 0; font-family:Arial, Helvetica, sans-serif; font-size:15px; line-height:24px; color:#e8e0cc;">Newly found in the last ${NEW_DAYS} days, and competitor events happening in the next ${UPCOMING_DAYS} days.</p>
    <div style="font-family:Arial, Helvetica, sans-serif; font-size:11px; letter-spacing:1.5px; text-transform:uppercase; color:#c9a227; padding:0 0 8px 0;">Newly found this week (${newGroups.length})</div>
    ${eventsHtml(newGroups, "No competitor events were newly found in the last 7 days.")}
    <div style="font-family:Arial, Helvetica, sans-serif; font-size:11px; letter-spacing:1.5px; text-transform:uppercase; color:#c9a227; padding:22px 0 8px 0;">Coming up in the next ${UPCOMING_DAYS} days (${upcomingGroups.length})</div>
    ${eventsHtml(upcomingGroups, "No competitor events in the next 14 days.")}`;
  const text = [
    `Newly found in the last ${NEW_DAYS} days, and competitor events happening in the next ${UPCOMING_DAYS} days.`,
    "",
    `NEWLY FOUND THIS WEEK (${newGroups.length})`,
    eventsText(newGroups, "No competitor events were newly found in the last 7 days."),
    "",
    `COMING UP IN THE NEXT ${UPCOMING_DAYS} DAYS (${upcomingGroups.length})`,
    eventsText(upcomingGroups, "No competitor events in the next 14 days.")
  ].join("\n");
  return { id: "competitor-events", title: "Competitor events", html, text };
}

registerDigestSection({ id: "competitor-events", title: "Competitor events", build: buildCompetitorEvents });

// ---------------- render ----------------
export function longWeekdayDate(iso) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

export async function buildDigest(env, { now = new Date(), test = false } = {}) {
  const tz = DIGEST_TZ;
  const today = dateInTz(now, tz);
  const settings = await getDigestSettings(env.DB);
  const recipients = await listDigestRecipients(env.DB);
  const ctx = { env, db: env.DB, now, tz, today, settings, recipients };
  const sections = [];
  for (const def of digestSections) {
    const built = await def.build(ctx);
    if (built && (built.html || built.text)) sections.push({ id: built.id || def.id, title: built.title || def.title, html: built.html || "", text: built.text || "" });
  }
  const asOf = longWeekdayDate(today);
  const subject = `${test ? "[TEST] " : ""}GravCap weekly digest · ${asOf}`;
  const base = String(env.APP_BASE_URL || "").replace(/\/$/, "");
  const logo = base ? `${base}/assets/gravcap-logo.png` : "/assets/gravcap-logo.png";
  const previewUrl = base ? `${base}/weekly-digest` : "/weekly-digest";
  const sectionHtml = sections.map((s) => `
    <tr><td class="px" style="padding:28px 36px 8px 36px; font-family:Arial, Helvetica, sans-serif; font-size:11px; letter-spacing:2px; text-transform:uppercase; color:#c9a227;">${esc(s.title)}</td></tr>
    <tr><td class="px" style="padding:4px 36px 8px 36px;">${s.html}</td></tr>
  `).join("");
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(subject)}</title>
  <!--[if mso]><style>table,td{font-family:Arial,Helvetica,sans-serif;}</style><![endif]-->
  <style>
    body,table,td,a{ -webkit-text-size-adjust:100%; -ms-text-size-adjust:100%; }
    @media only screen and (max-width:620px) {
      .px { padding-left:20px !important; padding-right:20px !important; }
      .fluid { width:100% !important; height:auto !important; }
    }
  </style>
</head>
<body style="margin:0; padding:0; background-color:#111111;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#111111;">
    <tr>
      <td align="center" style="padding:24px 8px;">
        <!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
        <table role="presentation" class="fluid" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%; max-width:600px; background-color:#000000;">
          <tr><td align="center" bgcolor="#000000" style="background-color:#000000; padding:28px 20px 18px 20px;">
            <img src="${esc(logo)}" alt="GravCap Brewing" width="96" style="display:block; width:96px; height:auto; border:0; margin:0 auto 12px auto;">
            <div style="font-family:Georgia, 'Times New Roman', Times, serif; font-size:26px; line-height:32px; color:#f4ebd0;">Weekly digest</div>
            <div style="font-family:Arial, Helvetica, sans-serif; font-size:13px; letter-spacing:2px; text-transform:uppercase; color:#c9a227; padding-top:8px;">${esc(asOf)}</div>
          </td></tr>
          ${test ? `<tr><td class="px" style="padding:0 36px 8px 36px; font-family:Arial, Helvetica, sans-serif; font-size:13px; line-height:20px; color:#c9a227;">TEST EMAIL: this is a preview, not the Monday send.</td></tr>` : ""}
          <tr><td class="px" style="padding:8px 36px 0 36px; font-family:Arial, Helvetica, sans-serif; font-size:15px; line-height:24px; color:#e8e0cc;">
            <p style="margin:0;">Here's this week's look at competitor events around Oxford.</p>
          </td></tr>
          ${sectionHtml}
          <tr><td align="center" bgcolor="#000000" style="background-color:#000000; padding:28px 36px 6px 36px;">
            <img src="${esc(logo)}" alt="" width="64" style="display:block; width:64px; height:auto; border:0; margin:0 auto;">
          </td></tr>
          <tr><td align="center" bgcolor="#000000" class="px" style="background-color:#000000; padding:8px 36px 36px 36px; font-family:Arial, Helvetica, sans-serif; font-size:13px; line-height:21px; color:#b8b0a0;">
            GravCap Brewing · you're receiving this because you're an owner or manager.<br>
            <a href="${esc(previewUrl)}" style="color:#c9a227;">Open in the back office</a>
          </td></tr>
        </table>
        <!--[if mso]></td></tr></table><![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>`;
  const textParts = [
    test ? "TEST EMAIL: this is a preview, not the Monday send.\n" : "",
    "GRAVCAP WEEKLY DIGEST",
    asOf,
    "",
    "Here's this week's look at competitor events around Oxford.",
    "",
    ...sections.flatMap((s) => [s.title.toUpperCase(), s.text, ""]),
    "GravCap Brewing · you're receiving this because you're an owner or manager.",
    `Open in the back office: ${previewUrl}`
  ];
  const text = textParts.filter((l) => l !== null).join("\n");
  return { subject, html, text, sections, settings, recipients, today, weekId: mondayOf(today) };
}

// ---------------- send (cron + test) ----------------
export async function maybeSendWeeklyDigest(env, now = new Date()) {
  if (!isDigestSendWindow(now, DIGEST_TZ)) return { skipped: "not-window" };
  const weekId = digestWeekId(now, DIGEST_TZ);
  const prior = await env.DB.prepare("SELECT week_id, status FROM weekly_digest_sends WHERE week_id = ?").bind(weekId).first();
  if (prior?.status === "sent") return { skipped: "already-sent", weekId };
  const settings = await getDigestSettings(env.DB);
  const ready = digestReadiness(env, settings);
  if (!ready.live) return { skipped: "not-configured", reason: ready.reason, weekId };
  const digest = await buildDigest(env, { now });
  if (!digest.recipients.length) return { skipped: "no-recipients", weekId };
  const errors = [];
  let sent = 0;
  for (const r of digest.recipients) {
    try {
      await sendViaBrevo(env, brevoCfg(settings), { to: r.email, toName: r.name, subject: digest.subject, html: digest.html, text: digest.text });
      sent++;
    } catch (e) {
      errors.push(`${r.email}: ${String(e && e.message || e).slice(0, 200)}`);
    }
  }
  const status = sent > 0 && errors.length === 0 ? "sent" : sent > 0 ? "partial" : "failed";
  const error = errors.length ? errors.join("; ").slice(0, 1000) : null;
  await env.DB.prepare(
    "INSERT INTO weekly_digest_sends (week_id, sent_at, recipient_count, status, error, subject) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(week_id) DO UPDATE SET sent_at = excluded.sent_at, recipient_count = excluded.recipient_count, status = excluded.status, error = excluded.error, subject = excluded.subject"
  ).bind(weekId, nowIso(now), sent, status, error, digest.subject).run();
  return { status, weekId, sent, recipients: digest.recipients.length, error };
}

export async function sendDigestTest(env, user) {
  const settings = await getDigestSettings(env.DB);
  const ready = digestReadiness(env, settings);
  if (!ready.live) throw new HttpError(409, ready.reason, "not_configured");
  const to = String(user?.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(to)) throw new HttpError(400, "Your login doesn't have an email address to send a test to.");
  const digest = await buildDigest(env, { test: true });
  const id = (await sendViaBrevo(env, brevoCfg(settings), { to, toName: user.name, subject: digest.subject, html: digest.html, text: digest.text })).id;
  return { ok: true, to, subject: digest.subject, id };
}

// ---------------- pages + routes ----------------
const PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";
const EMAIL_CSP = "default-src 'none'; img-src 'self' data: https:; style-src 'unsafe-inline'; frame-ancestors 'self'";
const SEC = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "cross-origin-resource-policy": "same-origin"
};

function digestDenied(status, msg) {
  const res = deniedPage(status, msg);
  // deniedPage is titled for station previews; reuse the body and retitle.
  return res;
}

async function requireDigestUser(env, request) {
  const user = await getSessionUser(env.DB, request);
  if (!user) return { error: digestDenied(401, "Sign in to the back office as an owner or manager to preview the weekly digest.") };
  if (!isOwner(user)) return { error: digestDenied(403, "The weekly digest is for owners and managers only.") };
  return { user };
}

function digestPageHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#1f3a2a" />
  <meta name="robots" content="noindex" />
  <title>Weekly digest · Gravcap Brewing</title>
  <link rel="icon" href="/assets/gravcap-logo.png" />
  <link rel="stylesheet" href="/css/styles.css" />
  <link rel="stylesheet" href="/css/events-admin.css" />
  <link rel="stylesheet" href="/css/weekly-digest.css" />
</head>
<body class="employee-page ev-page wd-page">
  <header class="emp-topbar">
    <div class="emp-topbar-left">
      <div class="emp-topbar-logo"><img src="/assets/gravcap-logo.png" alt="" width="206" height="240" /></div>
      <div><div class="topbar-eyebrow">GRAVCAP BREWING · OWNERS &amp; MANAGERS</div><h1 class="emp-topbar-title">Weekly digest</h1></div>
    </div>
    <div class="row-actions"><a class="btn btn-outline btn-sm" href="/community-events.html">Recurring Events</a><a class="btn btn-outline btn-sm" href="/">Back office</a></div>
  </header>
  <div class="ev-modebar">Goes out Mondays at 8:00 AM Eastern to every owner and manager. Competitor events are included now. Pour stats, inventory, sales, and expenses can be added later.</div>
  <main class="ev-main wd-main">
    <section class="wd-card" aria-labelledby="wd-set-h">
      <h2 id="wd-set-h">Sender</h2>
      <p class="muted" id="wdReady">Loading…</p>
      <form id="wdForm" class="wd-form">
        <label class="ev-f"><span>From name</span><input class="input-control" name="from_name" maxlength="80" required /></label>
        <label class="ev-f"><span>From address</span><input class="input-control" name="from_email" type="email" placeholder="Leave blank until sending is set up" /></label>
        <label class="ev-f"><span>Reply-To</span><input class="input-control" name="reply_to" type="email" required /></label>
        <div class="row-actions"><button class="btn btn-primary" type="submit">Save sender</button><button class="btn btn-outline" type="button" id="wdTest" hidden>Send test to me</button></div>
      </form>
      <h3>Recipients</h3>
      <p class="muted" id="wdRecipients">Loading…</p>
    </section>
    <section class="wd-card wd-preview-card" aria-labelledby="wd-pre-h">
      <h2 id="wd-pre-h">This week's email</h2>
      <p class="muted" id="wdSubject"></p>
      <iframe class="wd-frame" title="Weekly digest email preview" src="/weekly-digest/email"></iframe>
    </section>
  </main>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>
  <script type="module" src="/js/weekly-digest.js"></script>
</body>
</html>`;
}

export async function weeklyDigestPage(request, env) {
  const url = new URL(request.url);
  const m = DIGEST_PAGE_RE.exec(url.pathname);
  const kind = m && m[1] === "email" ? "email" : "page";
  const gate = await requireDigestUser(env, request);
  if (gate.error) return new Response(gate.error.body, { status: gate.error.status, headers: { ...HTML_HDR, ...SEC, "content-security-policy": PAGE_CSP, "x-frame-options": "DENY" } });
  if (kind === "email") {
    const digest = await buildDigest(env);
    return new Response(digest.html, { headers: { ...HTML_HDR, ...SEC, "content-security-policy": EMAIL_CSP, "x-frame-options": "SAMEORIGIN" } });
  }
  return new Response(digestPageHtml(), { headers: { ...HTML_HDR, ...SEC, "content-security-policy": PAGE_CSP, "x-frame-options": "DENY" } });
}

export function registerWeeklyDigestRoutes(route) {
  route("GET", "/api/weekly-digest", "admin", async ({ env }) => {
    const digest = await buildDigest(env);
    const ready = digestReadiness(env, digest.settings);
    return json({
      subject: digest.subject,
      today: digest.today,
      week_id: digest.weekId,
      settings: digest.settings,
      recipients: digest.recipients,
      readiness: ready,
      preview_url: "/weekly-digest/email",
      sections: digest.sections.map((s) => s.id)
    }, 200, NOSTORE);
  });
  route("PUT", "/api/weekly-digest/settings", "admin", async ({ env, request }) => {
    const b = await readJson(request, 4000);
    const settings = await saveDigestSettings(env.DB, b);
    return json({ ok: true, settings, readiness: digestReadiness(env, settings) }, 200, NOSTORE);
  });
  route("POST", "/api/weekly-digest/test", "admin", async ({ env, user }) => {
    return json(await sendDigestTest(env, user), 200, NOSTORE);
  });
}
