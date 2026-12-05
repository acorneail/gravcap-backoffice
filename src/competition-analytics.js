// Pure helpers for the Competition overview: price and event charts, source flags, and GravCap-vs-competitor matching.
// Our menu is used only when pos_menu.source is "square". The fixture/example catalog is never treated as GravCap's prices.

export const DRINK_CATS = ["beer", "wine", "cocktail", "spirits", "NA"];
export const CAT_ORDER = ["food", "beer", "wine", "cocktail", "spirits", "NA", "special"];
export const CAT_LABEL = { food: "Food", beer: "Beer", wine: "Wine", cocktail: "Cocktails", spirits: "Spirits", NA: "Non-alcoholic drinks", special: "Specials and packages" };
export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]; // 0 = Monday

export const GRAVCAP_ID = "gravcap";
export const GRAVCAP_NAME = "GravCap";
export const GRAVCAP_COLOR = "#1f3a2a"; // brand forest; never used for a competitor
export const COLOR_BY_ID = {
  gravcap: GRAVCAP_COLOR,
  homegrown: "#c4a35a",
  victorias: "#8a2b12",
  sullivans: "#4a6a8a",
  "casa-real": "#6b4300",
  "24th-street": "#3d6b52",
  "oxford-tap": "#7a5a8a"
};
// Palette for new competitors. Forest is reserved for GravCap.
export const COLOR_PALETTE = ["#c4a35a", "#8a2b12", "#4a6a8a", "#6b4300", "#3d6b52", "#7a5a8a", "#b85c38", "#2a6f6f", "#8b3a62", "#4a5c2e", "#c47a3a", "#3a4a7a"];

export function chartColor(id, stored) {
  if (id === GRAVCAP_ID) return GRAVCAP_COLOR;
  const c = String(stored || "").trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(c) && c !== GRAVCAP_COLOR) return c;
  if (COLOR_BY_ID[id]) return COLOR_BY_ID[id];
  let h = 0;
  for (const ch of String(id || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLOR_PALETTE[h % COLOR_PALETTE.length];
}

export function nextChartColor(used) {
  const u = new Set([GRAVCAP_COLOR, ...used].map((c) => String(c || "").toLowerCase()));
  return COLOR_PALETTE.find((c) => !u.has(c.toLowerCase())) || COLOR_PALETTE[u.size % COLOR_PALETTE.length];
}

export const THIRD_PARTY_HOSTS = /(?:^|\.)(yelp\.com|doordash\.com|selbymenu\.com|tacotuesday\.com|romeoobserver\.com)$/i;

const STOP = new Set(["the", "a", "an", "and", "or", "of", "with", "in", "on", "for", "to", "our", "your", "hot", "cold", "fresh", "homemade", "classic", "style", "house", "item", "order"]);
const SYN = [
  ["burger", "burgers"],
  ["wing", "wings"],
  ["taco", "tacos"],
  ["nacho", "nachos"],
  ["pizza", "pizzas"],
  ["salad", "salads"],
  ["sandwich", "sandwiches", "wrap", "wraps"],
  ["pretzel", "pretzels"],
  ["salmon"],
  ["fish", "cod", "whitefish", "haddock"],
  ["chicken"],
  ["mac", "macaroni"],
  ["fries"],
  ["ipa"],
  ["lager"],
  ["stout"],
  ["sour"],
  ["cider"],
  ["margarita", "margaritas"],
  ["martini"],
  ["oldfashioned"],
  ["wine"],
  ["beer"],
  ["mimosa"],
  ["spritz"],
  ["quesadilla"],
  ["soup"],
  ["brunch"]
];

export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

export function staleCutoffIso(now = new Date(), tz = "America/Detroit") {
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now).split("-").map(Number);
  const yy = y - 3;
  const dim = new Date(Date.UTC(yy, m, 0)).getUTCDate();
  return `${yy}-${String(m).padStart(2, "0")}-${String(Math.min(d, dim)).padStart(2, "0")}`;
}

export function flagSource(url, date, description = "", now = new Date()) {
  const host = hostOf(url);
  const third_party = !!(host && THIRD_PARTY_HOSTS.test(host)) || /third-party|yelp|doordash|selby/i.test(description || "");
  const stale = !!(date && date < staleCutoffIso(now));
  return { host, third_party, stale };
}

