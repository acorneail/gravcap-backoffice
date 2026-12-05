import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import {
  flagSource, staleCutoffIso, nameScore, autoMatch, applyMatchOverrides, marketRows, marketSummary,
  readOurMenu, applyItemFilters, applyEventFilters, cadence, buildCharts, ourCategoryBucket,
  chartColor, GRAVCAP_COLOR, GRAVCAP_ID
} from "../src/competition-analytics.js";
import { itemSubcategory, groupBySubcategory, sortMenuItems } from "../src/competition-helpers.js";
import { normalizeExtractedItems, parseMenuTextFallback, guessCategory, slugId } from "../src/competition-extract.js";

const ORIGIN = "https://app.test";

test("flagSource marks third-party hosts; sources older than 3 years are stale, newer ones are fresh", () => {
  const now = new Date("2026-12-03T12:00:00-05:00");
  assert.equal(staleCutoffIso(now), "2023-12-03");
  assert.equal(flagSource("https://www.yelp.com/biz/x", "2026-12-03", "", now).third_party, true);
  assert.equal(flagSource("https://the-oxford-tap.selbymenu.com/item", "2026-12-03", "", now).third_party, true);
  assert.equal(flagSource("https://www.24thstreettavern.com/menu.pdf", "2024-01-30", "", now).stale, false);
  assert.equal(flagSource("https://www.24thstreettavern.com/menu.pdf", "2024-01-30", "", now).third_party, false);
  assert.equal(flagSource("https://homegrownbrewco.com/food", "2026-10-01", "", now).stale, false);
  assert.equal(flagSource("https://homegrownbrewco.com/food", "2025-07-01", "", now).stale, false);
  assert.equal(flagSource("https://homegrownbrewco.com/brunch.pdf", "2023-05-01", "", now).stale, true);
  assert.equal(flagSource("https://homegrownbrewco.com/food", "2023-12-03", "", now).stale, false);
  assert.equal(flagSource("https://homegrownbrewco.com/food", "2023-12-02", "", now).stale, true);
  assert.equal(flagSource("https://homegrownbrewco.com/food", "", "", now).stale, false);
});

test("nameScore matches comparable dishes and rejects unrelated ones", () => {
  assert.ok(nameScore("GravCap Burger", "HGBC Burger") >= 0.5);
  assert.ok(nameScore("Old Fashioned", "Oak & Gravel Old Fashioned") >= 0.5);
  assert.ok(nameScore("Fish Tacos", "Key West Fish Tacos") >= 0.5);
  assert.equal(nameScore("Tito's & Soda", "Soup du Jour") < 0.34, true);
});

test("ourCategoryBucket maps Square category names", () => {
  assert.equal(ourCategoryBucket("Draft Beer"), "beer");
  assert.equal(ourCategoryBucket("Cocktails"), "cocktail");
  assert.equal(ourCategoryBucket("Burgers"), "food");
  assert.equal(ourCategoryBucket("Merch"), "special");
});

test("readOurMenu ignores the fixture catalog and accepts only a Square-sourced one", () => {
  const example = readOurMenu({ source: "example", fetched_at: "2026-12-01", json: "{\"items\":[]}" });
  assert.equal(example.available, false);
  assert.match(example.reason, /example menu|fixture/i);
  const none = readOurMenu(null);
  assert.equal(none.available, false);
  const real = readOurMenu({
    source: "square", fetched_at: "2026-12-03",
    json: JSON.stringify({ items: [{ id: "I-1", name: "House Burger", category: "Burgers", variations: [{ id: "V-1", name: "Regular", price_cents: 1450, variable: false }] }] })
  });
  assert.equal(real.available, true);
  assert.equal(real.items[0].price, 14.5);
  assert.equal(real.items[0].bucket, "food");
});

