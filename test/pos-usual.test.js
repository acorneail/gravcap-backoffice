import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { sampleSquare } from "../src/data/posSample.js";
import { squareAuthorizeUrl } from "../src/integrations/square.js";

const ORIGIN = "https://app.test";
let n = 0;
const crid = () => `guest-request-${String(++n).padStart(6, "0")}-abcdef`;

async function setup({ live = false } = {}) {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN };
  const calls = [];
  if (live) { const sq = sampleSquare(env); env.SQUARE_CALL = async (m, p, b) => { calls.push([m, p, b]); return sq(m, p, b); }; }
  await db.prepare("INSERT INTO settings (key, value) VALUES ('pos_sample_terminals_seeded', '1')").run();
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Server", "employee"), bar: await mk("bar@x.com", "Bea Bartender", "employee"), cook: await mk("c@x.com", "Cy Cook", "employee") };
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'server')").bind(ids.sam).run();
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'bartender')").bind(ids.bar).run();
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", cookie: `gc_session=${tok[who]}` }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  await call("admin", "PUT", "/api/pos/config", { enabled: true });
  return { db, env, call, calls };
}
const IPA = { variation_id: "V-ipa-16", quantity: 1 };
const LAGER = { variation_id: "V-ipa-10", quantity: 1 };
const BURGER = { variation_id: "V-burger", quantity: 1, modifier_ids: ["MO-med", "MO-fries"], note: "seat 2, no pickles" };
const BURGER_RARE = { variation_id: "V-burger", quantity: 1, modifier_ids: ["MO-mrare", "MO-fries"] };
const FRIES = { variation_id: "V-fries", quantity: 1 };
const send = (call, body, who = "sam") => call(who, "POST", "/api/pos/orders", { client_request_id: crid(), alcohol_ack: true, ...body });
const card = async (call, id, q = "") => (await call("sam", "GET", `/api/pos/customers/${id}${q}`)).body;
const tabsOf = async (call, who = "sam") => (await call(who, "GET", "/api/pos/tabs")).body.tabs;

// A: three past tabs (the burger medium twice, medium rare once; 4 pints; fries 1)
async function seedA(call, table = "6") {
  const t1 = await send(call, { tab_name: "A1", table, customer_id: "EX-CUST-A", items: [BURGER, { ...IPA, quantity: 2 }] });
  const t2 = await send(call, { tab_name: "A2", table: "7", customer_id: "EX-CUST-A", items: [BURGER, IPA, FRIES] });
  const t3 = await send(call, { tab_name: "A3", table: "8", customer_id: "EX-CUST-A", items: [BURGER_RARE, IPA, LAGER] });
  for (const t of [t1, t2, t3]) assert.equal(t.status, 200);
  return [t1.body.tab.id, t2.body.tab.id, t3.body.tab.id];
}

test("summarizeUsual: counts what was really ordered, picks the usual drink and food, and the options they usually choose", () => {
  const li = (id, name, v, q, mods = []) => ({ catalog_object_id: id, name, variation_name: v, quantity: String(q), modifiers: mods.map(([i, n]) => ({ catalog_object_id: i, name: n })), total_money: { amount: 99999 } });
  const rows = [
    { created_at: "2026-11-20 23:00:00", order_json: JSON.stringify({ line_items: [li("V-ipa-16", "House IPA", "16 oz pint", 3), li("V-burger", "Pub Smash Burger", "Regular", 1, [["MO-med", "Medium"]])] }) },
    { created_at: "2026-11-13 23:00:00", order_json: JSON.stringify({ line_items: [li("V-ipa-16", "House IPA", "16 oz pint", 2), li("V-burger", "Pub Smash Burger", "Regular", 1, [["MO-mrare", "Medium rare"]]), li("V-burger", "Pub Smash Burger", "Regular", 1, [["MO-med", "Medium"]])] }) },
    { created_at: "2026-11-06 23:00:00", order_json: "not json" },
    { created_at: "2026-11-05 23:00:00", order_json: JSON.stringify({ line_items: [li("V-fries", "Basket of Fries", "Regular", 1), li("V-soda", "Fountain Soda", "Regular", 0)] }) }
  ];
  const catalog = new Map([["V-ipa-16", { category: "Draft Beer" }], ["V-burger", { category: "Burgers" }], ["V-fries", { category: "Sides" }], ["V-soda", { category: "Non-Alcoholic" }]]);
  const ctx = { overrides: {}, foodCategories: ["Burgers", "Sides", "Starters", "Sandwiches"], types: [{ name: "Pint", categories: ["Draft Beer"] }] };
  const u = summarizeUsual(rows, { catalog, ctx });
  assert.equal(u.visits, 3); assert.equal(u.first_visit, false);
  assert.deepEqual([u.drink.name, u.drink.variation, u.drink.count], ["House IPA", "16 oz pint", 5]);
  assert.deepEqual([u.food.name, u.food.variation, u.food.count, u.food.modifiers], ["Pub Smash Burger", null, 3, ["Medium"]]);
  assert.deepEqual(u.top.map((i) => i.name), ["House IPA", "Pub Smash Burger", "Basket of Fries"]);
  assert.deepEqual(u.also.map((i) => i.name), ["Basket of Fries"]);
  assert.ok(!JSON.stringify(u).includes("99999") && !/cents|money|total/i.test(JSON.stringify(u)), "no spend in what servers see");
  assert.equal(summarizeUsual([], { catalog, ctx }).first_visit, true);
});

