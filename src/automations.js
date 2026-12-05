// Scheduled automations (owners). Runs on Cloudflare cron triggers; every job can also be run by hand from
// /automations.html. Nothing here posts anywhere or contacts anyone except the one weekly flag email.
//
//   competitors   Mondays: re-read each competitor's OWN menu pages (the same pages the Competition menus came from),
//                 only when robots.txt allows it. Platform pages (Facebook, Instagram, Yelp, DoorDash, Toast, ...)
//                 are never fetched. Known items are matched by name and price in the page text; new items come
//                 from Workers AI and are kept only if their name and price really appear in the text. Every
//                 difference becomes a pending change on the Competition page (Accept / Dismiss). PDFs are read
//                 with Workers AI toMarkdown (best effort); photo menus can't be read reliably, so they are flagged.
//   local_events  Mondays: public event feeds (RSS / iCal) for Oxford, Lake Orion and Lapeer, robots.txt allowing,
//                 into a pending list. Approve copies an event into Community events (Upcoming, category Local).
//   flag_email    Mondays: everything the app couldn't read, batched into ONE email to the assistant's inbox
//                 (on/off switch on the Automations page). Each item carries a signed link the assistant uses to
//                 send back what it read; that lands in the same pending lists for an owner to approve.
//   summary       Weekly digest sections: new website signups, and guests close to a reward.
import { json, HttpError, readJson } from "./lib/http.js";
import { writeAudit, clientIp } from "./lib/auth.js";
import { isOwner } from "./preview.js";
import { dateInTz, addDays, mondayOf } from "./lib/time.js";
import { sendViaBrevo } from "./events-email.js";
import { getDigestSettings, digestReadiness, registerDigestSection } from "./weekly-digest.js";

export const UA = "GravCapBot/1.0 (+https://gravcap-backoffice.gravcapbrewing.workers.dev; GravCap Brewing, Oxford MI; weekly menu and event check)";
export const UA_TOKEN = "gravcapbot";
export const CRON_WEEKLY = "0 11 * * 1"; // Mondays 6 AM EST / 7 AM EDT
export const CRON_FLAGS = "0 14 * * 1";  // Mondays 9 AM EST / 10 AM EDT
const TZ = "America/Detroit";
const FETCH_MS = 15000;
const MAX_BYTES = 8_000_000;
const AI_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const EVENT_DAYS = 60;
const CLOSE_GAP = 25;
const FLAG_TOKEN_DAYS = 21;
const MENU_CATS = ["food", "beer", "wine", "cocktail", "spirits", "NA", "special"];
// Hosts we never fetch: social networks and ordering/review platforms whose terms forbid automated reading.
const PLATFORM_RE = /(^|\.)(facebook|fb|instagram|yelp|doordash|ubereats|grubhub|toasttab|seamless|postmates|tripadvisor|google|tiktok|x|twitter|menufy|selbymenu|tacotuesday|romeoobserver|allmenus|menupages|clover|squareup|square\.site)\./i;
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const nowIso = () => new Date().toISOString();

