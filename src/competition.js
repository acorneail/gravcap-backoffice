// Competition (owners and managers): nearby competitors, their public menus and prices (food and drinks, with the
// source and the date it was pulled), a link to each one's recurring and upcoming events already on the
// Recurring Events calendar, and overview analytics (including GravCap vs competitor prices when a real Square catalog is present).
import { json, HttpError, readJson } from "./lib/http.js";
import { shapeEvent, shapeUpcoming } from "./community-events.js";
import {
  shapeMenuItem, flagSource,
  readOurMenu, applyMatchOverrides, marketRows, marketSummary, applyItemFilters, applyEventFilters, buildCharts,
  chartColor, nextChartColor, GRAVCAP_ID, GRAVCAP_COLOR, GRAVCAP_NAME
} from "./competition-analytics.js";
import { extractMenu, normalizeExtractedItems, uniqueCompetitorId, MENU_CATS, slugId } from "./competition-extract.js";

export { DRINK_CATS } from "./competition-analytics.js";
export { countsFor, groupByCategory } from "./competition-helpers.js";
import { countsFor, groupByCategory, itemSubcategory } from "./competition-helpers.js";

const NOSTORE = { "cache-control": "no-store" };

export function shapeItem(r) {
  const flags = flagSource(r.source_url, r.source_date, r.description);
  return {
    id: r.id, category: r.category, item: r.item, description: r.description || "", size: r.size || "",
    price: r.price === null || r.price === undefined ? null : Number(r.price),
    source_url: r.source_url || "", source_date: r.source_date || "",
    third_party: flags.third_party, stale: flags.stale,
    subcategory: itemSubcategory({ item: r.item, description: r.description || "", size: r.size || "", category: r.category }, r.category)
  };
}

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Detroit" });

function slimRecurring(e, competitor_id, competitor_name) {
  return { id: e.id, name: e.name, event_type: e.event_type, pattern: e.pattern, timing: e.timing, years: e.years, active_recent: e.active_recent, fb_url: e.fb_url, venue: e.venue, rule: e.rule, dates: e.dates, competitor_id, competitor_name };
}

async function loadOverview(env) {
  const comps = (await env.DB.prepare("SELECT * FROM competitors ORDER BY sort_order, name").all()).results || [];
  const items = ((await env.DB.prepare("SELECT * FROM competitor_menu_items ORDER BY competitor_id, sort_order, id").all()).results || []).map(shapeMenuItem);
  const recRows = (await env.DB.prepare("SELECT * FROM community_events WHERE venue <> '' ORDER BY sort_order, name").all()).results || [];
  const upRows = (await env.DB.prepare("SELECT * FROM community_upcoming_events WHERE venue <> '' AND start_date >= ? ORDER BY start_date, name").bind(today()).all()).results || [];
  const byVenue = Object.fromEntries(comps.map((c) => [c.event_venue, c]));
  const recurring = recRows.filter((r) => byVenue[r.venue]).map((r) => slimRecurring(shapeEvent(r), byVenue[r.venue].id, byVenue[r.venue].name));
  const upcoming = upRows.filter((r) => byVenue[r.venue]).map((r) => ({ ...shapeUpcoming(r), competitor_id: byVenue[r.venue].id, competitor_name: byVenue[r.venue].name }));
  const recBy = {}, upBy = {};
  for (const e of recurring) recBy[e.competitor_id] = (recBy[e.competitor_id] || 0) + 1;
  for (const e of upcoming) upBy[e.competitor_id] = (upBy[e.competitor_id] || 0) + 1;
  const competitors = comps.map((c) => {
    const its = items.filter((i) => i.competitor_id === c.id);
    return {
      id: c.id, name: c.name, kind: c.kind, address: c.address, phone: c.phone, website: c.website, notes: c.notes, pulled_at: c.pulled_at, event_venue: c.event_venue,
      color: chartColor(c.id, c.chart_color),
      counts: countsFor(its, recBy[c.id] || 0, upBy[c.id] || 0)
    };
  });
  return { competitors, items, recurring, upcoming };
}


const GRAVCAP_VENUE = "GravCap Brewstillery";

function slimGravcap(e, upcoming = false) {
  const base = upcoming ? e : slimRecurring(e, GRAVCAP_ID, GRAVCAP_NAME);
  return upcoming ? { ...e, competitor_id: GRAVCAP_ID, competitor_name: GRAVCAP_NAME } : base;
}

