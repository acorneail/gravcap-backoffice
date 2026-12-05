// Signups from the public GravCap marketing site (POST /api/lead on gravcap-site, forwarded here).
//   Public:  POST /api/public/website/signup   (honeypot, email check, rate limited)
//   Owners:  GET /api/website/signups, GET /api/website/signups/count, DELETE /api/website/signups/:id
// No email goes out. Owners see the list at /website-signups.html.
import { HttpError, json, readJson } from "./lib/http.js";
import { clientIp, writeAudit } from "./lib/auth.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const clip = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export function cleanSignup(b) {
  const email = clip(b?.email, 200).toLowerCase();
  if (!email) throw new HttpError(400, "Enter your email.");
  if (!EMAIL.test(email)) throw new HttpError(400, "That email address doesn't look right.");
  const form = clip(b?.form || b?.page, 40) || "newsletter";
  return {
    form,
    email,
    source: "website",
    utm_source: clip(b?.utm_source, 80),
    utm_medium: clip(b?.utm_medium, 80),
    utm_campaign: clip(b?.utm_campaign, 80),
    referrer: clip(b?.referrer, 300),
    page: clip(b?.page, 40)
  };
}

async function rateHit(env, bucket, limit, minutes, msg) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM event_rate WHERE bucket = ? AND at > datetime('now', ?)").bind(bucket, `-${minutes} minutes`).first();
  if ((r?.n || 0) >= limit) throw new HttpError(429, msg);
  await env.DB.prepare("INSERT INTO event_rate (bucket) VALUES (?)").bind(bucket).run();
}

export async function submitSignup(env, request, b) {
  if (b?.company) return { ok: true }; // honeypot: look successful, save nothing
  const v = cleanSignup(b);
  await rateHit(env, `web:${clientIp(request)}`, 5, 60, "That's a lot of signups from one connection. Please try again later.");
  await rateHit(env, "web:all", 200, 24 * 60, "We're getting a lot of signups right now. Please try again later.");
  await env.DB.prepare(
    `INSERT INTO website_signups (form, email, source, utm_source, utm_medium, utm_campaign, referrer, page) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(v.form, v.email, v.source, v.utm_source, v.utm_medium, v.utm_campaign, v.referrer, v.page).run();
  return { ok: true };
}

export function registerWebsiteSignupRoutes(route) {
  route("POST", "/api/public/website/signup", null, async ({ env, request }) => json(await submitSignup(env, request, await readJson(request, 4000)), 201));

  route("GET", "/api/website/signups/count", "admin", async ({ env }) => json({ n: (await env.DB.prepare("SELECT COUNT(*) AS n FROM website_signups").first())?.n || 0 }));
  route("GET", "/api/website/signups", "admin", async ({ env }) => {
    const rows = (await env.DB.prepare(
      `SELECT id, created_at, form, email, source, utm_source, utm_medium, utm_campaign, referrer, page
         FROM website_signups ORDER BY id DESC LIMIT 500`
    ).all()).results;
    return json({ signups: rows });
  });
  route("DELETE", "/api/website/signups/:id", "admin", async ({ env, params, user, request }) => {
    const id = Number(params.id);
    const r = Number.isInteger(id) ? await env.DB.prepare("DELETE FROM website_signups WHERE id = ?").bind(id).run() : { meta: { changes: 0 } };
    if (!r.meta.changes) throw new HttpError(404, "Signup not found.");
    await writeAudit(env.DB, { actor: user, action: "website_signup_deleted", detail: `Deleted website signup #${id}`, ip: clientIp(request) }).catch(() => {});
    return json({ ok: true });
  });
}