// ---------------- robots.txt (RFC 9309) ----------------
export function parseRobots(txt) {
  const groups = [];
  let cur = null, lastWasAgent = false;
  for (const raw of String(txt || "").split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1].toLowerCase(), value = m[2].trim();
    if (field === "user-agent") {
      if (!lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (!cur) continue;
      if (field === "allow" || field === "disallow") cur.rules.push({ allow: field === "allow", path: value });
    }
  }
  return groups;
}
function ruleMatches(pattern, path) {
  if (pattern === "") return false;
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern).split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`).test(path);
}
/** True when robots.txt lets our user agent fetch `path` (path + query). */
export function robotsAllows(txt, path, token = UA_TOKEN) {
  const groups = parseRobots(txt);
  let use = groups.filter((g) => g.agents.some((a) => a !== "*" && token.includes(a)));
  if (!use.length) use = groups.filter((g) => g.agents.includes("*"));
  const rules = use.flatMap((g) => g.rules);
  let best = null;
  for (const r of rules) {
    if (!ruleMatches(r.path, path)) continue;
    const len = r.path.replace(/\$$/, "").length;
    if (!best || len > best.len || (len === best.len && r.allow && !best.allow)) best = { len, allow: r.allow };
  }
  return best ? best.allow : true;
}

async function timedFetch(env, url, init = {}) {
  const f = env.AUTOMATION_FETCH || fetch;
  return f(url, { ...init, redirect: "follow", headers: { "user-agent": UA, accept: init.accept || "*/*", ...(init.headers || {}) }, signal: AbortSignal.timeout(FETCH_MS) });
}
/** { allowed, reason } for a URL, reading (and caching per run) the site's robots.txt. */
export async function checkRobots(env, url, cache = new Map()) {
  const u = new URL(url);
  if (!cache.has(u.origin)) {
    let txt = "", status = 0;
    try {
      const r = await timedFetch(env, `${u.origin}/robots.txt`, { accept: "text/plain" });
      status = r.status;
      txt = r.ok ? await r.text() : "";
    } catch (e) { status = -1; }
    // 4xx = no robots file = allowed; 5xx / unreachable = treat as disallowed (RFC 9309 2.3.1.4).
    cache.set(u.origin, { txt, unreachable: status === -1 || status >= 500 });
  }
  const c = cache.get(u.origin);
  if (c.unreachable) return { allowed: false, reason: "robots.txt couldn't be read (site down?)" };
  return robotsAllows(c.txt, u.pathname + u.search) ? { allowed: true } : { allowed: false, reason: "robots.txt asks automated readers to stay out" };
}

// ---------------- text helpers ----------------
export function norm(s) {
  return String(s || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&amp;/g, "&").replace(/&/g, " and ").replace(/[’']/g, "").replace(/[^a-z0-9.$]+/g, " ").replace(/\s+/g, " ").trim();
}
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
export function decodeEntities(s) {
  return String(s || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
    return ENT[e.toLowerCase()] ?? m;
  });
}
export function htmlToText(html) {
  return decodeEntities(String(html || "")
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr|\/td|\/section|\/article)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[ \t\u00a0]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
}
const PRICE_RE = /\$?\s?(\d{1,3}(?:\.\d{1,2})?)(?![\d%])(?!\s?(?:oz|ounce|pc|pcs|piece|wings?|inch|in\b|lb|ml|%|abv))/i;
/** Finds `name` in normalized text and returns the first price-looking number within ~140 chars after it. */
export function findItemPrice(ntext, item) {
  const n = norm(item);
  if (!n) return { found: false };
  let at = ntext.indexOf(n);
  if (at < 0) return { found: false };
  const results = [], strong = [];
  while (at >= 0 && results.length < 3) {
    const tail = ntext.slice(at + n.length, at + n.length + 140);
    const m = tail.match(/(?:^|\s)(\$?)\s?(\d{1,3}(\.\d{1,2})?)(?=\s|$)/);
    if (m) {
      const before = tail.slice(0, m.index + m[0].length + 8);
      const unit = /\d\s?(oz|ounce|pc|pcs|piece|wings?|inch|lb|ml|abv)\b/.test(before.slice(m.index));
      if (!unit) { results.push(Number(m[2])); strong.push(!!(m[1] || m[3])); }
    }
    at = ntext.indexOf(n, at + n.length);
  }
  return { found: true, price: results.length ? results[0] : null, prices: results, strong };
}
export function textHasPrice(ntext, price) {
  if (price === null || price === undefined) return true;
  const p = Number(price);
  const forms = new Set([p.toFixed(2), String(p), p % 1 === 0 ? String(p) : p.toFixed(1)]);
  return [...forms].some((f) => new RegExp(`(^|[^0-9.])\\$?${f.replace(".", "\\.")}([^0-9]|$)`).test(ntext));
}

/** Compare stored items (for one source page) against the page text. */
export function diffMenu(stored, ntext, aiItems = []) {
  const changes = [];
  let found = 0;
  const missing = [];
  for (const s of stored) {
    const r = findItemPrice(ntext, s.item);
    if (!r.found) { missing.push(s); continue; }
    found++;
    const old = s.price === null || s.price === undefined ? null : Number(s.price);
    if (old !== null && r.prices.length && !r.prices.some((p) => Math.abs(p - old) < 0.005)) {
      // A bare number ("5 courses") only counts as a new price when it's close to the old one; "$5" or "5.50" always counts.
      const i = r.prices.findIndex((p, j) => (r.strong && r.strong[j]) || (p >= old * 0.5 && p <= old * 2));
      if (i >= 0) changes.push({ change_type: "price", item_id: s.id, item: s.item, category: s.category, size: s.size || "", old_price: old, new_price: r.prices[i] });
    }
  }
  const reliable = stored.length > 0 && found / stored.length >= 0.5;
  if (reliable) for (const s of missing) changes.push({ change_type: "removed", item_id: s.id, item: s.item, category: s.category, size: s.size || "", old_price: s.price ?? null, new_price: null });
  const known = stored.map((s) => norm(s.item));
  for (const a of aiItems) {
    const n = norm(a.item);
    if (!n || n.length < 3 || known.some((k) => k === n || k.includes(n) || n.includes(k))) continue;
    if (!ntext.includes(n) || !textHasPrice(ntext, a.price)) continue; // only what is really on the page
    known.push(n);
    changes.push({ change_type: "new", item_id: null, item: a.item.trim().slice(0, 120), category: MENU_CATS.includes(a.category) ? a.category : "food", size: String(a.size || "").slice(0, 40), old_price: null, new_price: a.price === null || a.price === undefined ? null : Number(a.price) });
  }
  return { changes, found, stored: stored.length, reliable };
}

export async function aiExtractMenu(env, text) {
  if (!env.AI || !text) return [];
  const chunks = [];
  for (let i = 0; i < text.length && chunks.length < 5; i += 9000) chunks.push(text.slice(i, i + 9000));
  const out = [];
  for (const chunk of chunks) {
    try {
      const r = await env.AI.run(AI_MODEL, {
        messages: [
          { role: "system", content: "You copy restaurant menu items out of text. Only list items that appear in the text, with the exact name as written and the price exactly as written (number only, no $). Never guess or invent. category is one of: food, beer, wine, cocktail, spirits, NA, special." },
          { role: "user", content: `Menu text:\n"""\n${chunk}\n"""\nReturn JSON {"items":[{"item":"","price":0,"size":"","category":"food"}]}. Use null for a missing price.` }
        ],
        response_format: { type: "json_schema", json_schema: { type: "object", properties: { items: { type: "array", items: { type: "object", properties: { item: { type: "string" }, price: { type: ["number", "null"] }, size: { type: "string" }, category: { type: "string" } }, required: ["item", "price"] } } }, required: ["items"] } },
        max_tokens: 3000, temperature: 0
      });
      let d = r?.response;
      if (typeof d === "string") { const m = d.match(/\{[\s\S]*\}/); d = m ? JSON.parse(m[0]) : null; }
      if (d?.items && Array.isArray(d.items)) out.push(...d.items.filter((x) => x && typeof x.item === "string"));
    } catch (e) { console.warn("menu extract failed", String(e && e.message || e).slice(0, 200)); }
  }
  return out;
}

async function aiToMarkdown(env, bytes, name, mime) {
  if (!env.AI || typeof env.AI.toMarkdown !== "function") return "";
  const res = await env.AI.toMarkdown([{ name, blob: new Blob([bytes], { type: mime }) }]);
  const r = Array.isArray(res) ? res[0] : res;
  return r && r.format !== "error" ? String(r.data || "") : "";
}

// ---------------- runs, flags ----------------
async function startRun(env, job, via, period) {
  try {
    const r = await env.DB.prepare("INSERT INTO automation_runs (job, period, via) VALUES (?, ?, ?)").bind(job, period || "", via).run();
    return r.meta.last_row_id;
  } catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) return null; // already ran this week
    throw e;
  }
}
async function finishRun(env, id, status, summary) {
  await env.DB.prepare("UPDATE automation_runs SET status = ?, summary = ?, finished_at = datetime('now') WHERE id = ?").bind(status, JSON.stringify(summary).slice(0, 20000), id).run();
}
export async function addFlag(env, { kind, ref, title, url, reason }) {
  const open = await env.DB.prepare("SELECT id FROM automation_flags WHERE kind = ? AND ref = ? AND url = ? AND resolved_at IS NULL").bind(kind, ref || "", url || "").first();
  if (open) await env.DB.prepare("UPDATE automation_flags SET reason = ?, title = ? WHERE id = ?").bind(reason, title, open.id).run();
  else await env.DB.prepare("INSERT INTO automation_flags (kind, ref, title, url, reason) VALUES (?, ?, ?, ?, ?)").bind(kind, ref || "", title, url || "", reason).run();
}

const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
export function pageKey(u) { try { const x = new URL(u); return `${x.origin}${x.pathname}`; } catch { return ""; } }

// ---------------- job: competitors ----------------
export async function runCompetitorCheck(env, { via = "cron", period = "" } = {}) {
  const runId = await startRun(env, "competitors", via, period);
  if (runId === null) return { skipped: "already-ran", period };
  const robots = new Map();
  const report = [];
  try {
    const comps = (await env.DB.prepare("SELECT id, name, website, menu_url FROM competitors ORDER BY sort_order, name").all()).results || [];
    for (const c of comps) {
      const own = hostOf(c.website);
      const items = (await env.DB.prepare("SELECT id, category, item, size, price, source_url FROM competitor_menu_items WHERE competitor_id = ?").bind(c.id).all()).results || [];
      const pages = new Map();
      for (const it of items) { const k = pageKey(it.source_url); if (k) { if (!pages.has(k)) pages.set(k, []); pages.get(k).push(it); } }
      const rep = { competitor: c.name, pages: [] };
      for (const [url, stored] of [...pages.entries()].slice(0, 8)) {
        const page = { url, stored: stored.length };
        rep.pages.push(page);
        const host = hostOf(url);
        if (!own || (host !== own && !host.endsWith(`.${own}`)) || PLATFORM_RE.test(host + ".")) {
          page.status = "not_own_site"; page.detail = "Not the restaurant's own website (platform pages are never read automatically).";
          await logCheck(env, runId, c.id, url, page); continue;
        }
        const rb = await checkRobots(env, url, robots);
        if (!rb.allowed) {
          page.status = "robots_blocked"; page.detail = rb.reason;
          await logCheck(env, runId, c.id, url, page);
          await addFlag(env, { kind: "competitor_menu", ref: c.id, title: `${c.name} menu`, url, reason: `Couldn't read automatically: ${rb.reason}.` });
          continue;
        }
        try {
          const res = await timedFetch(env, url);
          if (!res.ok) throw new Error(`the page answered ${res.status}`);
          const ct = (res.headers.get("content-type") || "").toLowerCase();
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (bytes.length > MAX_BYTES) throw new Error("the file is too large");
          let text = "", kind = "html";
          if (ct.includes("pdf") || /\.pdf$/i.test(url)) { kind = "pdf"; text = await aiToMarkdown(env, bytes, "menu.pdf", "application/pdf"); }
          else if (ct.startsWith("image/") || /\.(jpe?g|png|webp)$/i.test(url)) kind = "image";
          else text = htmlToText(new TextDecoder().decode(bytes));
          page.kind = kind;
          if (kind === "image") {
            page.status = "image"; page.detail = "Photo of a menu: the app can't read prices from photos reliably.";
            await logCheck(env, runId, c.id, url, page);
            await addFlag(env, { kind: "competitor_menu", ref: c.id, title: `${c.name} menu (photo)`, url, reason: "This menu is a photo. Please read it and send back any price changes or new items." });
            continue;
          }
          const ntext = norm(text);
          if (ntext.length < 200) {
            page.status = "no_items"; page.detail = kind === "pdf" ? "The PDF had no readable text (probably a scan)." : "The page had almost no text (built with scripts?).";
            await logCheck(env, runId, c.id, url, page);
            await addFlag(env, { kind: "competitor_menu", ref: c.id, title: `${c.name} menu`, url, reason: `${page.detail} Please read it and send back any changes.` });
            continue;
          }
          const ai = await aiExtractMenu(env, text);
          const d = diffMenu(stored, ntext, ai);
          page.found = d.found; page.ai_items = ai.length;
          const saved = await saveChanges(env, c.id, url, kind, d.changes);
          page.changes = saved;
          page.status = saved ? "changed" : "ok";
          page.detail = `${d.found} of ${d.stored} known items found on the page${d.reliable ? "" : " (too few to judge removals)"}; ${saved} new change${saved === 1 ? "" : "s"} to review.`;
          await logCheck(env, runId, c.id, url, page);
          if (kind === "pdf") await addFlag(env, { kind: "competitor_menu", ref: c.id, title: `${c.name} menu (PDF)`, url, reason: `PDF read with best effort (${d.found} of ${d.stored} known items matched). Please double-check the prices.` });
          else if (!d.reliable) await addFlag(env, { kind: "competitor_menu", ref: c.id, title: `${c.name} menu`, url, reason: `Only ${d.found} of ${d.stored} known items were found; the page may have changed layout.` });
        } catch (e) {
          page.status = "error"; page.detail = String(e && e.message || e).slice(0, 200);
          await logCheck(env, runId, c.id, url, page);
          await addFlag(env, { kind: "competitor_menu", ref: c.id, title: `${c.name} menu`, url, reason: `Couldn't load: ${page.detail}.` });
        }
      }
      report.push(rep);
    }
    await finishRun(env, runId, "done", { competitors: report });
    return { run_id: runId, competitors: report };
  } catch (e) {
    await finishRun(env, runId, "failed", { error: String(e && e.message || e), competitors: report });
    throw e;
  }
}
async function logCheck(env, runId, compId, url, p) {
  await env.DB.prepare("INSERT INTO competitor_checks (run_id, competitor_id, url, status, detail, items_found, items_stored) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(runId, compId, url, p.status, p.detail || "", p.found || 0, p.stored || 0).run();
}
async function saveChanges(env, compId, url, kind, changes) {
  let n = 0;
  for (const ch of changes) {
    const dup = await env.DB.prepare(
      "SELECT id FROM competitor_menu_changes WHERE competitor_id = ? AND change_type = ? AND lower(item) = lower(?) AND status = 'pending' AND ifnull(new_price, -1) = ifnull(?, -1)"
    ).bind(compId, ch.change_type, ch.item, ch.new_price).first();
    if (dup) continue;
    await env.DB.prepare(
      "INSERT INTO competitor_menu_changes (competitor_id, change_type, item_id, item, category, size, old_price, new_price, source_url, source_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(compId, ch.change_type, ch.item_id, ch.item, ch.category, ch.size || "", ch.old_price, ch.new_price, url, kind).run();
    n++;
  }
  return n;
}

// ---------------- job: local events ----------------
function tagVal(block, tag) {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
  if (!m) return "";
  return decodeEntities(m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1")).trim();
}
function to24(t) {
  const m = String(t || "").trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!m) return "";
  let h = Number(m[1]); if (m[3]) { h %= 12; if (/pm/i.test(m[3])) h += 12; }
  return `${String(h).padStart(2, "0")}:${m[2] || "00"}`;
}
/** RSS 2.0 (with Modern Events Calendar's mec:startDate / mec:startHour when present). */
export function parseRssEvents(xml) {
  const out = [];
  for (const m of String(xml || "").matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const b = m[1];
    const name = tagVal(b, "title");
    let date = tagVal(b, "mec:startDate"), time = to24(tagVal(b, "mec:startHour"));
    if (!date) {
      const pd = Date.parse(tagVal(b, "pubDate"));
      if (!Number.isFinite(pd)) continue;
      date = dateInTz(new Date(pd), TZ);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !name) continue;
    out.push({
      id: tagVal(b, "guid") || tagVal(b, "link") || `${name}|${date}`, name, start_date: date, start_time: time,
      end_date: tagVal(b, "mec:endDate"), location: tagVal(b, "mec:location") || "", url: tagVal(b, "link"),
      summary: htmlToText(tagVal(b, "description")).slice(0, 240)
    });
  }
  return out;
}
/** iCalendar VEVENTs (folded lines, TZID, UTC "Z" and all-day dates). */
export function parseIcsEvents(ics) {
  const lines = String(ics || "").replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const out = [];
  let cur = null;
  const unesc = (v) => v.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1").trim();
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") { cur = {}; continue; }
    if (line === "END:VEVENT") {
      if (cur && cur.name && cur.start_date) out.push({ id: cur.uid || `${cur.name}|${cur.start_date}`, name: cur.name, start_date: cur.start_date, start_time: cur.start_time || "", end_date: cur.end_date || "", location: cur.location || "", url: cur.url || "", summary: (cur.summary || "").slice(0, 240) });
      cur = null; continue;
    }
    if (!cur) continue;
    const i = line.indexOf(":"); if (i < 0) continue;
    const head = line.slice(0, i), val = line.slice(i + 1), name = head.split(";")[0].toUpperCase();
    if (name === "SUMMARY") cur.name = unesc(val);
    else if (name === "UID") cur.uid = val.trim();
    else if (name === "LOCATION") cur.location = unesc(val);
    else if (name === "URL") cur.url = val.trim();
    else if (name === "DESCRIPTION") cur.summary = unesc(val);
    else if (name === "DTSTART" || name === "DTEND") {
      const m = val.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})\d{2}(Z)?)?/);
      if (!m) continue;
      let date = `${m[1]}-${m[2]}-${m[3]}`, time = m[4] ? `${m[4]}:${m[5]}` : "";
      if (m[6]) { // UTC -> Detroit wall time
        const d = new Date(`${date}T${time}:00Z`);
        date = dateInTz(d, TZ);
        time = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
      }
      if (name === "DTSTART") { cur.start_date = date; cur.start_time = time; } else cur.end_date = date;
    }
  }
  return out;
}
async function hashStr(s) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return Array.from(d.slice(0, 10), (x) => x.toString(16).padStart(2, "0")).join("");
}