async function loadGravcapEvents(env, recRows, upRows) {
  const rec = (recRows || []).filter((r) => r.venue === GRAVCAP_VENUE).map((r) => slimRecurring(shapeEvent(r), GRAVCAP_ID, GRAVCAP_NAME));
  const up = (upRows || []).filter((r) => r.venue === GRAVCAP_VENUE).map((r) => ({ ...shapeUpcoming(r), competitor_id: GRAVCAP_ID, competitor_name: GRAVCAP_NAME }));
  return { recurring: rec, upcoming: up };
}


async function readExtractBody(request) {
  const ctype = request.headers.get("content-type") || "";
  if (ctype.includes("multipart/form-data")) {
    const fd = await request.formData();
    const file = fd.get("photo") || fd.get("file");
    return {
      text: String(fd.get("text") || ""),
      competitor_id: String(fd.get("competitor_id") || "").trim(),
      competitor: {
        name: String(fd.get("name") || "").trim(),
        kind: String(fd.get("kind") || "").trim(),
        address: String(fd.get("address") || "").trim(),
        phone: String(fd.get("phone") || "").trim(),
        website: String(fd.get("website") || "").trim(),
        notes: String(fd.get("notes") || "").trim(),
        event_venue: String(fd.get("event_venue") || "").trim()
      },
      file: file && typeof file === "object" ? file : null
    };
  }
  const b = await readJson(request, 120000);
  return { text: String(b.text || ""), competitor_id: String(b.competitor_id || "").trim(), competitor: b.competitor || {}, file: null };
}

