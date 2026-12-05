// Parse a pasted menu or Workers AI output into a review list. Nothing is saved until the owner confirms.
export const MENU_CATS = ["food", "beer", "wine", "cocktail", "spirits", "NA", "special"];
const CAT_SET = new Set(MENU_CATS);
const AI_TEXT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const AI_VISION_MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";

const SYSTEM = "You copy restaurant menu items out of text or a photo. Only list items that appear, with the exact name as written and the price exactly as written (number only, no $). Never guess or invent. category is one of: food, beer, wine, cocktail, spirits, NA, special.";

export function guessCategory(item, size = "") {
  const s = `${item} ${size}`.toLowerCase();
  if (/\b(ipa|pilsner|stout|porter|lager|ale|sour|ciders?|draft|draught|beer|brew|wheat|witbier|kolsch|kölsch|hefeweizen)\b/.test(s)) return "beer";
  if (/\b(wine|cabernet|chardonnay|pinot|merlot|prosecco|ros[eé]|riesling|sauvignon|malbec|brut)\b/.test(s)) return "wine";
  if (/\b(cocktail|margarita|martini|mojito|negroni|old fashioned|daiquiri|mule|spritz|paloma|sour)\b/.test(s) && !/\b(berliner|gose|ale sour|kettle sour)\b/.test(s)) return "cocktail";
  if (/\b(whiskey|whisky|bourbon|vodka|tequila|mezcal|gin|rum|brandy|cognac|shots?|spirits?)\b/.test(s)) return "spirits";
  if (/\b(soda|coke|pepsi|sprite|mocktail|na beer|non-?alc|iced tea|lemonade|coffee|tea|water|juice)\b/.test(s)) return "NA";
  if (/\b(flight|tasting|pair(ing)?|buffet|package|open bar|treehouse)\b/.test(s)) return "special";
  return "food";
}