export async function runLocalEvents(env, { via = "cron", period = "", now = new Date() } = {}) {
  const runId = await startRun(env, "local_events", via, period);
  if (runId === null) return { skipped: "already-ran", period };
  const today = dateInTz(now, TZ), until = addDays(today, EVENT_DAYS);
  const robots = new Map();
  const report = [];
  try {
    const sources = (await env.DB.prepare("SELECT * FROM local_event_sources WHERE active = 1 ORDER BY town, name").all()).results || [];
    for (const s of sources) {
      const rep = { source: s.name, town: s.town, url: s.url };
      report.push(rep);
      try {
        const rb = await checkRobots(env, s.url, robots);
        if (!rb.allowed) throw Object.assign(new Error(rb.reason), { robots: true });
        const res = await timedFetch(env, s.url, { accept: s.kind === "ical" ? "text/calendar" : "application/rss+xml, application/xml, text/xml" });
        if (!res.ok) throw new Error(`the feed answered ${res.status}`);
        const body = await res.text();
        const all = s.kind === "ical" ? parseIcsEvents(body) : parseRssEvents(body);
        const ev = all.filter((e) => e.start_date >= today && e.start_date <= until);
        let added = 0;
        for (const e of ev) {
          const uid = `${s.id}:${await hashStr(`${e.id}|${e.start_date}`)}`;
          const r = await env.DB.prepare(
            "INSERT OR IGNORE INTO local_event_candidates (uid, source_id, town, name, start_date, start_time, end_date, location, url, summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
          ).bind(uid, s.id, s.town, e.name.slice(0, 200), e.start_date, e.start_time || "", e.end_date || "", (e.location || "").slice(0, 200), (e.url || s.page_url).slice(0, 500), e.summary || "").run();
          if (r.meta?.changes) added++;
        }
        Object.assign(rep, { status: "ok", in_feed: all.length, upcoming: ev.length, new_pending: added });
        await env.DB.prepare("UPDATE local_event_sources SET last_status = ?, last_count = ?, last_checked_at = ? WHERE id = ?").bind(`ok: ${ev.length} upcoming, ${added} new`, ev.length, nowIso(), s.id).run();
      } catch (e) {
        Object.assign(rep, { status: e.robots ? "robots_blocked" : "error", detail: String(e && e.message || e).slice(0, 200) });
        await env.DB.prepare("UPDATE local_event_sources SET last_status = ?, last_checked_at = ? WHERE id = ?").bind(`${rep.status}: ${rep.detail}`, nowIso(), s.id).run();
        await addFlag(env, { kind: "event_source", ref: s.id, title: `${s.name} events`, url: s.page_url || s.url, reason: `Couldn't read the feed (${rep.detail}). Please check the calendar page for ${s.town} events.` });
      }
    }
    await finishRun(env, runId, "done", { sources: report });
    return { run_id: runId, sources: report };
  } catch (e) {
    await finishRun(env, runId, "failed", { error: String(e && e.message || e), sources: report });
    throw e;
  }
}