test("auto-match plus overrides: confirm adds, reject removes", () => {
  const ours = { id: "I-burger", item_id: "I-burger", name: "House Burger", size: "", bucket: "food", price: 15 };
  const comps = [
    { id: 1, category: "food", item: "Tavern Burger", size: "", price: 14.99, third_party: false, stale: false },
    { id: 2, category: "food", item: "Soup du Jour", size: "", price: 6.95, third_party: false, stale: false },
    { id: 3, category: "food", item: "Classic Burger", size: "", price: 16, third_party: true, stale: false }
  ];
  const auto = autoMatch(ours, comps);
  assert.ok(auto.some((m) => m.item.id === 1));
  assert.ok(!auto.some((m) => m.item.id === 2));
  const rejected = applyMatchOverrides([ours], comps, [{ our_item_id: "I-burger", competitor_item_id: 1, status: "rejected" }]);
  assert.ok(!rejected[0].matches.some((m) => m.item.id === 1));
  const forced = applyMatchOverrides([ours], comps, [{ our_item_id: "I-burger", competitor_item_id: 2, status: "confirmed" }]);
  assert.ok(forced[0].matches.some((m) => m.item.id === 2 && m.status === "confirmed"));
  const rows = marketRows(applyMatchOverrides([ours], comps, []));
  assert.equal(rows[0].n >= 1, true);
  assert.ok(rows[0].avg > 0);
  const sum = marketSummary(rows);
  assert.equal(sum.matched, 1);
  assert.ok(sum.pct_below === 0 || sum.pct_below === 100 || sum.even === 1 || sum.below + sum.above + sum.even === 1);
});

test("filters and event cadence use only the rows that pass", () => {
  const items = [
    { competitor_id: "a", category: "food", price: 10 },
    { competitor_id: "b", category: "cocktail", price: 12 },
    { competitor_id: "a", category: "food", price: null }
  ];
  assert.equal(applyItemFilters(items, { competitors: ["a"], categories: ["food"], price_min: 1, price_max: 20 }).length, 1);
  const weekly = cadence({ pattern: "regular", timing: "Every Thursday, year-round", rule: null, dates: {} });
  assert.equal(weekly.series, true);
  assert.ok(weekly.per_month > 3);
  const annual = cadence({ pattern: "annual", timing: "4th Friday of October", rule: { type: "nth", month: 10, weekday: 4, nth: 4 }, dates: {} });
  assert.equal(annual.series, false);
  assert.ok(annual.per_month < 0.2);
  const rec = [
    { competitor_id: "a", event_type: "Games", pattern: "regular", timing: "Every Thursday", rule: null, dates: {} },
    { competitor_id: "b", event_type: "Festivals", pattern: "annual", timing: "May 5", rule: null, dates: {} }
  ];
  assert.equal(applyEventFilters(rec, { competitors: ["a"], event_types: ["Games"], weekdays: [3] }).length, 1);
  const charts = buildCharts(items, rec, [], [{ id: "a", name: "A" }, { id: "b", name: "B" }]);
  assert.equal(charts.byCompetitor.length, 3); // GravCap placeholder + A + B
  assert.equal(charts.byCompetitor[0].id, "gravcap");
  assert.equal(charts.byCompetitor[0].placeholder, true);
  assert.equal(charts.byCompetitor[0].color, GRAVCAP_COLOR);
  assert.equal(charts.byCompetitor[1].menu.priced, 1);
  assert.ok(charts.notes.some((n) => /connect Square to compare/i.test(n)));
  assert.ok(charts.notes.some((n) => /drink prices/i.test(n)));
});

