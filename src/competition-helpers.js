import { DRINK_CATS, CAT_ORDER } from "./competition-analytics.js";

export function countsFor(items, recurring, upcoming) {
  const priced = items.filter((i) => i.price !== null);
  const drinks = items.filter((i) => DRINK_CATS.includes(i.category));
  const alcohol = drinks.filter((i) => i.category !== "NA");
  return {
    items: items.length,
    priced: priced.length,
    food: items.filter((i) => i.category === "food").length,
    drinks: drinks.length,
    drinks_priced: drinks.filter((i) => i.price !== null).length,
    alcohol: alcohol.length,
    alcohol_priced: alcohol.filter((i) => i.price !== null).length,
    recurring_events: recurring,
    upcoming_events: upcoming
  };
}

export function groupByCategory(items) {
  return CAT_ORDER.map((c) => ({ category: c, items: items.filter((i) => i.category === c) })).filter((g) => g.items.length);
}


export const FOOD_SUB_ORDER = [
  "Appetizers", "Salads", "Soups", "Wraps & Pitas", "Burgers & Sandwiches", "Pizza",
  "Entrees", "Kids", "Brunch", "Desserts", "Add-ons", "Private events", "Other"
];

export function itemSubcategory(it, category = it.category) {
  const name = String(it.item || "");
  const nm = name.toLowerCase();
  const n = `${name} ${it.size || ""} ${it.description || ""}`.toLowerCase();
  if (category === "special") return /\b(package|open bar|buffet|flight|tasting)\b/.test(n) ? "Packages" : "Specials";
  if (category !== "food") return "";
  if (/\btreehouse\b|private event|serves 10/.test(n)) return "Private events";
  if (/^add\s|\badd-on\b|^extra\s|substitute/i.test(name) || /^(add-on|substitution)$/i.test(it.size || "")) return "Add-ons";
  if (/\bbrunch\b/.test(n) || /^brunch$/i.test(it.size || "")) return "Brunch";
  if (/^kids\b|\bkids menu\b/.test(n)) return "Kids";
  // Prefer the dish type in the item name so "Chicken Salad Sandwich" is a sandwich, not a salad.
  if (/\b(burger|nugwich|philly|cheese\s*steak|b\.?l\.?t|sandwich)\b/.test(nm)) return "Burgers & Sandwiches";
  if (/\b(wrap|pita)\b/.test(nm) && !/pita chips/.test(nm)) return "Wraps & Pitas";
  if (/\bfalafel\b/.test(nm)) return "Wraps & Pitas";
  if (/\b(salad|panzanella)\b/.test(nm)) return "Salads";
  if (/\b(pizza|flatbread)\b/.test(n)) return "Pizza";
  if (/\b(soup|chili)\b/.test(n)) return "Soups";
  if (/\b(cake|pie|brownie|dessert|ice cream|cookie|cheesecake)\b/.test(n) && !/\bfruit plate\b/.test(n)) return "Desserts";
  if (/\b(lo mein|alfredo|aglio|ramen|rice bowl|mac|bowl|taco|burrito|enchilada|quesadilla|fajita|curry|pasta|noodle)\b/.test(n)) return "Entrees";
  if (/roasted vegetables/.test(n)) return "Entrees";
  if (/\b(pretzel|dip|drummies|wings?|sprouts|chips|salsa|poutine|nacho|fries|tots|appetizer|starter)\b/.test(n)) return "Appetizers";
  if (/\b(wrap|pita)\b/.test(n) && !/pita chips/.test(n)) return "Wraps & Pitas";
  if (/\bfalafel\b/.test(n) && !/\bburger\b/.test(nm)) return "Wraps & Pitas";
  if (/\b(burger|sandwich|nugwich|philly|cheese\s*steak|b\.?l\.?t)\b/.test(n)) return "Burgers & Sandwiches";
  if (/\b(salad|panzanella)\b/.test(n)) return "Salads";
  return "Other";
}

export function sortMenuItems(items, sort) {
  const copy = items.slice();
  if (sort === "az") copy.sort((a, b) => a.item.localeCompare(b.item, "en") || String(a.size || "").localeCompare(b.size || "", "en"));
  else if (sort === "price") {
    copy.sort((a, b) => {
      if (a.price == null && b.price == null) return a.item.localeCompare(b.item, "en");
      if (a.price == null) return 1;
      if (b.price == null) return -1;
      return a.price - b.price || a.item.localeCompare(b.item, "en");
    });
  }
  return copy;
}

export function groupBySubcategory(items, category, { hideStale = false, sort = "menu" } = {}) {
  const list = (hideStale ? items.filter((i) => !i.stale) : items.slice());
  const bags = new Map();
  for (const it of list) {
    const sub = it.subcategory || itemSubcategory(it, category || it.category) || "";
    const key = sub || "";
    if (!bags.has(key)) bags.set(key, []);
    bags.get(key).push(it);
  }
  const keys = [...bags.keys()];
  const ordered = FOOD_SUB_ORDER.filter((k) => bags.has(k)).concat(keys.filter((k) => k && !FOOD_SUB_ORDER.includes(k))).concat(keys.filter((k) => !k));
  return ordered.filter((k, i) => ordered.indexOf(k) === i && bags.has(k)).map((name) => ({ name, items: sortMenuItems(bags.get(name), sort) }));
}
