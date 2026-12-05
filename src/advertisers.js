// "Advertise on our TVs": local businesses (plumbers, contractors, salons...) scan the QR code on the trivia TVs' break ad,
// read the public /advertise page and send the contact form. Inquiries are saved here (table advertiser_inquiries) and worked
// by owners on /advertiser-inquiries.html: status new / contacted / won / lost, plus notes.
//   Public:  POST /api/public/advertise/inquiry   (honeypot, consent, rate limited)
//   Owners:  GET /api/advertisers/inquiries, GET /api/advertisers/new-count, PUT/DELETE /api/advertisers/inquiries/:id
// No email goes out (emails stay off until the domain is owned): owners see new inquiries in the back office menu badge.
import { HttpError, json, readJson } from "./lib/http.js";
import { clientIp, writeAudit } from "./lib/auth.js";
import { phoneParts } from "./pos-guests.js";

export const STATUSES = ["new", "contacted", "won", "lost"];
export const CONTACT_METHODS = ["phone", "text", "email"];
const line = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Check and clean the public form. Throws friendly 400s. */
export function cleanInquiry(b) {
  const name = line(b?.name, 80), business = line(b?.business, 100);
  if (!name) throw new HttpError(400, "Enter your name.");
  if (!business) throw new HttpError(400, "Enter your business name.");
  const business_type = line(b?.business_type, 60);
  if (!business_type) throw new HttpError(400, "Tell us what kind of business it is (plumber, salon, shop...).");
  const preferred_contact = CONTACT_METHODS.includes(b?.preferred_contact) ? b.preferred_contact : "phone";
  const rawPhone = line(b?.phone, 30), email = line(b?.email, 120).toLowerCase();
  let phone = "";
  if (rawPhone) { const p = phoneParts(rawPhone); if (!p.e164) throw new HttpError(400, "Enter a 10-digit phone number, or leave it empty."); phone = p.e164; }
  if (email && !EMAIL.test(email)) throw new HttpError(400, "That email address doesn't look right.");
  if (preferred_contact === "email" ? !email : !phone) throw new HttpError(400, preferred_contact === "email" ? "Add your email so we can reach you that way." : "Add your phone number so we can reach you that way.");
  if (!phone && !email) throw new HttpError(400, "Add a phone number or an email.");
  if (!b?.consent) throw new HttpError(400, "Tick the box so we know it's OK to contact you.");
  const message = String(b?.message ?? "").replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, 1000);
  return { name, business, business_type, phone, email, preferred_contact, message };
}

async function rateHit(env, bucket, limit, minutes, msg) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM event_rate WHERE bucket = ? AND at > datetime('now', ?)").bind(bucket, `-${minutes} minutes`).first();
  if ((r?.n || 0) >= limit) throw new HttpError(429, msg);
  await env.DB.prepare("INSERT INTO event_rate (bucket) VALUES (?)").bind(bucket).run();
}

export async function submitInquiry(env, request, b) {
  if (b?.website) return { ok: true }; // honeypot field a person never fills: look successful, save nothing
  const v = cleanInquiry(b);
  await rateHit(env, `adv:${clientIp(request)}`, 3, 60, "That's a lot of messages from one connection. Please try again later or call us.");
  await rateHit(env, "adv:all", 60, 24 * 60, "We're getting a lot of messages right now. Please try again tomorrow or call us.");
  const r = await env.DB.prepare(
    `INSERT INTO advertiser_inquiries (name, business, business_type, phone, email, preferred_contact, message, consent_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  ).bind(v.name, v.business, v.business_type, v.phone, v.email, v.preferred_contact, v.message).run();
  await writeAudit(env.DB, { actor: null, action: "advertiser_inquiry", detail: `New advertiser inquiry #${r.meta.last_row_id} (${v.business_type})`, ip: clientIp(request) }).catch(() => {});
  return { ok: true };
}

async function counts(db) {
  const out = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of (await db.prepare("SELECT status, COUNT(*) AS n FROM advertiser_inquiries GROUP BY status").all()).results) out[r.status] = r.n;
  return out;
}

export function registerAdvertiserRoutes(route) {
  route("POST", "/api/public/advertise/inquiry", null, async ({ env, request }) => json(await submitInquiry(env, request, await readJson(request, 8000)), 201));

  route("GET", "/api/advertisers/new-count", "admin", async ({ env }) => json({ new: (await counts(env.DB)).new }));
  route("GET", "/api/advertisers/inquiries", "admin", async ({ env, url }) => {
    const st = url.searchParams.get("status");
    const rows = (await env.DB.prepare(
      `SELECT id, created_at, name, business, business_type, phone, email, preferred_contact, message, status, notes, updated_at, updated_by
         FROM advertiser_inquiries ${STATUSES.includes(st) ? "WHERE status = ?" : ""} ORDER BY CASE status WHEN 'new' THEN 0 ELSE 1 END, id DESC LIMIT 300`
    ).bind(...(STATUSES.includes(st) ? [st] : [])).all()).results;
    return json({ inquiries: rows, counts: await counts(env.DB) });
  });
  route("PUT", "/api/advertisers/inquiries/:id", "admin", async ({ env, request, params, user }) => {
    const id = Number(params.id); const b = await readJson(request, 8000);
    const cur = Number.isInteger(id) ? await env.DB.prepare("SELECT id FROM advertiser_inquiries WHERE id = ?").bind(id).first() : null;
    if (!cur) throw new HttpError(404, "Inquiry not found.");
    if (!STATUSES.includes(b.status)) throw new HttpError(400, "Pick a status: new, contacted, won or lost.");
    const notes = String(b.notes ?? "").replace(/\r/g, "").trim().slice(0, 2000);
    await env.DB.prepare("UPDATE advertiser_inquiries SET status = ?, notes = ?, updated_at = datetime('now'), updated_by = ? WHERE id = ?").bind(b.status, notes, user?.name || user?.email || "", id).run();
    return json({ ok: true, counts: await counts(env.DB) });
  });
  route("DELETE", "/api/advertisers/inquiries/:id", "admin", async ({ env, params, user, request }) => {
    const id = Number(params.id);
    const r = Number.isInteger(id) ? await env.DB.prepare("DELETE FROM advertiser_inquiries WHERE id = ?").bind(id).run() : { meta: { changes: 0 } };
    if (!r.meta.changes) throw new HttpError(404, "Inquiry not found.");
    await writeAudit(env.DB, { actor: user, action: "advertiser_inquiry_deleted", detail: `Deleted advertiser inquiry #${id}`, ip: clientIp(request) }).catch(() => {});
    return json({ ok: true, counts: await counts(env.DB) });
  });
}
