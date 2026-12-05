// A guest's usual order, from what they've really ordered on past tabs (pos_tabs.order_json, the Square order we saved).
// Servers see item names and how many times, never prices or spend. Only loyalty members who are opted in to rewards get a
// history (the same rule as their usual drink pace); a guest who leaves rewards loses it with the pace.
import { routeFor } from "./pos.js";

const MAX_TABS = 30;      // the last 30 tabs are plenty to tell what someone usually has
const lc = (s) => String(s || "").trim().toLowerCase();

/**
 * Pure: rows = [{ created_at, order_json }] newest first. catalog = Map(variationId -> { category }). ctx = routing context.
 * menu = the normalized menu ({ items }) used to tell whether a past item can be added again today, or null.
 */
export function summarizeUsual(rows, { catalog = new Map(), ctx, menu = null, hidden = new Set() } = {}) {
  const byVar = new Map();
  if (menu) for (const it of menu.items || []) for (const v of it.variations || []) byVar.set(v.id, { item: it, v });
  const agg = new Map();
  const days = new Set();
  let order = 0;
  for (const r of rows) {
    let o; try { o = JSON.parse(r.order_json); } catch { continue; }
    const lines = (o.line_items || []).filter((li) => li && li.name);
    if (!lines.length) continue;
    days.add(String(r.visit_day || r.created_at || "").slice(0, 10));
    for (const li of lines) {
      const qty = Math.round(parseFloat(li.quantity || "1"));
      if (!(qty > 0)) continue;
      const id = li.catalog_object_id || `name:${lc(li.name)}|${lc(li.variation_name)}`;
      let e = agg.get(id);
      if (!e) {
        e = { id, name: li.name, variation: li.variation_name && lc(li.variation_name) !== "regular" ? li.variation_name : null, count: 0, first: order, mods: new Map(), variation_id: li.catalog_object_id || null };
        agg.set(id, e);
      }
      e.count += qty;
      const mods = (li.modifiers || []).filter((m) => m.catalog_object_id);
      const key = mods.map((m) => m.catalog_object_id).sort().join(",");
      const m = e.mods.get(key) || { n: 0, ids: mods.map((x) => x.catalog_object_id), names: mods.map((x) => x.name) };
      m.n += qty; e.mods.set(key, m);
    }
    order++;
  }
  const items = [...agg.values()].sort((a, b) => b.count - a.count || a.first - b.first || a.name.localeCompare(b.name)).map((e) => {
    const best = [...e.mods.values()].sort((a, b) => b.n - a.n)[0] || { ids: [], names: [] };
    const hit = e.variation_id ? byVar.get(e.variation_id) : null;
    const cat = catalog.get(e.variation_id)?.category;
    const kind = cat ? routeFor(cat, ctx) : "none";
    let available = false, modifier_ids = [];
    if (hit && !hit.v.sold_out && !hit.v.variable && !hidden.has(lc(hit.item.category))) {
      available = true;
      const known = new Set(hit.item.modifier_lists.flatMap((l) => l.modifiers.map((m) => m.id)));
      modifier_ids = best.ids.filter((id) => known.has(id)); // keep what's still on the menu
    }
    return { name: e.name, variation: e.variation, modifiers: best.names, count: e.count, kind, available, variation_id: available ? e.variation_id : null, modifier_ids };
  });
  const drink = items.find((i) => i.kind === "drink") || null;
  const food = items.find((i) => i.kind === "food") || null;
  const shown = new Set([drink, food].filter(Boolean));
  const also = items.filter((i) => !shown.has(i)).slice(0, Math.max(0, 3 - shown.size));
  return { visits: days.size, tabs: order, first_visit: order === 0, drink, food, also, top: items.slice(0, 3) };
}

/** The usual order for one guest, or null when they aren't in rewards (nothing is kept or shown for them). */
export async function guestUsual(env, customerId, { member = false, example, excludeTabId = null, menu = null, ctx, catalog, hidden } = {}) {
  if (!customerId) return null;
  const db = env.DB;
  // in rewards = opted in (attaching a member to a tab does that). A member we've never seen has nothing yet: "First visit".
  const rec = await db.prepare("SELECT opted_out_at FROM rewards_optins WHERE customer_key = ?").bind(String(customerId)).first();
  if (rec ? rec.opted_out_at : !member) return null;
  const rows = (await db.prepare(
    `SELECT id, created_at, date(created_at, '-5 hours') AS visit_day, order_json FROM pos_tabs
      WHERE customer_id = ? AND state != 'canceled' AND is_example = ? AND order_json IS NOT NULL AND id != ?
      ORDER BY id DESC LIMIT ${MAX_TABS}`
  ).bind(String(customerId), example ? 1 : 0, Number(excludeTabId) || 0).all()).results;
  return summarizeUsual(rows, { catalog, ctx, menu, hidden });
}
