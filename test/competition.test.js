import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { countsFor, groupByCategory } from "../src/competition.js";

test("counts split food and drinks and count only real prices", () => {
  const items = [
    { category: "food", price: 12 }, { category: "food", price: null },
    { category: "beer", price: null }, { category: "cocktail", price: 11 }, { category: "NA", price: 3 }, { category: "special", price: 50 }
  ];
  assert.deepEqual(countsFor(items, 2, 1), {
    items: 6, priced: 4, food: 2, drinks: 3, drinks_priced: 2, alcohol: 2, alcohol_priced: 1, recurring_events: 2, upcoming_events: 1
  });
});

test("menu groups keep a fixed category order and skip empty ones", () => {
  const g = groupByCategory([{ category: "cocktail" }, { category: "food" }, { category: "food" }]);
  assert.deepEqual(g.map((x) => [x.category, x.items.length]), [["food", 2], ["cocktail", 1]]);
});

test("migration 0056 seeds six competitors, venues match the events calendar, and prices are never zero-filled", () => {
  const sql = readFileSync(new URL("../migrations/0056_competition.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/^INSERT INTO competitors /gm) || []).length, 6);
  for (const v of ["HomeGrown Brewing Company", "Victoria's Bistro", "Sullivan's Public House", "Casa Real Authentic Mexican Restaurant", "24th Street Sports Tavern", "The Oxford Tap"]) {
    assert.ok(sql.includes(`'${v.replace(/'/g, "''")}'`), v);
  }
  assert.ok((sql.match(/^INSERT INTO competitor_menu_items /gm) || []).length >= 500);
  assert.doesNotMatch(sql, /,0\.0+,'https?:/); // a missing price is NULL, not 0
});