export function shapeMenuItem(r) {
  const flags = flagSource(r.source_url, r.source_date, r.description);
  return {
    id: r.id, competitor_id: r.competitor_id, category: r.category, item: r.item, description: r.description || "", size: r.size || "",
    price: r.price === null || r.price === undefined ? null : Number(r.price),
    source_url: r.source_url || "", source_date: r.source_date || "", ...flags
  };
}

export function mean(nums) {
  return nums.length ? nums.reduce((s, n) => s + n, 0) / nums.length : null;
}

export function priceStats(items) {
  const prices = items.map((i) => i.price).filter((p) => p !== null && Number.isFinite(p));
  if (!prices.length) return { n: items.length, priced: 0, avg: null, min: null, max: null };
  return { n: items.length, priced: prices.length, avg: mean(prices), min: Math.min(...prices), max: Math.max(...prices) };
}

function mon0FromIso(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || "")) return null;
  const [y, m, d] = iso.split("-").map(Number);
  const js = new Date(Date.UTC(y, m - 1, d, 17)).getUTCDay(); // noon Eastern is UTC 17 in winter; weekday is the same
  return (js + 6) % 7;
}

export function weekdaysFromEvent(e) {
  const set = new Set();
  const rule = e.rule && typeof e.rule === "object" ? e.rule : (typeof e.rule === "string" ? safeJson(e.rule) : null);
  if (rule?.type === "nth" && Number.isInteger(rule.weekday)) set.add(rule.weekday);
  if (rule?.type === "thanksgiving") set.add(3);
  if (rule?.type === "easter") set.add(6);
  const dates = e.dates && typeof e.dates === "object" && !Array.isArray(e.dates) ? e.dates : safeJson(e.dates, {});
  for (const list of Object.values(dates || {})) {
    if (Array.isArray(list)) for (const s of list) { const d = mon0FromIso(s); if (d !== null) set.add(d); }
  }
  const t = String(e.timing || "");
  WEEKDAYS.forEach((name, i) => {
    if (new RegExp(`\\b${name}s?\\b`, "i").test(t)) set.add(i);
  });
  return [...set].sort((a, b) => a - b);
}

export function cadence(e) {
  const t = String(e.timing || "").toLowerCase();
  if (e.pattern === "annual") return { per_month: 1 / 12, label: "annual", series: false };
  if (/\bmonthly|about monthly\b/.test(t)) return { per_month: 1, label: "monthly", series: true };
  if (/\bweekly\b/.test(t) || /\bevery\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)/i.test(e.timing || "")) {
    const named = WEEKDAYS.filter((n) => new RegExp(`\\b${n}s?\\b`, "i").test(e.timing || "")).length;
    const n = Math.max(named, 1);
    return { per_month: n * (52 / 12), label: n > 1 ? "weekly (several days)" : "weekly", series: true };
  }
  if (/\bseveral times a year|a few times|occasional\b/.test(t)) return { per_month: 0.33, label: "several times a year", series: true };
  const years = Array.isArray(e.years) ? e.years.length : (typeof e.years === "string" ? (safeJson(e.years, []) || []).length : 0);
  const occ = Number(e.occurrences) || 0;
  if (years >= 2 && occ) return { per_month: Math.min(occ / years / 12, 8), label: "average from history", series: true };
  return { per_month: 0.5, label: "occasional", series: true };
}

export const emptyFilters = () => ({ competitors: [], categories: [], price_min: null, price_max: null, event_types: [], weekdays: [], date_from: "", date_to: "" });

export function applyItemFilters(items, f) {
  return items.filter((i) => {
    if (f.competitors?.length && !f.competitors.includes(i.competitor_id)) return false;
    if (f.categories?.length && !f.categories.includes(i.category)) return false;
    if (f.price_min != null && (i.price === null || i.price < f.price_min)) return false;
    if (f.price_max != null && (i.price === null || i.price > f.price_max)) return false;
    return true;
  });
}

export function applyEventFilters(events, f, { upcoming = false } = {}) {
  return events.filter((e) => {
    if (f.competitors?.length && !f.competitors.includes(e.competitor_id)) return false;
    if (f.event_types?.length) {
      const typ = upcoming ? (e.category || e.event_type || "") : (e.event_type || "");
      if (!f.event_types.includes(typ)) return false;
    }
    if (f.weekdays?.length) {
      const days = upcoming ? [mon0FromIso(e.start_date)].filter((d) => d !== null) : weekdaysFromEvent(e);
      if (!days.some((d) => f.weekdays.includes(d))) return false;
    }
    if (upcoming) {
      if (f.date_from && e.start_date && e.start_date < f.date_from) return false;
      if (f.date_to && e.start_date && e.start_date > f.date_to) return false;
    }
    return true;
  });
}