test("the guest card lists a member's top items from their past tabs, with counts, usual drink and food", async () => {
  const { call } = await setup();
  await seedA(call);
  const a = (await card(call, "EX-CUST-A")).usual;
  assert.equal(a.visits, 1); // all three tabs are tonight
  assert.equal(a.tabs, 3);
  assert.deepEqual([a.drink.name, a.drink.variation, a.drink.count, a.drink.available, a.drink.variation_id], ["House IPA", "16 oz pint", 4, true, "V-ipa-16"]);
  assert.deepEqual([a.food.name, a.food.count, a.food.modifiers, a.food.modifier_ids.sort(), a.food.variation_id], ["Pub Smash Burger", 3, ["Medium", "Fries"], ["MO-fries", "MO-med"], "V-burger"]);
  assert.deepEqual(a.top.map((i) => [i.name, i.count]), [["House IPA", 4], ["Pub Smash Burger", 3], ["House IPA", 1]]); // ties: the more recent first
  assert.deepEqual(a.top[2].variation, "10 oz");
  assert.ok(!JSON.stringify(a).includes("seat 2"), "notes are never replayed or shown");
  assert.ok(!/cents|price|total|spend|\$/i.test(JSON.stringify(a)), "items only, no spend");
});

test("no history shows First visit; a guest who isn't in rewards gets nothing; another guest's orders never leak in", async () => {
  const { call, db } = await setup();
  await seedA(call);
  const c = (await card(call, "EX-CUST-C")).usual;
  assert.equal(c.first_visit, true); assert.equal(c.drink, null); assert.deepEqual(c.top, []);
  const d = await card(call, "EX-CUST-D");
  assert.equal(d.usual, null);
  // D isn't in rewards, so even real tabs under D's name show nothing
  await send(call, { tab_name: "D1", table: "9", customer_id: "EX-CUST-D", items: [IPA] });
  assert.equal((await card(call, "EX-CUST-D")).usual, null);
  // B has only their own
  await send(call, { tab_name: "B1", table: "3", customer_id: "EX-CUST-B", items: [{ variation_id: "V-wings6", quantity: 2, modifier_ids: ["MO-buffalo"] }] });
  const b = (await card(call, "EX-CUST-B")).usual;
  assert.deepEqual(b.top.map((i) => i.name), ["Wings"]);
  assert.equal(b.drink, null);
  // opting out of rewards removes it, like the pace
  await db.prepare("UPDATE rewards_optins SET opted_out_at = datetime('now') WHERE customer_key = 'EX-CUST-A'").run();
  assert.equal((await card(call, "EX-CUST-A")).usual, null);
});

test("the tab being added to is left out of its own history; canceled tabs don't count", async () => {
  const { call } = await setup();
  const [t1, t2, t3] = await seedA(call);
  const without = (await card(call, "EX-CUST-A", `?tab=${t1}`)).usual;
  assert.equal(without.tabs, 2); assert.equal(without.drink.count, 2);
  assert.equal((await call("admin", "POST", `/api/pos/tabs/${t3}/cancel`, {})).status, 200);
  const after = (await card(call, "EX-CUST-A")).usual;
  assert.equal(after.tabs, 2); assert.equal(after.drink.count, 3); assert.ok(!after.top.some((i) => i.variation === "10 oz"), "the canceled tab's lager is gone");
  assert.equal(t2 > 0, true);
});

test("an item that is hidden or sold out is still shown but can't be added with one tap", async () => {
  const { call } = await setup();
  await seedA(call);
  assert.equal((await call("admin", "PUT", "/api/pos/config", { hidden_categories: ["Draft Beer"] })).status, 200);
  const a = (await card(call, "EX-CUST-A")).usual;
  assert.equal(a.drink.name, "House IPA"); assert.equal(a.drink.available, false); assert.equal(a.drink.variation_id, null);
  assert.equal(a.food.available, true);
});

test("My tabs: each tab shows its own guest's usual order; two guests at one table each get their own; non-members show none", async () => {
  const { call } = await setup();
  await seedA(call, "6");
  await send(call, { tab_name: "B", table: "6", customer_id: "EX-CUST-B", items: [{ variation_id: "V-wings10", quantity: 1, modifier_ids: ["MO-bbq"] }] });
  await send(call, { tab_name: "D", table: "6", customer_id: "EX-CUST-D", items: [FRIES] });
  await send(call, { tab_name: "Walk-in", table: "6", items: [FRIES] });
  const tabs = await tabsOf(call);
  const by = (n) => tabs.find((t) => t.tab === n);
  assert.equal(by("A1").usual.drink.name, "House IPA");
  assert.equal(by("A1").usual.tabs, 2); // not counting itself
  assert.equal(by("B").usual.first_visit, true); // B's only tab is this one
  assert.equal(by("A2").usual.tabs, 2);
  assert.equal(by("D").usual, null);
  assert.equal(by("Walk-in").usual, null);
  assert.ok(!JSON.stringify(tabs.map((t) => t.usual)).match(/cents|price|total/i));
});

import { summarizeUsual } from "../src/pos-usual.js";