// ---------------- summary: signups + rewards ----------------
export async function signupRewardSummary(db, { days = 7 } = {}) {
  const since = `-${days} days`;
  const signups = (await db.prepare("SELECT email, form, created_at FROM website_signups WHERE created_at >= datetime('now', ?) ORDER BY id DESC LIMIT 200").bind(since).all()).results || [];
  const total = (await db.prepare("SELECT COUNT(*) AS n FROM website_signups").first())?.n || 0;
  const ladder = (await db.prepare("SELECT points, name FROM reward_ladder WHERE redeemable = 1 ORDER BY points").all()).results || [];
  const guests = (await db.prepare("SELECT id, first_name, phone_digits, points FROM guest_accounts WHERE is_example = 0 AND points > 0 ORDER BY points DESC LIMIT 2000").all()).results || [];
  const close = [];
  for (const g of guests) {
    const next = ladder.find((r) => r.points > g.points);
    if (!next) continue;
    const gap = next.points - g.points;
    if (gap <= CLOSE_GAP) close.push({ first_name: g.first_name, phone_last4: String(g.phone_digits || "").slice(-4), points: g.points, next_reward: next.name, next_points: next.points, gap });
  }
  close.sort((a, b) => a.gap - b.gap || b.points - a.points);
  return { days, new_signups: signups, new_count: signups.length, total_signups: total, close_gap: CLOSE_GAP, close_to_reward: close.slice(0, 50) };
}