export function parsePrice(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 && v < 10000 ? Math.round(v * 100) / 100 : null;
  const m = String(v).replace(/,/g, "").match(/(\d+(?:\.\d{1,2})?)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 && n < 10000 ? Math.round(n * 100) / 100 : null;
}

export function normalizeExtractedItems(raw) {
  const out = [];
  const seen = new Set();
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!r || typeof r !== "object") continue;
    const item = String(r.item || r.name || "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (item.length < 2) continue;
    const size = String(r.size || "").replace(/\s+/g, " ").trim().slice(0, 40);
    let category = String(r.category || "").trim();
    if (category === "na") category = "NA";
    if (!CAT_SET.has(category)) category = guessCategory(item, size);
    const price = parsePrice(r.price);
    const description = String(r.description || "").replace(/\s+/g, " ").trim().slice(0, 300);
    const key = `${category}\t${item.toLowerCase()}\t${size.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ item, category, size, price, description });
  }
  return out;
}

export function parseMenuTextFallback(text) {
  const raw = [];
  let hint = "";
  for (const line of String(text || "").split(/\r?\n/)) {
    const t = line.trim().replace(/^[-*•]\s+/, "");
    if (t.length < 3) continue;
    const section = t.replace(/:$/, "").toLowerCase();
    if (/^(menu|food|appetizers?|starters|entrees?|mains?|desserts?)$/.test(section)) { hint = "food"; continue; }
    if (/^(beers?|drafts?|taps?|on tap|brew list)$/.test(section)) { hint = "beer"; continue; }
    if (/^(wines?)$/.test(section)) { hint = "wine"; continue; }
    if (/^(cocktails?|mixed drinks?)$/.test(section)) { hint = "cocktail"; continue; }
    if (/^(spirits?|liquor|shots?)$/.test(section)) { hint = "spirits"; continue; }
    if (/^(non-?alcoholic|na drinks?|soft drinks?|sodas?)$/.test(section)) { hint = "NA"; continue; }
    if (/^(specials?|packages?)$/.test(section)) { hint = "special"; continue; }
    const m = t.match(/^(.*?)(?:\s{2,}|\s+[–—-]\s+|\s+)\$\s*(\d+(?:\.\d{1,2})?)\s*$/);
    if (!m) continue;
    let name = m[1].trim().replace(/[.,;:]+$/, "");
    if (name.length < 2 || /^\d+$/.test(name)) continue;
    let size = "";
    const sm = name.match(/^(.*?)\s*[\(–—-]\s*(\d+\s?(?:oz|oz\.|ounce|ounces|ml|l|pint|glass|pour|each)s?)\s*\)?\s*$/i);
    if (sm) { name = sm[1].trim(); size = sm[2].trim(); }
    const guessed = guessCategory(name, size);
    raw.push({ item: name, size, price: Number(m[2]), category: guessed !== "food" ? guessed : (hint || "food") });
  }
  return normalizeExtractedItems(raw);
}

export function slugId(name) {
  const s = String(name || "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return s || "competitor";
}

export async function uniqueCompetitorId(db, name) {
  const base = slugId(name);
  let id = base, n = 2;
  while (await db.prepare("SELECT id FROM competitors WHERE id = ?").bind(id).first()) {
    id = `${base.slice(0, 36)}-${n++}`;
  }
  return id;
}

function asItems(res) {
  let d = res?.response ?? res?.result ?? res;
  if (typeof d === "string") {
    const m = d.match(/\{[\s\S]*\}/);
    try { d = m ? JSON.parse(m[0]) : null; } catch { d = null; }
  }
  const items = d?.items;
  return Array.isArray(items) ? items : [];
}

export async function aiExtractFromText(env, text) {
  if (!env.AI || !text) return [];
  const chunks = [];
  for (let i = 0; i < text.length && chunks.length < 5; i += 9000) chunks.push(text.slice(i, i + 9000));
  const out = [];
  for (const chunk of chunks) {
    try {
      const r = await env.AI.run(AI_TEXT_MODEL, {
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: `Menu text:\n"""\n${chunk}\n"""\nReturn JSON {"items":[{"item":"","price":0,"size":"","category":"food","description":""}]}. Use null for a missing price.` }
        ],
        response_format: { type: "json_schema", json_schema: { type: "object", properties: { items: { type: "array", items: { type: "object", properties: { item: { type: "string" }, price: { type: ["number", "null"] }, size: { type: "string" }, category: { type: "string" }, description: { type: "string" } }, required: ["item", "price"] } } }, required: ["items"] } },
        max_tokens: 3000,
        temperature: 0
      });
      out.push(...asItems(r));
    } catch (e) {
      console.warn("menu text extract failed", String(e && e.message || e).slice(0, 200));
    }
  }
  return normalizeExtractedItems(out);
}

export async function aiExtractFromImage(env, bytes, mime, name) {
  if (!env.AI || !bytes) return [];
  if (mime === "application/pdf" && typeof env.AI.toMarkdown === "function") {
    try {
      const res = await env.AI.toMarkdown([{ name: name || "menu.pdf", blob: new Blob([bytes], { type: mime }) }]);
      const r = Array.isArray(res) ? res[0] : res;
      const text = r && r.format !== "error" ? String(r.data || "") : "";
      if (text) return aiExtractFromText(env, text);
    } catch (e) {
      console.warn("menu pdf extract failed", String(e && e.message || e).slice(0, 200));
    }
    return [];
  }
  try {
    const r = await env.AI.run(AI_VISION_MODEL, {
      prompt: `${SYSTEM}\nRead every item and price on this menu photo. Return JSON {"items":[{"item":"","price":0,"size":"","category":"food","description":""}]}. Use null for a missing price. No commentary.`,
      image: [...new Uint8Array(bytes)],
      max_tokens: 3000,
      temperature: 0
    });
    return normalizeExtractedItems(asItems(r));
  } catch (e) {
    console.warn("menu photo extract failed", String(e && e.message || e).slice(0, 200));
    return [];
  }
}

export async function extractMenu(env, { text, bytes, mime, filename }) {
  let items = [];
  let via = "";
  if (bytes && bytes.byteLength) {
    items = await aiExtractFromImage(env, bytes, mime || "image/jpeg", filename);
    via = items.length ? "ai-photo" : "";
  }
  if (!items.length && text) {
    items = await aiExtractFromText(env, text);
    via = items.length ? "ai-text" : via;
  }
  if (!items.length && text) {
    items = parseMenuTextFallback(text);
    via = items.length ? "text-pass" : via;
  }
  return { items, via };
}