async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, BUSINESS_TZ: "America/Detroit" };
  const admin = (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES ('a@x.com', 'Aaron', 'admin', 'x', datetime('now'))").run()).meta.last_row_id;
  const emp = (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES ('e@x.com', 'Sam', 'employee', 'x', datetime('now'))").run()).meta.last_row_id;
  await db.prepare("INSERT INTO passkeys (user_id, credential_id, public_key, name) VALUES (?, 'cred', 'pk', 'iPhone')").bind(admin).run();
  const tok = { admin: await createSession(db, admin), emp: await createSession(db, emp) };
  const call = async (who, method, path, payload) => {
    const res = await worker.fetch(new Request(ORIGIN + path, {
      method,
      headers: { origin: ORIGIN, "content-type": "application/json", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}) },
      body: payload === undefined ? undefined : JSON.stringify(payload)
    }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  return { db, call };
}

test("GET /api/competition/analytics is admin-only and uses real competitor data, not a fixture GravCap menu", async () => {
  const h = await setup();
  assert.equal((await h.call(null, "GET", "/api/competition/analytics")).status, 401);
  assert.equal((await h.call("emp", "GET", "/api/competition/analytics")).status, 403);
  const r = await h.call("admin", "GET", "/api/competition/analytics");
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  assert.equal(r.body.competitors.length, 6);
  assert.ok(r.body.charts.byCompetitor.some((c) => c.menu.priced > 0));
  assert.ok(r.body.recurring_events.length > 0);
  assert.equal(r.body.our_menu.available, false);
  assert.match(r.body.our_menu.reason, /Square|catalog|example|fixture/i);
  const only = await h.call("admin", "GET", "/api/competition/analytics?competitor=victorias&category=cocktail");
  assert.equal(only.status, 200);
  const ids = only.body.charts.byCompetitor.map((c) => c.id);
  assert.ok(ids.includes("victorias") && ids.includes("gravcap"));
  assert.equal(ids.filter((id) => id !== "gravcap").length, 1);
  assert.equal(only.body.charts.byCompetitor.find((c) => c.id === "gravcap").placeholder, true);
  assert.ok(only.body.charts.drinkByType.every((t) => t.category === "cocktail"));
});

test("PUT /api/competition/matches stores an override, and a Square catalog enables vs-market rows", async () => {
  const h = await setup();
  const item = await h.db.prepare("SELECT id FROM competitor_menu_items WHERE category = 'food' AND price IS NOT NULL AND item LIKE '%Burger%' LIMIT 1").first();
  assert.ok(item);
  assert.equal((await h.call("emp", "PUT", "/api/competition/matches", { our_item_id: "I-burger", competitor_item_id: item.id, status: "confirmed" })).status, 403);
  const put = await h.call("admin", "PUT", "/api/competition/matches", { our_item_id: "I-burger", competitor_item_id: item.id, status: "confirmed" });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const menu = {
    items: [{ id: "I-burger", name: "House Burger", category: "Burgers", description: "", variations: [{ id: "V-1", name: "Regular", price_cents: 1500, variable: false }] }],
    categories: [{ name: "Burgers", count: 1 }]
  };
  await h.db.prepare("INSERT INTO pos_menu (id, location_id, json, source, fetched_at) VALUES (1, 'LOC', ?, 'square', datetime('now'))").bind(JSON.stringify(menu)).run();
  const r = await h.call("admin", "GET", "/api/competition/analytics");
  assert.equal(r.status, 200);
  assert.equal(r.body.our_menu.available, true);
  assert.equal(r.body.vs.summary.our_items, 1);
  assert.ok(r.body.vs.summary.matched >= 1);
  const row = r.body.vs.rows[0];
  assert.ok(row.matches.some((m) => m.id === item.id && m.status === "confirmed"));
  assert.equal(typeof row.diff, "number");
});


test("chartColor is stable by id, and GravCap is always brand forest", () => {
  assert.equal(chartColor("gravcap"), GRAVCAP_COLOR);
  assert.equal(chartColor("gravcap", "#ff0000"), GRAVCAP_COLOR);
  assert.equal(chartColor("homegrown", "#c4a35a"), "#c4a35a");
  assert.equal(chartColor("homegrown"), chartColor("homegrown"));
  assert.equal(chartColor("victorias"), "#8a2b12");
  assert.notEqual(chartColor("homegrown"), GRAVCAP_COLOR);
  assert.notEqual(chartColor("new-place-a"), GRAVCAP_COLOR);
  assert.equal(chartColor("new-place-a"), chartColor("new-place-a"));
});

test("buildCharts adds a GravCap series; fixture menus stay out of the prices", () => {
  const comps = [{ id: "a", name: "A", chart_color: "#c4a35a" }];
  const items = [{ competitor_id: "a", category: "food", item: "Burger", price: 12, third_party: false, stale: false }];
  const empty = buildCharts(items, [], [], comps, { ourMenu: { available: false, items: [], reason: "fixture" } });
  const gc = empty.byCompetitor[0];
  assert.equal(gc.id, GRAVCAP_ID);
  assert.equal(gc.color, GRAVCAP_COLOR);
  assert.equal(gc.placeholder, true);
  assert.equal(gc.menu.priced, 0);
  assert.ok(empty.notes[0].includes("connect Square"));
  const our = { available: true, items: [{ id: "I-1", name: "IPA", size: "Pint", category: "Beer", bucket: "beer", price: 6 }] };
  const filled = buildCharts(items, [], [], comps, { ourMenu: our });
  const g2 = filled.byCompetitor[0];
  assert.equal(g2.placeholder, false);
  assert.equal(g2.drinks.avg, 6);
  assert.equal(g2.color, GRAVCAP_COLOR);
});

test("normalizeExtractedItems and parseMenuTextFallback keep only real lines and known categories", () => {
  const rows = normalizeExtractedItems([
    { item: "  House IPA  ", price: "$6.50", size: "16oz", category: "beer" },
    { item: "", price: 4 },
    { item: "Mystery Stew", price: "twelve", category: "snacks" },
    { item: "House IPA", price: 6.5, size: "16oz", category: "beer" },
    { item: "Old Fashioned", price: 11, category: "cocktail" }
  ]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].item, "House IPA");
  assert.equal(rows[0].price, 6.5);
  assert.equal(rows[0].category, "beer");
  assert.equal(rows[1].item, "Mystery Stew");
  assert.equal(rows[1].price, null);
  assert.equal(rows[1].category, "food");
  const parsed = parseMenuTextFallback("Drafts:\nHouse IPA 16oz $6.50\nOld Fashioned — $11\nNot a price line\nFries  $5");
  assert.ok(parsed.some((i) => i.item === "House IPA 16oz" || (i.item === "House IPA" && i.size.toLowerCase().includes("16"))));
  const ipa = parsed.find((i) => /ipa/i.test(i.item));
  assert.equal(ipa.price, 6.5);
  assert.equal(ipa.category, "beer");
  const of = parsed.find((i) => /old fashioned/i.test(i.item));
  assert.equal(of.price, 11);
  assert.equal(of.category, "cocktail");
  const fries = parsed.find((i) => /fries/i.test(i.item));
  assert.equal(fries.price, 5);
  assert.equal(guessCategory("House IPA", "16oz"), "beer");
  assert.equal(slugId("The Oxford Tap"), "the-oxford-tap");
});

test("itemSubcategory groups a brewpub food menu, and hide-stale / sort work", () => {
  const food = [
    { item: "Pretzel Bites & Beer Cheese", category: "food", price: 13.5, stale: false },
    { item: "Beet Salad", category: "food", price: 16.5, stale: false },
    { item: "Spicy Chicken Pita", category: "food", price: 16.5, stale: false },
    { item: "HGBC Burger", category: "food", price: 16.5, stale: false },
    { item: "HGBC Mac & Cheese", category: "food", price: 16, stale: false },
    { item: "Add bacon", size: "add-on", category: "food", price: 3, stale: false },
    { item: "Eggs Benedict", size: "brunch", category: "food", price: 14, stale: true, description: "Sunday brunch" },
    { item: "Kids Chicken Nuggets", category: "food", price: 8.5, stale: false },
    { item: "TreeHouse Brewery Brownies", size: "serves 10-15", category: "food", price: 60, stale: false, description: "Private event dessert add-on." }
  ].map((i) => ({ ...i, subcategory: itemSubcategory(i, "food") }));
  assert.equal(itemSubcategory(food[0], "food"), "Appetizers");
  assert.equal(itemSubcategory(food[1], "food"), "Salads");
  assert.equal(itemSubcategory(food[2], "food"), "Wraps & Pitas");
  assert.equal(itemSubcategory(food[3], "food"), "Burgers & Sandwiches");
  assert.equal(itemSubcategory(food[4], "food"), "Entrees");
  assert.equal(itemSubcategory(food[5], "food"), "Add-ons");
  assert.equal(itemSubcategory(food[6], "food"), "Brunch");
  assert.equal(itemSubcategory(food[7], "food"), "Kids");
  assert.equal(itemSubcategory(food[8], "food"), "Private events");
  const all = groupBySubcategory(food, "food");
  assert.ok(all.some((g) => g.name === "Brunch"));
  const hidden = groupBySubcategory(food, "food", { hideStale: true });
  assert.ok(!hidden.some((g) => g.name === "Brunch"));
  const byPrice = sortMenuItems(food, "price");
  assert.equal(byPrice[0].item, "Add bacon");
  const byAz = sortMenuItems(food, "az");
  assert.equal(byAz[0].item, "Add bacon");
});

test("POST /api/competition/extract does not save, and confirm merge writes prices", async () => {
  const h = await setup();
  const envAI = {
    run: async () => ({ response: { items: [{ item: "House IPA", price: 6.5, size: "16oz", category: "beer" }, { item: "Old Fashioned", price: 11, category: "cocktail" }] } })
  };
  // setup() has no AI; call extract with fallback text and also inject AI via a custom fetch below
  const text = "House IPA 16oz $6.50\nOld Fashioned — $11";
  const denied = await h.call("emp", "POST", "/api/competition/extract", { text, competitor_id: "oxford-tap" });
  assert.equal(denied.status, 403);
  const before = (await h.db.prepare("SELECT COUNT(*) AS n FROM competitor_menu_items WHERE competitor_id = 'oxford-tap' AND category = 'beer'").first()).n;
  const ex = await h.call("admin", "POST", "/api/competition/extract", { text, competitor_id: "oxford-tap" });
  assert.equal(ex.status, 200, JSON.stringify(ex.body));
  assert.ok(ex.body.items.length >= 2);
  assert.equal(ex.body.saved, false);
  const after = (await h.db.prepare("SELECT COUNT(*) AS n FROM competitor_menu_items WHERE competitor_id = 'oxford-tap' AND category = 'beer'").first()).n;
  assert.equal(after, before);
  const save = await h.call("admin", "POST", "/api/competition/menu", {
    competitor_id: "oxford-tap",
    mode: "merge",
    items: [{ item: "House IPA", size: "16oz", category: "beer", price: 6.5 }, { item: "Old Fashioned", category: "cocktail", price: 11 }]
  });
  assert.equal(save.status, 200, JSON.stringify(save.body));
  assert.ok(save.body.inserted >= 2);
  const ipa = await h.db.prepare("SELECT price FROM competitor_menu_items WHERE competitor_id = 'oxford-tap' AND item = 'House IPA'").first();
  assert.equal(ipa.price, 6.5);
  const neu = await h.call("admin", "POST", "/api/competition/menu", {
    competitor: { name: "Sample Tavern", kind: "Bar" },
    mode: "merge",
    items: [{ item: "Lager", category: "beer", price: 5 }]
  });
  assert.equal(neu.status, 200, JSON.stringify(neu.body));
  const row = await h.db.prepare("SELECT name, chart_color FROM competitors WHERE id = ?").bind(neu.body.competitor_id).first();
  assert.equal(row.name, "Sample Tavern");
  assert.ok(/^#[0-9a-f]{6}$/.test(row.chart_color));
  assert.notEqual(row.chart_color.toLowerCase(), GRAVCAP_COLOR);
});