registerDigestSection({
  id: "website-signups", title: "Website signups",
  async build({ db }) {
    const s = await signupRewardSummary(db);
    if (!s.new_count) return null;
    const list = s.new_signups.slice(0, 25);
    return {
      id: "website-signups", title: `Website signups · ${s.new_count} new this week`,
      html: `<p style="margin:0 0 8px 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#e8e0cc;">${s.new_count} new, ${s.total_signups} in all.</p><ul style="margin:0;padding-left:18px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:22px;color:#e8e0cc;">${list.map((r) => `<li>${esc(r.email)}</li>`).join("")}</ul>`,
      text: `${s.new_count} new, ${s.total_signups} in all.\n${list.map((r) => `- ${r.email}`).join("\n")}`
    };
  }
});
registerDigestSection({
  id: "rewards-close", title: "Close to a reward",
  async build({ db }) {
    const s = await signupRewardSummary(db);
    if (!s.close_to_reward.length) return null;
    const rows = s.close_to_reward.slice(0, 25);
    return {
      id: "rewards-close", title: `Close to a reward · within ${s.close_gap} points`,
      html: `<ul style="margin:0;padding-left:18px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:22px;color:#e8e0cc;">${rows.map((r) => `<li>${esc(r.first_name)} (…${esc(r.phone_last4)}): ${r.points} pts, ${r.gap} to ${esc(r.next_reward)}</li>`).join("")}</ul>`,
      text: rows.map((r) => `- ${r.first_name} (…${r.phone_last4}): ${r.points} pts, ${r.gap} to ${r.next_reward}`).join("\n")
    };
  }
});