function rowFor(c, its, rec, up, { placeholder = false } = {}) {
  const drinks = its.filter((i) => DRINK_CATS.includes(i.category));
  const series = rec.filter((e) => cadence(e).series);
  const per_month = rec.reduce((s, e) => s + cadence(e).per_month, 0);
  return {
    id: c.id, name: c.name, color: chartColor(c.id, c.chart_color),
    placeholder: !!placeholder,
    menu: priceStats(its),
    drinks: priceStats(drinks),
    food: priceStats(its.filter((i) => i.category === "food")),
    pct_priced: its.length ? (its.filter((i) => i.price !== null).length / its.length) * 100 : null,
    food_n: its.filter((i) => i.category === "food").length,
    drink_n: drinks.length,
    special_n: its.filter((i) => i.category === "special").length,
    events_per_month: rec.length ? per_month : 0,
    recurrence_pct: rec.length ? (series.length / rec.length) * 100 : null,
    recurring_n: rec.length,
    series_n: series.length,
    upcoming_n: up.length,
    third_party_priced: its.filter((i) => i.price !== null && i.third_party).length,
    stale_priced: its.filter((i) => i.price !== null && i.stale).length
  };
}

export function ourItemsAsMenu(ourMenu) {
  if (!ourMenu || !ourMenu.available) return [];
  return (ourMenu.items || []).map((i) => ({
    competitor_id: GRAVCAP_ID,
    category: i.bucket || ourCategoryBucket(i.category),
    item: i.name,
    size: i.size || "",
    price: i.price,
    third_party: false,
    stale: false
  }));
}