export function registerCompetitionRoutes(route) {
  route("GET", "/api/competition", "admin", async ({ env }) => {
    const { competitors } = await loadOverview(env);
    return json({ competitors }, 200, NOSTORE);
  });

  route("GET", "/api/competition/analytics", "admin", async ({ env, request }) => {
    const url = new URL(request.url);
    const csv = (k) => (url.searchParams.get(k) || "").split(",").map((s) => s.trim()).filter(Boolean);
    const num = (k) => { const v = url.searchParams.get(k); return v === null || v === "" ? null : Number(v); };
    const filters = {
      competitors: csv("competitor"),
      categories: csv("category"),
      price_min: num("price_min"),
      price_max: num("price_max"),
      event_types: csv("event_type"),
      weekdays: csv("weekday").map(Number).filter((n) => n >= 0 && n <= 6),
      date_from: url.searchParams.get("date_from") || "",
      date_to: url.searchParams.get("date_to") || ""
    };
    const { competitors, items, recurring, upcoming } = await loadOverview(env);
    const recAll = (await env.DB.prepare("SELECT * FROM community_events WHERE venue = ? ORDER BY sort_order, name").bind(GRAVCAP_VENUE).all()).results || [];
    const upAll = (await env.DB.prepare("SELECT * FROM community_upcoming_events WHERE venue = ? AND start_date >= ? ORDER BY start_date, name").bind(GRAVCAP_VENUE, today()).all()).results || [];
    const gcEvents = await loadGravcapEvents(env, recAll, upAll);
    const fItems = applyItemFilters(items, filters);
    const fRec = applyEventFilters(recurring, filters);
    const fUp = applyEventFilters(upcoming, filters, { upcoming: true });
    const pos = await env.DB.prepare("SELECT source, fetched_at, json FROM pos_menu WHERE id = 1").first();
    const our_menu = readOurMenu(pos);
    const overrides = (await env.DB.prepare("SELECT our_item_id, competitor_item_id, status FROM competition_price_matches").all()).results || [];
    const vs = our_menu.available
      ? (() => {
          const paired = applyMatchOverrides(our_menu.items, fItems, overrides);
          const rows = marketRows(paired);
          return { rows: rows.map((r) => ({
            our: r.ours, n: r.n, avg: r.avg, min: r.min, max: r.max, diff: r.diff, pct: r.pct, flags: r.flags,
            matches: r.matches.map((m) => ({ id: m.item.id, competitor_id: m.item.competitor_id, item: m.item.item, size: m.item.size, price: m.item.price, category: m.item.category, score: m.score, status: m.status, third_party: m.item.third_party, stale: m.item.stale, source_date: m.item.source_date }))
          })), summary: marketSummary(rows) };
        })()
      : { rows: [], summary: null };
    return json({
      filters,
      competitors,
      charts: buildCharts(
        fItems, fRec, fUp,
        competitors.filter((c) => !filters.competitors.length || filters.competitors.includes(c.id)),
        {
          ourMenu: our_menu,
          gravcapRecurring: applyEventFilters(gcEvents.recurring, { ...filters, competitors: [] }),
          gravcapUpcoming: applyEventFilters(gcEvents.upcoming, { ...filters, competitors: [] }, { upcoming: true })
        }
      ),
      recurring_events: fRec,
      upcoming_events: fUp,
      our_menu: { available: our_menu.available, source: our_menu.source, fetched_at: our_menu.fetched_at, reason: our_menu.reason, item_count: our_menu.items.length },
      vs
    }, 200, NOSTORE);
  });

  route("PUT", "/api/competition/matches", "admin", async ({ env, user, request }) => {
    const b = await readJson(request, 4000);
    const our = String(b.our_item_id || "").trim();
    const cid = Number(b.competitor_item_id);
    const status = b.status;
    if (!our || our.length > 80) throw new HttpError(400, "Missing our item.");
    if (!Number.isInteger(cid) || cid < 1) throw new HttpError(400, "Missing competitor item.");
    if (status !== "confirmed" && status !== "rejected") throw new HttpError(400, "Status must be confirmed or rejected.");
    const item = await env.DB.prepare("SELECT id FROM competitor_menu_items WHERE id = ?").bind(cid).first();
    if (!item) throw new HttpError(404, "That competitor item isn't on the list.");
    const who = user.name || user.email || "";
    await env.DB.prepare(
      `INSERT INTO competition_price_matches (our_item_id, competitor_item_id, status, updated_at, updated_by)
       VALUES (?, ?, ?, datetime('now'), ?)
       ON CONFLICT(our_item_id, competitor_item_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
    ).bind(our, cid, status, who).run();
    return json({ ok: true, our_item_id: our, competitor_item_id: cid, status }, 200, NOSTORE);
  });


  route("POST", "/api/competition/extract", "admin", async ({ env, request }) => {
    const { text, competitor_id, competitor, file } = await readExtractBody(request);
    let bytes = null, mime = "", filename = "";
    if (file && typeof file === "object" && typeof file.arrayBuffer === "function") {
      const buf = await file.arrayBuffer();
      if (buf.byteLength > 8 * 1024 * 1024) throw new HttpError(400, "That file is over 8 MB. Try a tighter crop or paste the text.");
      const type = String(file.type || "");
      if (type && !/^image\//.test(type) && type !== "application/pdf") throw new HttpError(400, "Please upload a photo or a PDF of the menu.");
      bytes = buf;
      mime = type || "application/octet-stream";
      filename = String(file.name || "menu");
    }
    const trimmed = String(text || "").trim();
    if (!bytes && trimmed.length < 8) throw new HttpError(400, "Paste the menu text or attach a photo.");
    if (trimmed.length > 100000) throw new HttpError(400, "That text is too long. Paste one section at a time.");
    const { items, via } = await extractMenu(env, { text: trimmed, bytes, mime, filename });
    if (!items.length) throw new HttpError(422, "Couldn't read any items. Try a clearer photo or paste the list.");
    let target = null;
    if (competitor_id && competitor_id !== "__new") {
      const c = await env.DB.prepare("SELECT * FROM competitors WHERE id = ?").bind(competitor_id).first();
      if (!c) throw new HttpError(404, "That competitor isn't on the list.");
      target = { id: c.id, name: c.name, kind: c.kind, existing: true };
    } else if (competitor && competitor.name) {
      const name = String(competitor.name).trim().slice(0, 80);
      if (name.length < 2) throw new HttpError(400, "Enter the competitor's name.");
      target = { id: slugId(name), name, kind: String(competitor.kind || "").trim().slice(0, 60), existing: false };
    }
    return json({
      items,
      via,
      via_label: via === "ai-photo" || via === "ai-text" ? "Read with AI. Check every line before saving." : "A first pass from the text. Check every line before saving.",
      competitor: target,
      saved: false
    }, 200, NOSTORE);
  });

  route("POST", "/api/competition/menu", "admin", async ({ env, user, request }) => {
    const b = await readJson(request, 200000);
    const items = normalizeExtractedItems((b.items || []).filter((i) => !i.skip));
    if (!items.length) throw new HttpError(400, "There are no items to save.");
    const mode = b.mode === "replace_all" || b.mode === "replace_category" ? b.mode : "merge";
    const who = user.name || user.email || "";
    const todayIso = today();
    let c;
    if (b.competitor_id) {
      c = await env.DB.prepare("SELECT * FROM competitors WHERE id = ?").bind(String(b.competitor_id)).first();
      if (!c) throw new HttpError(404, "That competitor isn't on the list.");
    } else {
      const name = String(b.competitor?.name || "").trim().slice(0, 80);
      if (name.length < 2) throw new HttpError(400, "Enter the competitor's name.");
      const id = await uniqueCompetitorId(env.DB, name);
      const used = ((await env.DB.prepare("SELECT chart_color FROM competitors").all()).results || []).map((r) => r.chart_color);
      const color = nextChartColor(used);
      const kind = String(b.competitor?.kind || "").trim().slice(0, 60);
      const address = String(b.competitor?.address || "").trim().slice(0, 160);
      const phone = String(b.competitor?.phone || "").trim().slice(0, 40);
      const website = String(b.competitor?.website || "").trim().slice(0, 200);
      const event_venue = String(b.competitor?.event_venue || "").trim().slice(0, 120);
      const notes = String(b.competitor?.notes || "").trim().slice(0, 500);
      const maxSort = (await env.DB.prepare("SELECT MAX(sort_order) AS n FROM competitors").first())?.n;
      await env.DB.prepare(
        `INSERT INTO competitors (id, name, event_venue, kind, address, phone, website, menu_url, notes, pulled_at, sort_order, chart_color)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)`
      ).bind(id, name, event_venue, kind, address, phone, website, notes, todayIso, (Number(maxSort) || 0) + 1, color).run();
      c = await env.DB.prepare("SELECT * FROM competitors WHERE id = ?").bind(id).first();
    }
    if (mode === "replace_all") {
      await env.DB.prepare("DELETE FROM competitor_menu_items WHERE competitor_id = ?").bind(c.id).run();
    } else if (mode === "replace_category") {
      const cats = [...new Set(items.map((i) => i.category))];
      if (cats.length) {
        const ph = cats.map(() => "?").join(",");
        await env.DB.prepare(`DELETE FROM competitor_menu_items WHERE competitor_id = ? AND category IN (${ph})`).bind(c.id, ...cats).run();
      }
    }
    const existing = ((await env.DB.prepare("SELECT * FROM competitor_menu_items WHERE competitor_id = ?").bind(c.id).all()).results || []);
    const keyOf = (i) => `${i.category}\t${String(i.item).toLowerCase()}\t${String(i.size || "").toLowerCase()}`;
    const byKey = Object.fromEntries(existing.map((i) => [keyOf(i), i]));
    const maxOrder = existing.reduce((n, i) => Math.max(n, Number(i.sort_order) || 0), -1);
    let inserted = 0, updated = 0, next = maxOrder + 1;
    for (const it of items) {
      const prev = byKey[keyOf(it)];
      if (prev && mode === "merge") {
        await env.DB.prepare("UPDATE competitor_menu_items SET price = ?, description = CASE WHEN ? != '' THEN ? ELSE description END, source_url = '', source_date = ? WHERE id = ?")
          .bind(it.price, it.description, it.description, todayIso, prev.id).run();
        updated++;
      } else {
        await env.DB.prepare(
          `INSERT INTO competitor_menu_items (competitor_id, category, item, description, size, price, source_url, source_date, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, '', ?, ?)`
        ).bind(c.id, it.category, it.item, it.description, it.size, it.price, todayIso, next++).run();
        inserted++;
      }
    }
    await env.DB.prepare("UPDATE competitors SET pulled_at = ? WHERE id = ?").bind(todayIso, c.id).run();
    return json({ ok: true, competitor_id: c.id, inserted, updated, mode, saved_by: who, pulled_at: todayIso }, 200, NOSTORE);
  });


    route("GET", "/api/competition/:id", "admin", async ({ env, params }) => {
    if (!/^[a-z0-9-]{1,40}$/.test(params.id)) throw new HttpError(404, "Not found.");
    const c = await env.DB.prepare("SELECT * FROM competitors WHERE id = ?").bind(params.id).first();
    if (!c) throw new HttpError(404, "That competitor isn't on the list.");
    const items = ((await env.DB.prepare("SELECT * FROM competitor_menu_items WHERE competitor_id = ? ORDER BY sort_order, id").bind(c.id).all()).results || []).map(shapeItem);
    const rec = c.event_venue ? (await env.DB.prepare("SELECT * FROM community_events WHERE venue = ? ORDER BY sort_order, name").bind(c.event_venue).all()).results || [] : [];
    const up = c.event_venue ? (await env.DB.prepare("SELECT * FROM community_upcoming_events WHERE venue = ? AND start_date >= ? ORDER BY start_date, name").bind(c.event_venue, today()).all()).results || [] : [];
    const recurring = rec.map(shapeEvent);
    const upcoming = up.map(shapeUpcoming);
    return json({
      competitor: { id: c.id, name: c.name, kind: c.kind, address: c.address, phone: c.phone, website: c.website, menu_url: c.menu_url, notes: c.notes, pulled_at: c.pulled_at, color: chartColor(c.id, c.chart_color) },
      counts: countsFor(items, recurring.length, upcoming.length),
      menu: groupByCategory(items),
      recurring_events: recurring.map((e) => slimRecurring(e, c.id, c.name)),
      upcoming_events: upcoming
    }, 200, NOSTORE);
  });
}