// ---------------- flag email ----------------
async function settingsMap(db) {
  const rows = (await db.prepare("SELECT key, value FROM settings WHERE key IN ('flag_email_enabled', 'flag_email_to')").all()).results || [];
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { enabled: (m.flag_email_enabled ?? "1") === "1", to: m.flag_email_to || "you@example.com" };
}
async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg)));
  return Array.from(sig.slice(0, 16), (x) => x.toString(16).padStart(2, "0")).join("");
}
export async function flagToken(env, flag) {
  if (!env.TOKEN_ENC_KEY) return null;
  return hmacHex(env.TOKEN_ENC_KEY, `flag:${flag.id}:${flag.created_at}`);
}

export async function buildFlagEmail(env, flags) {
  const base = String(env.APP_BASE_URL || "").replace(/\/$/, "");
  const parts = [];
  for (const f of flags) {
    const t = await flagToken(env, f);
    const post = t ? `${base}/api/public/automation/flags/${f.id}?t=${t}` : "(signed link unavailable: TOKEN_ENC_KEY isn't set)";
    const how = f.kind === "competitor_menu"
      ? `POST JSON {"items":[{"item":"Name as printed","price":12.5,"size":"","category":"food|beer|wine|cocktail|spirits|NA|special"}]} with only items whose price changed or that are new; or {"resolve":"note"} if nothing changed.`
      : `POST JSON {"events":[{"name":"","start_date":"YYYY-MM-DD","start_time":"HH:MM","location":"","url":""}]} with upcoming public events; or {"resolve":"note"} if there are none.`;
    parts.push({ f, post, how });
  }
  const subject = `GravCap back office: ${flags.length} item${flags.length === 1 ? "" : "s"} the app couldn't read`;
  const text = [
    "The GravCap back office couldn't read these on its own this week. For each one, open the link, read it, and send what you found to the item's result URL.",
    "Everything sent back goes into a pending list for Aaron or Michelle to approve. Only use the business's own public page; don't use Facebook, Instagram or ordering apps.",
    "",
    ...parts.flatMap(({ f, post, how }, i) => [`${i + 1}. ${f.title}`, `   Page: ${f.url}`, `   Why: ${f.reason}`, `   Result URL: ${post}`, `   ${how}`, ""])
  ].join("\n");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:21px;color:#111"><p>The GravCap back office couldn't read these on its own this week. For each one, open the page, read it, and send what you found to the item's result URL. Everything sent back goes into a pending list for Aaron or Michelle to approve. Only use the business's own public page; don't use Facebook, Instagram or ordering apps.</p><ol>${parts.map(({ f, post, how }) => `<li style="margin-bottom:12px"><b>${esc(f.title)}</b><br>Page: <a href="${esc(f.url)}">${esc(f.url)}</a><br>Why: ${esc(f.reason)}<br>Result URL: <code>${esc(post)}</code><br><small>${esc(how)}</small></li>`).join("")}</ol></div>`;
  return { subject, text, html };
}