export function buildCharts(items, recurring, upcoming, competitors, opts = {}) {
  const byComp = competitors.map((c) => rowFor(
    c,
    items.filter((i) => i.competitor_id === c.id),
    recurring.filter((e) => e.competitor_id === c.id),
    upcoming.filter((e) => e.competitor_id === c.id)
  ));
  const ourMenu = opts.ourMenu || null;
  const gcItems = ourItemsAsMenu(ourMenu);
  const gcRec = opts.gravcapRecurring || [];
  const gcUp = opts.gravcapUpcoming || [];
  const gcPlaceholder = !ourMenu || !ourMenu.available;
  byComp.unshift(rowFor(
    { id: GRAVCAP_ID, name: GRAVCAP_NAME, chart_color: GRAVCAP_COLOR },
    gcItems,
    gcRec,
    gcUp,
    { placeholder: gcPlaceholder }
  ));
  const drinkByType = CAT_ORDER.filter((c) => DRINK_CATS.includes(c)).map((category) => {
    const its = items.filter((i) => i.category === category);
    return { category, ...priceStats(its) };
  }).filter((r) => r.n);
  const itemsByCategory = CAT_ORDER.map((category) => ({
    category, n: items.filter((i) => i.category === category).length, priced: items.filter((i) => i.category === category && i.price !== null).length
  })).filter((r) => r.n);
  const weekday = WEEKDAYS.map((name, i) => ({
    day: i, name,
    recurring: recurring.filter((e) => weekdaysFromEvent(e).includes(i)).length,
    upcoming: upcoming.filter((e) => mon0FromIso(e.start_date) === i).length
  }));
  const notes = [];
  const gc = byComp.find((r) => r.id === GRAVCAP_ID);
  if (gc && gc.placeholder) notes.push("GravCap: connect Square to compare.");
  for (const r of byComp) {
    if (r.id === GRAVCAP_ID && r.placeholder) continue;
    if (r.drinks.priced === 0) notes.push(`${r.name}: no walk-in drink prices posted (${r.drinks.n} drinks listed).`);
    else if (r.drinks.priced < r.drinks.n) notes.push(`${r.name}: drink prices on ${r.drinks.priced} of ${r.drinks.n} drinks.`);
    if (r.third_party_priced) notes.push(`${r.name}: ${r.third_party_priced} priced item${r.third_party_priced === 1 ? "" : "s"} from a third-party listing.`);
    if (r.stale_priced) notes.push(`${r.name}: ${r.stale_priced} priced item${r.stale_priced === 1 ? "" : "s"} from a source older than 3 years.`);
  }
  const weekdaySeries = byComp.map((r) => ({
    id: r.id, name: r.name, color: r.color,
    recurring: weekday.map((d) => {
      const rec = r.id === GRAVCAP_ID ? gcRec : recurring.filter((e) => e.competitor_id === r.id);
      return rec.filter((e) => weekdaysFromEvent(e).includes(d.day)).length;
    }),
    upcoming: weekday.map((d) => {
      const up = r.id === GRAVCAP_ID ? gcUp : upcoming.filter((e) => e.competitor_id === r.id);
      return up.filter((e) => mon0FromIso(e.start_date) === d.day).length;
    })
  }));
  const drinkCatsUsed = CAT_ORDER.filter((c) => DRINK_CATS.includes(c)).filter((c) => drinkByType.some((t) => t.category === c) || gcItems.some((i) => i.category === c));
  const drinkByTypeSeries = {
    categories: drinkCatsUsed.length ? drinkCatsUsed : drinkByType.map((t) => t.category),
    series: byComp.map((r) => {
      const its = r.id === GRAVCAP_ID ? gcItems : items.filter((i) => i.competitor_id === r.id);
      return {
        id: r.id, name: r.name, color: r.color, placeholder: r.placeholder,
        avg: (drinkCatsUsed.length ? drinkCatsUsed : drinkByType.map((t) => t.category)).map((c) => priceStats(its.filter((i) => i.category === c)).avg),
        priced: (drinkCatsUsed.length ? drinkCatsUsed : drinkByType.map((t) => t.category)).map((c) => priceStats(its.filter((i) => i.category === c)).priced)
      };
    })
  };
  const countCats = CAT_ORDER.filter((c) => itemsByCategory.some((t) => t.category === c) || gcItems.some((i) => i.category === c));
  const itemsByCategorySeries = {
    categories: countCats.length ? countCats : itemsByCategory.map((t) => t.category),
    series: byComp.map((r) => {
      const its = r.id === GRAVCAP_ID ? gcItems : items.filter((i) => i.competitor_id === r.id);
      const cats = countCats.length ? countCats : itemsByCategory.map((t) => t.category);
      return {
        id: r.id, name: r.name, color: r.color, placeholder: r.placeholder,
        n: cats.map((c) => its.filter((i) => i.category === c).length),
        priced: cats.map((c) => its.filter((i) => i.category === c && i.price !== null).length)
      };
    })
  };
  return { byCompetitor: byComp, drinkByType, itemsByCategory, weekday, weekdaySeries, drinkByTypeSeries, itemsByCategorySeries, notes };
}

export function ourCategoryBucket(squareCategory) {
  const s = String(squareCategory || "").toLowerCase();
  if (/\bbeer|draft|tap list|cider\b/.test(s)) return "beer";
  if (/\bwine\b/.test(s)) return "wine";
  if (/\bcocktail|spirits|liquor|shot\b/.test(s)) return "cocktail";
  if (/\bnon-?alc|soda|soft drink|na beverage|mocktail\b/.test(s)) return "NA";
  if (/\bmerch|retail|gift|apparel\b/.test(s)) return "special";
  return "food";
}

export function readOurMenu(row) {
  if (!row || row.source !== "square") {
    return {
      available: false,
      source: row?.source || null,
      fetched_at: row?.fetched_at || null,
      items: [],
      reason: row?.source === "example"
        ? "Square is still in fixture mode. The only catalog in the back office is the example menu used for testing, and those prices are not GravCap's."
        : "There's no Square catalog in the back office yet, so we don't have GravCap's real menu prices to compare."
    };
  }
  let menu;
  try { menu = JSON.parse(row.json); } catch { return { available: false, source: "square", fetched_at: row.fetched_at, items: [], reason: "The saved Square catalog couldn't be read." }; }
  const items = [];
  for (const it of menu.items || []) {
    const variations = (it.variations || []).filter((v) => !v.variable && v.price_cents !== null && v.price_cents !== undefined);
    if (!variations.length) continue;
    for (const v of variations) {
      const size = (v.name && v.name !== "Regular") ? v.name : "";
      items.push({
        id: variations.length > 1 ? `${it.id}::${v.id}` : it.id,
        item_id: it.id, variation_id: v.id, name: it.name, size, category: it.category || "Other",
        bucket: ourCategoryBucket(it.category), price: Number(v.price_cents) / 100, description: it.description || ""
      });
    }
  }
  return { available: true, source: "square", fetched_at: row.fetched_at, items, reason: null };
}

