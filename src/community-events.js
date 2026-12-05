// Recurring Events planning calendar (owners and managers). Recurring GravCap, Downtown Oxford
// and competitor events (2+ different years), plus upcoming Facebook dates and competitor performers.
import { json, HttpError, readJson } from "./lib/http.js";
import { writeAudit, clientIp } from "./lib/auth.js";

const NOSTORE = { "cache-control": "no-store" };
const MAX_NOTES = 4000;
const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };

export function shapeEvent(r) {
  return {
    id: r.id, name: r.name, event_type: r.event_type, category_id: r.category_id, source: r.source, venue: r.venue || "", pattern: r.pattern || "annual", active_recent: r.active_recent ? 1 : 0, kind: r.kind, timing: r.timing,
    years: parse(r.years, []), occurrences: r.occurrences, windows: parse(r.windows, []),
    rule: parse(r.rule, null), rule_note: r.rule_note, dates: parse(r.dates, {}), variants: parse(r.variants, []),
    fb_url: r.fb_url, fb_url_date: r.fb_url_date,
    notes: r.notes, notes_by: r.notes_by, notes_updated_at: r.notes_updated_at,
    added_at: r.added_at || ""
  };
}

export function shapeUpcoming(r) {
  return {
    url: r.url, name: r.name, category: r.category, venue: r.venue || "", location: r.location || "",
    start_date: r.start_date || "", end_date: r.end_date || "", date_text: r.date_text || "",
    page_url: r.page_url || "", added_at: r.added_at || "", last_seen_at: r.last_seen_at || ""
  };
}

export function shapeBand(r) {
  return {
    id: r.id, name: r.name, venues: parse(r.venues, []), play_count: r.play_count || 0, venue_count: r.venue_count || 0,
    last_date: r.last_date || "", dates: parse(r.dates, []), variants: parse(r.variants, []),
    website: r.website || "", email: r.email || "", phone: r.phone || "", facebook_url: r.facebook_url || "",
    page_url: r.page_url || "", added_at: r.added_at || "", performer_type: r.performer_type || "Other"
  };
}

export function registerCommunityEventRoutes(route) {
  route("GET", "/api/community-events", "admin", async ({ env }) => {
    const rows = (await env.DB.prepare("SELECT * FROM community_events ORDER BY datetime(added_at) DESC, sort_order, name").all()).results || [];
    const cats = (await env.DB.prepare("SELECT id, name, color FROM community_event_categories ORDER BY sort_order, name").all()).results || [];
    const upcoming = (await env.DB.prepare("SELECT * FROM community_upcoming_events ORDER BY datetime(added_at) DESC, start_date, name").all()).results || [];
    const bands = (await env.DB.prepare("SELECT * FROM community_competitor_bands").all()).results || [];
    return json({ categories: cats, events: rows.map(shapeEvent), upcoming: upcoming.map(shapeUpcoming), bands: bands.map(shapeBand) }, 200, NOSTORE);
  });
  route("PUT", "/api/community-events/:id/notes", "admin", async ({ env, user, params, request }) => {
    if (!/^[a-z0-9-]{1,80}$/.test(params.id)) throw new HttpError(404, "Not found.");
    const b = await readJson(request, 20_000);
    if (typeof b.notes !== "string") throw new HttpError(400, "Notes must be text.");
    const notes = b.notes.replace(/\r\n/g, "\n").trim();
    if (notes.length > MAX_NOTES) throw new HttpError(400, `Notes can be up to ${MAX_NOTES} characters.`);
    const at = new Date().toISOString();
    const by = user.name || user.email || "";
    const r = await env.DB.prepare("UPDATE community_events SET notes = ?, notes_by = ?, notes_updated_at = ? WHERE id = ?").bind(notes, by, at, params.id).run();
    if (!r.meta?.changes) throw new HttpError(404, "That event isn't on the calendar.");
    await writeAudit(env.DB, { actor: user, action: "community_event_notes", detail: params.id, ip: clientIp(request) }).catch(() => {});
    return json({ ok: true, id: params.id, notes, notes_by: by, notes_updated_at: at }, 200, NOSTORE);
  });
}