export async function runFlagEmail(env, { via = "cron", period = "" } = {}) {
  const s = await settingsMap(env.DB);
  if (!s.enabled) return { skipped: "turned-off" };
  const flags = (await env.DB.prepare("SELECT * FROM automation_flags WHERE resolved_at IS NULL AND emailed_at IS NULL ORDER BY created_at, id LIMIT 40").all()).results || [];
  if (!flags.length) return { skipped: "nothing-flagged" };
  const digest = await getDigestSettings(env.DB);
  const ready = digestReadiness(env, digest);
  if (!ready.live) return { skipped: "email-not-set-up", reason: ready.reason, queued: flags.length };
  const runId = await startRun(env, "flag_email", via, period);
  if (runId === null) return { skipped: "already-ran", period };
  const mail = await buildFlagEmail(env, flags);
  try {
    const r = await sendViaBrevo(env, { email_from_name: digest.from_name, email_from: digest.from_email, email_reply_to: digest.reply_to }, { to: s.to, subject: mail.subject, html: mail.html, text: mail.text });
    const ids = flags.map((f) => f.id);
    await env.DB.prepare(`UPDATE automation_flags SET emailed_at = datetime('now') WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).run();
    await finishRun(env, runId, "done", { sent_to: s.to, flags: ids.length, id: r.id });
    return { sent_to: s.to, flags: ids.length };
  } catch (e) {
    await finishRun(env, runId, "failed", { error: String(e && e.message || e) });
    throw e;
  }
}

// ---------------- results sent back by the assistant (signed link) ----------------
export async function acceptFlagResult(env, flagId, token, body) {
  const f = await env.DB.prepare("SELECT * FROM automation_flags WHERE id = ?").bind(flagId).first();
  if (!f) throw new HttpError(404, "Not found.");
  const want = await flagToken(env, f);
  if (!want || token !== want) throw new HttpError(403, "That link isn't valid.");
  if (Date.parse(`${f.created_at.replace(" ", "T")}Z`) < Date.now() - FLAG_TOKEN_DAYS * 86400000) throw new HttpError(410, "That link has expired.");
  if (f.resolved_at) throw new HttpError(409, "Already handled.");
  let note = typeof body?.resolve === "string" ? body.resolve.slice(0, 300) : "";
  let queued = 0;
  if (f.kind === "competitor_menu" && Array.isArray(body?.items)) {
    const stored = (await env.DB.prepare("SELECT id, category, item, size, price FROM competitor_menu_items WHERE competitor_id = ?").bind(f.ref).all()).results || [];
    const changes = [];
    for (const x of body.items.slice(0, 200)) {
      const item = String(x?.item || "").trim().slice(0, 120);
      const price = x?.price === null || x?.price === undefined || x?.price === "" ? null : Number(x.price);
      if (!item || (price !== null && !(price >= 0 && price < 10000))) continue;
      const hit = stored.find((s) => norm(s.item) === norm(item));
      if (hit) { if (price !== null && Math.abs(Number(hit.price ?? -1) - price) >= 0.005) changes.push({ change_type: "price", item_id: hit.id, item: hit.item, category: hit.category, size: hit.size || "", old_price: hit.price, new_price: price }); }
      else changes.push({ change_type: "new", item_id: null, item, category: MENU_CATS.includes(x?.category) ? x.category : "food", size: String(x?.size || "").slice(0, 40), old_price: null, new_price: price });
    }
    queued = await saveChanges(env, f.ref, f.url, "bot", changes);
    note ||= `${queued} change${queued === 1 ? "" : "s"} sent back for review`;
  } else if (f.kind === "event_source" && Array.isArray(body?.events)) {
    const src = await env.DB.prepare("SELECT * FROM local_event_sources WHERE id = ?").bind(f.ref).first();
    for (const e of body.events.slice(0, 200)) {
      const name = String(e?.name || "").trim().slice(0, 200), date = String(e?.start_date || "");
      if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const uid = `bot:${f.ref}:${await hashStr(`${name}|${date}`)}`;
      const r = await env.DB.prepare("INSERT OR IGNORE INTO local_event_candidates (uid, source_id, town, name, start_date, start_time, location, url) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(uid, f.ref, src?.town || "", name, date, /^\d{2}:\d{2}$/.test(e?.start_time || "") ? e.start_time : "", String(e?.location || "").slice(0, 200), String(e?.url || f.url).slice(0, 500)).run();
      if (r.meta?.changes) queued++;
    }
    note ||= `${queued} event${queued === 1 ? "" : "s"} sent back for review`;
  } else if (!note) throw new HttpError(400, 'Send {"items":[...]}, {"events":[...]} or {"resolve":"note"}.');
  await env.DB.prepare("UPDATE automation_flags SET resolved_at = datetime('now'), resolved_note = ? WHERE id = ?").bind(`Assistant: ${note}`, f.id).run();
  return { ok: true, queued, note };
}

// ---------------- review actions ----------------
export async function decideMenuChange(env, user, id, action) {
  const ch = await env.DB.prepare("SELECT * FROM competitor_menu_changes WHERE id = ?").bind(id).first();
  if (!ch) throw new HttpError(404, "That change isn't on the list.");
  if (ch.status !== "pending") throw new HttpError(409, "Already reviewed.");
  const today = dateInTz(new Date(), TZ);
  if (action === "accept") {
    if (ch.change_type === "price" && ch.item_id) await env.DB.prepare("UPDATE competitor_menu_items SET price = ?, source_date = ? WHERE id = ?").bind(ch.new_price, today, ch.item_id).run();
    else if (ch.change_type === "removed" && ch.item_id) await env.DB.prepare("DELETE FROM competitor_menu_items WHERE id = ?").bind(ch.item_id).run();
    else if (ch.change_type === "new") {
      const last = await env.DB.prepare("SELECT MAX(sort_order) AS m FROM competitor_menu_items WHERE competitor_id = ?").bind(ch.competitor_id).first();
      await env.DB.prepare("INSERT INTO competitor_menu_items (competitor_id, category, item, size, price, source_url, source_date, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(ch.competitor_id, MENU_CATS.includes(ch.category) ? ch.category : "food", ch.item, ch.size || "", ch.new_price, ch.source_url, today, (last?.m || 0) + 1).run();
    }
  } else if (action !== "dismiss") throw new HttpError(400, "Accept or dismiss.");
  await env.DB.prepare("UPDATE competitor_menu_changes SET status = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?").bind(action === "accept" ? "accepted" : "dismissed", user.name || user.email || "", id).run();
  return { ok: true };
}

export function upcomingDateText(date, time) {
  const d = new Date(`${date}T12:00:00Z`);
  const day = d.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
  if (!time) return day;
  const [h, m] = time.split(":").map(Number);
  return `${day} at ${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h >= 12 ? "PM" : "AM"}`;
}
export async function decideLocalEvent(env, user, uid, action) {
  const e = await env.DB.prepare("SELECT * FROM local_event_candidates WHERE uid = ?").bind(uid).first();
  if (!e) throw new HttpError(404, "That event isn't on the list.");
  if (e.status !== "pending") throw new HttpError(409, "Already reviewed.");
  if (action === "approve") {
    const at = nowIso();
    await env.DB.prepare(
      "INSERT OR IGNORE INTO community_upcoming_events (url, name, category, venue, location, start_date, end_date, date_text, page_url, added_at, last_seen_at) VALUES (?, ?, 'Local', '', ?, ?, ?, ?, ?, ?, ?)"
    ).bind(e.url && /^https?:/.test(e.url) ? `${e.url}#${e.start_date}` : `local:${e.uid}`, e.name, [e.town, e.location].filter(Boolean).join(" · "), e.start_date, e.end_date || "", upcomingDateText(e.start_date, e.start_time), e.url || "", at, at).run();
  } else if (action !== "reject") throw new HttpError(400, "Approve or reject.");
  await env.DB.prepare("UPDATE local_event_candidates SET status = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE uid = ?").bind(action === "approve" ? "approved" : "rejected", user.name || user.email || "", uid).run();
  return { ok: true };
}

// ---------------- scheduled entry ----------------
export async function runScheduledAutomations(env, cron, now = new Date()) {
  const period = mondayOf(dateInTz(now, TZ));
  if (cron === CRON_WEEKLY) {
    const a = await runCompetitorCheck(env, { via: "cron", period }).catch((e) => ({ error: String(e && e.message || e) }));
    const b = await runLocalEvents(env, { via: "cron", period, now }).catch((e) => ({ error: String(e && e.message || e) }));
    return { competitors: a, local_events: b };
  }
  if (cron === CRON_FLAGS) return { flag_email: await runFlagEmail(env, { via: "cron", period }) };
  return null;
}

// ---------------- routes ----------------
function owner(user) { if (!isOwner(user)) throw new HttpError(403, "Owners only.", "owner_only"); }

export function registerAutomationRoutes(route) {
  route("GET", "/api/automation/overview", "admin", async ({ env, user }) => {
    owner(user);
    const db = env.DB;
    const runs = (await db.prepare("SELECT id, job, period, via, status, summary, started_at, finished_at FROM automation_runs ORDER BY id DESC LIMIT 12").all()).results || [];
    const flags = (await db.prepare("SELECT id, kind, ref, title, url, reason, created_at, emailed_at FROM automation_flags WHERE resolved_at IS NULL ORDER BY id DESC LIMIT 100").all()).results || [];
    const sources = (await db.prepare("SELECT id, town, name, kind, url, active, last_status, last_count, last_checked_at FROM local_event_sources ORDER BY town, name").all()).results || [];
    const pendingMenu = (await db.prepare("SELECT COUNT(*) AS n FROM competitor_menu_changes WHERE status = 'pending'").first())?.n || 0;
    const pendingEvents = (await db.prepare("SELECT COUNT(*) AS n FROM local_event_candidates WHERE status = 'pending'").first())?.n || 0;
    const s = await settingsMap(db);
    const ready = digestReadiness(env, await getDigestSettings(db));
    return json({
      runs: runs.map((r) => ({ ...r, summary: (() => { try { return JSON.parse(r.summary); } catch { return {}; } })() })),
      flags, sources, pending: { menu_changes: pendingMenu, local_events: pendingEvents },
      flag_email: { enabled: s.enabled, to: s.to, ready: ready.live, reason: ready.reason },
      summary: await signupRewardSummary(db),
      schedule: { weekly: "Mondays 6 AM (competitor menus, local events)", flag_email: "Mondays 9 AM", digest: "Mondays 8 AM (weekly digest)" }
    });
  });
  route("POST", "/api/automation/run/:job", "admin", async ({ env, user, params, request }) => {
    owner(user);
    let r;
    if (params.job === "competitors") r = await runCompetitorCheck(env, { via: "manual" });
    else if (params.job === "local_events") r = await runLocalEvents(env, { via: "manual" });
    else if (params.job === "flag_email") r = await runFlagEmail(env, { via: "manual" });
    else throw new HttpError(404, "Unknown job.");
    await writeAudit(env.DB, { actor: user, action: "automation_run", detail: params.job, ip: clientIp(request) }).catch(() => {});
    return json(r);
  });
  route("PUT", "/api/automation/settings", "admin", async ({ env, user, request }) => {
    owner(user);
    const b = await readJson(request, 2_000);
    if (typeof b.flag_email_enabled !== "boolean") throw new HttpError(400, "Send flag_email_enabled true or false.");
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('flag_email_enabled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(b.flag_email_enabled ? "1" : "0").run();
    await writeAudit(env.DB, { actor: user, action: "automation_settings", detail: `flag email ${b.flag_email_enabled ? "on" : "off"}`, ip: clientIp(request) }).catch(() => {});
    return json({ ok: true, flag_email_enabled: b.flag_email_enabled });
  });
  route("POST", "/api/automation/flags/:id/resolve", "admin", async ({ env, user, params, request }) => {
    owner(user);
    const b = await readJson(request, 2_000).catch(() => ({}));
    await env.DB.prepare("UPDATE automation_flags SET resolved_at = datetime('now'), resolved_note = ? WHERE id = ? AND resolved_at IS NULL").bind(`${user.name}: ${String(b.note || "done").slice(0, 300)}`, Number(params.id)).run();
    return json({ ok: true });
  });
  route("GET", "/api/automation/menu-changes", "admin", async ({ env }) => {
    const rows = (await env.DB.prepare(
      "SELECT ch.*, c.name AS competitor FROM competitor_menu_changes ch JOIN competitors c ON c.id = ch.competitor_id WHERE ch.status = 'pending' ORDER BY c.sort_order, ch.change_type, ch.item LIMIT 500"
    ).all()).results || [];
    return json({ changes: rows });
  });
  route("POST", "/api/automation/menu-changes/:id", "admin", async ({ env, user, params, request }) => {
    owner(user);
    const b = await readJson(request, 1_000);
    return json(await decideMenuChange(env, user, Number(params.id), b.action));
  });
  route("GET", "/api/automation/local-events", "admin", async ({ env }) => {
    const rows = (await env.DB.prepare("SELECT * FROM local_event_candidates WHERE status = 'pending' ORDER BY start_date, start_time, name LIMIT 500").all()).results || [];
    return json({ events: rows });
  });
  route("POST", "/api/automation/local-events/:uid", "admin", async ({ env, user, params, request }) => {
    owner(user);
    const b = await readJson(request, 1_000);
    return json(await decideLocalEvent(env, user, params.uid, b.action));
  });
  // The assistant sends back what it read from a flagged page (signed link from the weekly email; no login).
  route("POST", "/api/public/automation/flags/:id", null, async ({ env, params, url, request }) => {
    const id = Number(params.id);
    if (!Number.isInteger(id)) throw new HttpError(404, "Not found.");
    return json(await acceptFlagResult(env, id, url.searchParams.get("t") || "", await readJson(request, 100_000)));
  });
}