function normTokens(s) {
  const raw = String(s || "").toLowerCase().normalize("NFKD").replace(/old\s*fashioned/g, "oldfashioned").replace(/[^a-z0-9+ ]/g, " ");
  return raw.split(/\s+/).filter((t) => t && t.length > 1 && !STOP.has(t));
}

function synKey(token) {
  for (const group of SYN) if (group.includes(token)) return group[0];
  return token;
}

const STRONG = new Set(SYN.map((g) => g[0]));

export function nameScore(a, b) {
  const ta = new Set(normTokens(a).map(synKey));
  const tb = new Set(normTokens(b).map(synKey));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const score = inter / (ta.size + tb.size - inter);
  const strong = [...ta].some((t) => tb.has(t) && STRONG.has(t));
  return strong ? Math.max(score, 0.5) : score;
}

export function autoMatch(ourItem, competitorItems) {
  return competitorItems
    .filter((c) => c.price !== null && c.category === ourItem.bucket)
    .map((c) => ({ item: c, score: nameScore(`${ourItem.name} ${ourItem.size}`, `${c.item} ${c.size}`) }))
    .filter((x) => x.score >= 0.34)
    .sort((a, b) => b.score - a.score);
}

export function applyMatchOverrides(ourItems, competitorItems, overrides) {
  const key = (ourId, compId) => `${ourId}::${compId}`;
  const statusOf = Object.fromEntries((overrides || []).map((o) => [key(o.our_item_id, o.competitor_item_id), o.status]));
  return ourItems.map((ours) => {
    const auto = autoMatch(ours, competitorItems);
    const excluded = new Set();
    const extra = [];
    for (const o of overrides || []) {
      if (o.our_item_id !== ours.id && o.our_item_id !== ours.item_id) continue;
      if (o.status === "rejected") excluded.add(o.competitor_item_id);
      if (o.status === "confirmed") {
        const item = competitorItems.find((c) => c.id === o.competitor_item_id);
        if (item && item.price !== null) extra.push({ item, score: 1, confirmed: true });
      }
    }
    const seen = new Set();
    const matches = [];
    for (const m of [...extra, ...auto]) {
      if (excluded.has(m.item.id) || seen.has(m.item.id)) continue;
      seen.add(m.item.id);
      const st = statusOf[key(ours.id, m.item.id)] || statusOf[key(ours.item_id, m.item.id)] || "auto";
      if (st === "rejected") continue;
      matches.push({ ...m, status: st === "confirmed" ? "confirmed" : "auto" });
    }
    return { ours, matches };
  });
}

export function marketRows(paired) {
  return paired.map(({ ours, matches }) => {
    const prices = matches.map((m) => m.item.price);
    const stats = prices.length ? { n: prices.length, avg: mean(prices), min: Math.min(...prices), max: Math.max(...prices) } : { n: 0, avg: null, min: null, max: null };
    const diff = stats.avg !== null ? ours.price - stats.avg : null;
    const pct = diff !== null && stats.avg ? (diff / stats.avg) * 100 : null;
    const flags = [];
    if (matches.some((m) => m.item.third_party)) flags.push("third-party");
    if (matches.some((m) => m.item.stale)) flags.push("stale");
    return { ours, matches, n: stats.n, avg: stats.avg, min: stats.min, max: stats.max, diff, pct, flags };
  });
}

export function marketSummary(rows) {
  const matched = rows.filter((r) => r.n > 0);
  const below = matched.filter((r) => r.diff !== null && r.diff < 0);
  const above = matched.filter((r) => r.diff !== null && r.diff > 0);
  const even = matched.filter((r) => r.diff === 0);
  return {
    our_items: rows.length,
    matched: matched.length,
    unmatched: rows.length - matched.length,
    below: below.length,
    above: above.length,
    even: even.length,
    pct_below: matched.length ? (below.length / matched.length) * 100 : null
  };
}

function safeJson(s, fallback = null) {
  if (s && typeof s === "object") return s;
  try { return JSON.parse(s) ?? fallback; } catch { return fallback; }
}
