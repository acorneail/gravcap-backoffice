// Competition: overview analytics (Chart.js bars, doughnuts, line, range) and compact multi-column competitor menus.
import { api, esc, toast } from "./common.js";

const $v = document.getElementById("coView");
const CAT_LABEL = { food: "Food", beer: "Beer", wine: "Wine", cocktail: "Cocktails", spirits: "Spirits", NA: "Non-alcoholic drinks", special: "Specials and packages" };
const CAT_SHORT = { food: "Food", beer: "Beer", wine: "Wine", cocktail: "Cocktails", spirits: "Spirits", NA: "NA", special: "Specials" };
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const FOREST = "#1f3a2a", GOLD = "#c4a35a", SLATE = "#4a6a8a";
const CAT_OPTS = Object.entries(CAT_LABEL).map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
const usd = (n) => (n === null || n === undefined || Number.isNaN(n) ? "—" : `$${Number(n).toFixed(2)}`);
const pct = (n) => (n === null || n === undefined || Number.isNaN(n) ? "—" : `${n >= 0 ? "+" : ""}${Number(n).toFixed(0)}%`);
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
const dateText = (iso) => { const d = /^\d{4}-\d{2}-\d{2}$/.test(iso || "") ? new Date(`${iso}T12:00:00`) : null; return d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : (iso || ""); };
const shortName = (n) => n.replace(/^The /, "").replace(/ Authentic Mexican Restaurant/, "").replace(/ Brewing Company/, "").replace(/ Sports Tavern/, "").replace(/ Public House/, "");

let DATA = null;
let FILTER = { competitor: [], category: [], price_min: "", price_max: "", event_type: [], weekday: [], date_from: "", date_to: "" };
let CHARTS = [];
let REVIEW = null;
let DETAIL = null;
let MENU_VIEW = { hideStale: false, sort: "menu" };
const ChartLib = typeof window !== "undefined" ? window.Chart : undefined;

function drinkLine(c) {
  if (!c.alcohol && !c.drinks) return "No drinks listed";
  if (!c.alcohol_priced && !c.drinks_priced) return `<b>0 of ${c.drinks}</b> drinks priced`;
  return `<b>${c.drinks_priced} of ${c.drinks}</b> drinks priced`;
}

function qs() {
  const p = new URLSearchParams();
  if (FILTER.competitor.length) p.set("competitor", FILTER.competitor.join(","));
  if (FILTER.category.length) p.set("category", FILTER.category.join(","));
  if (FILTER.price_min !== "") p.set("price_min", FILTER.price_min);
  if (FILTER.price_max !== "") p.set("price_max", FILTER.price_max);
  if (FILTER.event_type.length) p.set("event_type", FILTER.event_type.join(","));
  if (FILTER.weekday.length) p.set("weekday", FILTER.weekday.join(","));
  if (FILTER.date_from) p.set("date_from", FILTER.date_from);
  if (FILTER.date_to) p.set("date_to", FILTER.date_to);
  const s = p.toString();
  return s ? `?${s}` : "";
}

function evRow(e, withWho) {
  const when = e.date_text || dateText(e.start_date) || e.timing || "";
  const who = withWho && e.competitor_name ? `${shortName(e.competitor_name)} · ` : "";
  const typ = e.event_type || e.category || "";
  const name = e.page_url || e.fb_url ? `<a href="${esc(e.page_url || e.fb_url)}" target="_blank" rel="noopener noreferrer">${esc(e.name)}</a>` : esc(e.name);
  return `<div class="co-ev-row"><b>${name}</b><span>${esc(who)}${esc([typ, when].filter(Boolean).join(" · "))}</span></div>`;
}

function ourVs(d) {
  if (!d.our_menu.available) {
    return `<section class="co-sec co-vs" id="coVs"><h2>Our prices vs theirs</h2>
      <p class="co-missing">${esc(d.our_menu.reason)} This fills in once the real Square catalog is connected. Competitor analytics below still use posted public prices.</p></section>`;
  }
  const s = d.vs.summary || { our_items: 0, matched: 0, unmatched: 0, below: 0, above: 0, pct_below: null };
  const rows = (d.vs.rows || []).map((r) => {
    const side = r.diff === null ? "" : r.diff < 0 ? "below" : r.diff > 0 ? "above" : "";
    const flags = r.flags.map((f) => `<span class="co-flag">${esc(f)}</span>`).join(" ");
    const matches = r.matches.map((m) => {
      const who = shortName((d.competitors.find((c) => c.id === m.competitor_id) || {}).name || m.competitor_id);
      return `<div class="co-mini">${esc(who)} · ${esc(m.item)}${m.size ? ` · ${esc(m.size)}` : ""} · ${usd(m.price)} · ${m.status}${m.third_party || m.stale ? ` · ${[m.third_party ? "third-party" : "", m.stale ? "stale" : ""].filter(Boolean).join(", ")}` : ""}
        <button type="button" class="co-expand" data-match="${esc(r.our.id)}" data-cid="${m.id}" data-status="${m.status === "confirmed" ? "rejected" : "confirmed"}">${m.status === "confirmed" ? "Remove confirm" : "Confirm"}</button>
        ${m.status !== "rejected" ? `<button type="button" class="co-expand" data-match="${esc(r.our.id)}" data-cid="${m.id}" data-status="rejected">Not a match</button>` : ""}</div>`;
    }).join("");
    return `<tr>
      <td><b>${esc(r.our.name)}</b>${r.our.size ? ` <span class="co-sz">· ${esc(r.our.size)}</span>` : ""}<div class="co-mini">${esc(r.our.category)} · our ${usd(r.our.price)}</div>
        <details><summary>Matches (n=${r.n})</summary>${matches || "<p class='co-empty'>No comparable priced item.</p>"}</details></td>
      <td class="num">${usd(r.avg)}</td>
      <td class="num">${usd(r.min)}–${usd(r.max)}</td>
      <td class="num ${side}">${r.diff === null ? "—" : `${r.diff > 0 ? "+" : ""}${usd(r.diff)} (${pct(r.pct)})`}${flags}</td>
    </tr>`;
  }).join("");
  return `<section class="co-sec co-vs" id="coVs"><h2>Our prices vs theirs</h2>
    <p class="co-vs-lead">${s.pct_below === null ? "Matched to comparable competitor dishes. You can confirm or reject a match." : `<b>${Number(s.pct_below).toFixed(0)}% of our matched items are priced below the competitor average</b> (${s.below} of ${s.matched}).`}</p>
    <div class="co-vs-sum">
      <div class="co-stat"><b>${s.our_items}</b><span>Our priced items</span></div>
      <div class="co-stat"><b>${s.matched}</b><span>With a match</span></div>
      <div class="co-stat below"><b>${s.pct_below === null ? "—" : `${Number(s.pct_below).toFixed(0)}%`}</b><span>Below their average</span></div>
      <div class="co-stat above"><b>${s.above}</b><span>Above their average</span></div>
    </div>
    <div class="wrap-scroll"><table class="co-table"><thead><tr><th>Our item</th><th class="num">Their avg</th><th class="num">Their range</th><th class="num">Difference</th></tr></thead><tbody>${rows || `<tr><td colspan="4" class="co-empty">No items in this filter.</td></tr>`}</tbody></table></div>
  </section>`;
}

function chips(name, opts, chosen) {
  return `<div class="co-chips" data-f="${name}">${opts.map(([v, l]) => `<button type="button" class="co-chip${chosen.map(String).includes(String(v)) ? " on" : ""}" data-v="${esc(v)}">${esc(l)}</button>`).join("")}</div>`;
}

function filtersBar(d) {
  const comps = d.competitors.map((c) => [c.id, shortName(c.name)]);
  const cats = Object.entries(CAT_LABEL);
  const types = [...new Set(d.recurring_events.map((e) => e.event_type).concat(d.upcoming_events.map((e) => e.category)).filter(Boolean))].sort().map((t) => [t, t]);
  const days = WEEKDAYS.map((n, i) => [String(i), n]);
  return `<div class="co-filters">
    <label>Competitor${chips("competitor", comps, FILTER.competitor)}</label>
    <label>Category${chips("category", cats, FILTER.category)}</label>
    <label>Event type${chips("event_type", types, FILTER.event_type)}</label>
    <label>Day${chips("weekday", days, FILTER.weekday)}</label>
    <label>Min price <input data-f="price_min" type="number" min="0" step="0.01" value="${esc(FILTER.price_min)}" placeholder="$"></label>
    <label>Max price <input data-f="price_max" type="number" min="0" step="0.01" value="${esc(FILTER.price_max)}" placeholder="$"></label>
    <label>From <input data-f="date_from" type="date" value="${esc(FILTER.date_from)}"></label>
    <label>To <input data-f="date_to" type="date" value="${esc(FILTER.date_to)}"></label>
    <button type="button" class="co-reset" data-reset>Clear filters</button>
  </div>`;
}

function killCharts() { for (const c of CHARTS) try { c.destroy(); } catch { /* already gone */ } CHARTS = []; }

function card(title, id) {
  return `<div class="co-chart"><h4>${esc(title)}</h4><div class="co-chart-box"><canvas id="${esc(id)}" role="img" aria-label="${esc(title)}"></canvas></div></div>`;
}

function font() { return { family: getComputedStyle(document.body).fontFamily || "system-ui", size: 11 }; }

function makeChart(id, cfg) {
  const el = document.getElementById(id);
  if (!el || typeof ChartLib === "undefined") return;
  ChartLib.defaults.font.family = font().family;
  ChartLib.defaults.font.size = 11;
  ChartLib.defaults.color = "#3d4a42";
  CHARTS.push(new ChartLib(el, cfg));
}

function moneyTick(v) { return `$${v}`; }
function pctTick(v) { return `${v}%`; }

function barOpts({ money = false, pct = false, beginAtZero = true } = {}) {
  return {
    responsive: true, maintainAspectRatio: false,
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          afterBody: (items) => {
            const n = items[0]?.dataset?.nOf?.[items[0].dataIndex];
            return n != null ? `n = ${n}` : "";
          }
        }
      }
    },
    scales: {
      x: { ticks: { maxRotation: 40, minRotation: 0, autoSkip: false, font: { size: 10 } }, grid: { display: false } },
      y: {
        beginAtZero,
        ticks: { callback: money ? moneyTick : pct ? pctTick : (v) => v },
        grid: { color: "#ece7dc" },
        title: { display: false }
      }
    }
  };
}


function colorsOf(rows) { return rows.map((r) => r.color || "#888888"); }
function priceVal(r, v) { return r.placeholder || v == null || Number.isNaN(v) ? null : v; }
function shortOf(r) { return r.id === "gravcap" ? "GravCap" : shortName(r.name); }

function drawCharts(d) {
  killCharts();
  if (typeof ChartLib === "undefined") return;
  const c = d.charts;
  const rows = c.byCompetitor;
  const labels = rows.map(shortOf);
  const colors = colorsOf(rows);

  makeChart("ch-avg-item", {
    type: "bar",
    data: { labels, datasets: [{ label: "Avg item price", data: rows.map((r) => priceVal(r, r.menu.avg)), nOf: rows.map((r) => r.menu.priced), backgroundColor: colors, borderWidth: 0 }] },
    options: barOpts({ money: true })
  });
  makeChart("ch-avg-drink", {
    type: "bar",
    data: { labels, datasets: [{ label: "Avg drink price", data: rows.map((r) => priceVal(r, r.drinks.avg)), nOf: rows.map((r) => r.drinks.priced), backgroundColor: colors, borderWidth: 0 }] },
    options: barOpts({ money: true })
  });
  makeChart("ch-recurrence", {
    type: "bar",
    data: { labels, datasets: [{ label: "% regular series", data: rows.map((r) => r.recurrence_pct), nOf: rows.map((r) => r.recurring_n), backgroundColor: colors, borderWidth: 0 }] },
    options: barOpts({ pct: true })
  });
  const countSeries = c.itemsByCategorySeries;
  if (countSeries && countSeries.categories.length) {
    makeChart("ch-counts", {
      type: "bar",
      data: {
        labels: countSeries.categories.map((k) => CAT_SHORT[k] || k),
        datasets: countSeries.series.map((ser) => ({
          label: shortOf(ser),
          data: ser.placeholder ? ser.n.map((n) => (n ? n : null)) : ser.n,
          backgroundColor: ser.color,
          borderWidth: 0
        }))
      },
      options: { ...barOpts(), plugins: { legend: { position: "bottom", labels: { boxWidth: 10, font: { size: 10 } } }, tooltip: { mode: "index" } } }
    });
  }
  makeChart("ch-range", {
    type: "bar",
    data: { labels, datasets: [{ label: "Price range", data: rows.map((r) => (r.placeholder || r.menu.min == null ? null : [r.menu.min, r.menu.max])), nOf: rows.map((r) => r.menu.priced), backgroundColor: colors.map((col) => col + "cc"), borderColor: colors, borderWidth: 1 }] },
    options: {
      indexAxis: "y", responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (x) => { const v = x.raw; return Array.isArray(v) ? `$${Number(v[0]).toFixed(0)}–$${Number(v[1]).toFixed(0)}` : ""; }, afterLabel: (x) => { const n = x.dataset.nOf?.[x.dataIndex]; return n != null ? `n = ${n}` : ""; } } } },
      scales: { y: { ticks: { font: { size: 10 } }, grid: { display: false } }, x: { beginAtZero: true, ticks: { callback: moneyTick }, grid: { color: "#ece7dc" }, title: { display: true, text: "Price ($)" } } }
    }
  });
  const wSeries = c.weekdaySeries || [];
  makeChart("ch-weekday", {
    type: "line",
    data: {
      labels: (c.weekday || []).map((r) => (r.name || "").slice(0, 3)),
      datasets: wSeries.map((ser) => ({
        label: shortOf(ser),
        data: ser.recurring,
        borderColor: ser.color,
        backgroundColor: ser.color + "33",
        tension: 0.25, fill: false, pointRadius: 3, borderWidth: ser.id === "gravcap" ? 3 : 2
      }))
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom", labels: { boxWidth: 10, font: { size: 10 } } } }, scales: { x: { grid: { display: false } }, y: { beginAtZero: true, ticks: { stepSize: 1 }, grid: { color: "#ece7dc" }, title: { display: true, text: "Recurring events" } } } }
  });
  makeChart("ch-mix", {
    type: "bar",
    data: {
      labels,
      datasets: [
        { label: "Food", data: rows.map((r) => r.food_n), backgroundColor: rows.map((r) => r.color), borderWidth: 0, stack: "mix" },
        { label: "Drinks", data: rows.map((r) => r.drink_n), backgroundColor: rows.map((r) => r.color + "99"), borderWidth: 0, stack: "mix" },
        { label: "Specials", data: rows.map((r) => r.special_n), backgroundColor: rows.map((r) => r.color + "55"), borderWidth: 0, stack: "mix" }
      ]
    },
    options: { ...barOpts(), plugins: { legend: { position: "bottom", labels: { boxWidth: 10 } }, tooltip: { mode: "index" } }, scales: { x: { stacked: true, ticks: { maxRotation: 40, autoSkip: false, font: { size: 10 } }, grid: { display: false } }, y: { stacked: true, beginAtZero: true, grid: { color: "#ece7dc" } } } }
  });
  makeChart("ch-freq", {
    type: "bar",
    data: { labels, datasets: [{ label: "Events per month", data: rows.map((r) => r.events_per_month), nOf: rows.map((r) => r.recurring_n), backgroundColor: colors, borderWidth: 0 }] },
    options: barOpts()
  });
  const drinkSeries = c.drinkByTypeSeries;
  if (drinkSeries && drinkSeries.categories.length) {
    makeChart("ch-drink-type", {
      type: "bar",
      data: {
        labels: drinkSeries.categories.map((k) => CAT_SHORT[k] || k),
        datasets: drinkSeries.series.map((ser) => ({
          label: shortOf(ser),
          data: ser.avg.map((v, i) => (ser.placeholder ? null : v)),
          nOf: ser.priced,
          backgroundColor: ser.color,
          borderWidth: 0
        }))
      },
      options: { ...barOpts({ money: true }), plugins: { legend: { position: "bottom", labels: { boxWidth: 10, font: { size: 10 } } }, tooltip: { mode: "index" } } }
    });
  }
  makeChart("ch-priced", {
    type: "bar",
    data: { labels, datasets: [{ label: "% priced", data: rows.map((r) => priceVal(r, r.pct_priced)), nOf: rows.map((r) => r.menu.n), backgroundColor: colors, borderWidth: 0 }] },
    options: { ...barOpts({ pct: true }), scales: { ...barOpts({ pct: true }).scales, y: { ...barOpts({ pct: true }).scales.y, max: 100 } } }
  });
}

function charts(d) {
  const notes = (d.charts.notes || []).map((n) => `<li>${esc(n)}</li>`).join("");
  return `<div class="co-charts">
      ${card("Average menu item price", "ch-avg-item")}
      ${card("Average drink price", "ch-avg-drink")}
      ${card("Event recurrence (% regular series)", "ch-recurrence")}
      ${card("Items by category", "ch-counts")}
      ${card("Price range (min–max)", "ch-range")}
      ${card("Recurring events by day of week", "ch-weekday")}
      ${card("Food vs drinks vs specials", "ch-mix")}
      ${card("Event frequency (per month)", "ch-freq")}
      ${card("Average drink price by type", "ch-drink-type")}
      ${card("% of items with a posted price", "ch-priced")}
    </div>
    ${notes ? `<ul class="co-notes">${notes}</ul>` : ""}`;
}

function uploadPanel(d) {
  const opts = [`<option value="">Choose a competitor…</option>`]
    .concat(d.competitors.map((c) => `<option value="${esc(c.id)}"${REVIEW && REVIEW.competitor_id === c.id ? " selected" : ""}>${esc(c.name)}</option>`))
    .concat(`<option value="__new"${REVIEW && REVIEW.competitor_id === "__new" ? " selected" : ""}>New competitor…</option>`)
    .join("");
  const newOn = REVIEW && REVIEW.competitor_id === "__new";
  return `<section class="co-sec co-upload" id="coUpload">
    <h3>Add or update prices <small>photo or pasted text · you review every line before it is saved</small></h3>
    <div class="co-upload-grid">
      <div class="co-upload-form">
        <label>Competitor <select id="coUpComp">${opts}</select></label>
        <div class="co-new" id="coNew"${newOn ? "" : " hidden"}>
          <label>Name <input id="coNewName" value="${esc(REVIEW?.new_name || "")}" placeholder="Business name"></label>
          <label>Kind <input id="coNewKind" value="${esc(REVIEW?.new_kind || "")}" placeholder="Bar, brewpub…"></label>
          <label>Address <input id="coNewAddr" value="${esc(REVIEW?.new_addr || "")}"></label>
          <label>Website <input id="coNewWeb" value="${esc(REVIEW?.new_web || "")}" placeholder="https://"></label>
        </div>
        <div class="co-tabs" role="tablist">
          <button type="button" class="co-tab on" data-up-tab="text">Paste text</button>
          <button type="button" class="co-tab" data-up-tab="photo">Upload a photo</button>
        </div>
        <textarea id="coUpText" rows="7" placeholder="Paste a drink list or menu, one item per line. Example:&#10;House IPA 16oz $6.50&#10;Old Fashioned $11">${esc(REVIEW?.text || "")}</textarea>
        <div id="coUpPhotoWrap" hidden>
          <label class="co-file">Photo of the menu <input id="coUpPhoto" type="file" accept="image/*,application/pdf"></label>
          <p class="co-mini" id="coUpPhotoName"></p>
        </div>
        <div class="co-upload-actions"><button type="button" class="btn" data-extract>Read prices</button></div>
      </div>
      <div class="co-review" id="coReview">${reviewHtml()}</div>
    </div>
  </section>`;
}

function reviewHtml() {
  if (!REVIEW || !REVIEW.items) return `<p class="co-empty">Paste a menu or upload a photo, then read the prices. Nothing is saved until you confirm.</p>`;
  const rows = REVIEW.items.map((it, i) => `<tr data-rev="${i}">
      <td><label class="co-skip"><input type="checkbox" data-rev-skip ${it.skip ? "checked" : ""}> Skip</label></td>
      <td><input data-rev-item value="${esc(it.item)}"></td>
      <td><select data-rev-cat>${Object.entries(CAT_LABEL).map(([v, l]) => `<option value="${v}"${it.category === v ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></td>
      <td><input data-rev-size value="${esc(it.size || "")}" placeholder="size"></td>
      <td><input data-rev-price type="number" min="0" step="0.01" value="${it.price == null ? "" : it.price}" placeholder="—"></td>
    </tr>`).join("");
  return `<p class="co-vs-lead">${esc(REVIEW.via_label || "Check every line before saving.")} <b>${REVIEW.items.length}</b> item${REVIEW.items.length === 1 ? "" : "s"}.</p>
    <div class="wrap-scroll"><table class="co-table co-rev-table"><thead><tr><th></th><th>Item</th><th>Category</th><th>Size</th><th class="num">Price</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="co-upload-actions">
      <button type="button" class="btn btn-outline btn-sm" data-add-row>Add a row</button>
      <label>Save as
        <select id="coUpMode">
          <option value="merge">Add or update these items (keep the rest)</option>
          <option value="replace_category">Replace these categories only</option>
          <option value="replace_all">Replace the whole menu</option>
        </select>
      </label>
      <button type="button" class="btn" data-save-menu>Save prices</button>
    </div>`;
}

function readReviewTable() {
  if (!REVIEW) return;
  REVIEW.items = [...$v.querySelectorAll("tr[data-rev]")].map((tr) => ({
    skip: tr.querySelector("[data-rev-skip]")?.checked || false,
    item: tr.querySelector("[data-rev-item]")?.value.trim() || "",
    category: tr.querySelector("[data-rev-cat]")?.value || "food",
    size: tr.querySelector("[data-rev-size]")?.value.trim() || "",
    price: tr.querySelector("[data-rev-price]")?.value === "" ? null : Number(tr.querySelector("[data-rev-price]").value)
  }));
  const mode = $v.querySelector("#coUpMode");
  if (mode) REVIEW.mode = mode.value;
}

async function extractPrices() {
  const id = $v.querySelector("#coUpComp")?.value || "";
  const text = $v.querySelector("#coUpText")?.value || "";
  const file = $v.querySelector("#coUpPhoto")?.files?.[0];
  const box = $v.querySelector("#coReview");
  if (box) box.innerHTML = `<p class="muted">Reading the menu…</p>`;
  try {
    let data;
    if (file) {
      const fd = new FormData();
      fd.append("photo", file);
      if (text) fd.append("text", text);
      if (id) fd.append("competitor_id", id);
      if (id === "__new") {
        fd.append("name", $v.querySelector("#coNewName")?.value || "");
        fd.append("kind", $v.querySelector("#coNewKind")?.value || "");
        fd.append("address", $v.querySelector("#coNewAddr")?.value || "");
        fd.append("website", $v.querySelector("#coNewWeb")?.value || "");
      }
      data = await api("/api/competition/extract", { method: "POST", body: fd });
    } else {
      const body = { text, competitor_id: id === "__new" ? "" : id };
      if (id === "__new") body.competitor = { name: $v.querySelector("#coNewName")?.value || "", kind: $v.querySelector("#coNewKind")?.value || "", address: $v.querySelector("#coNewAddr")?.value || "", website: $v.querySelector("#coNewWeb")?.value || "" };
      data = await api("/api/competition/extract", { method: "POST", body });
    }
    REVIEW = {
      items: data.items,
      via_label: data.via_label,
      competitor_id: id,
      new_name: $v.querySelector("#coNewName")?.value || data.competitor?.name || "",
      new_kind: $v.querySelector("#coNewKind")?.value || "",
      new_addr: $v.querySelector("#coNewAddr")?.value || "",
      new_web: $v.querySelector("#coNewWeb")?.value || "",
      text,
      mode: "merge"
    };
    if (box) box.innerHTML = reviewHtml();
  } catch (err) {
    if (box) box.innerHTML = `<p class="co-empty">${esc(err.message || "Couldn't read that menu.")}</p>`;
    toast(err.message || "Couldn't read that menu.");
  }
}

async function savePrices() {
  readReviewTable();
  if (!REVIEW?.items?.length) return;
  const id = $v.querySelector("#coUpComp")?.value || "";
  const body = {
    mode: REVIEW.mode || "merge",
    items: REVIEW.items,
    competitor_id: id && id !== "__new" ? id : undefined,
    competitor: id === "__new" ? { name: $v.querySelector("#coNewName")?.value || "", kind: $v.querySelector("#coNewKind")?.value || "", address: $v.querySelector("#coNewAddr")?.value || "", website: $v.querySelector("#coNewWeb")?.value || "" } : undefined
  };
  try {
    const r = await api("/api/competition/menu", { method: "POST", body });
    REVIEW = null;
    toast(`Saved ${r.inserted + r.updated} item${r.inserted + r.updated === 1 ? "" : "s"}.`);
    await showList();
    if (r.competitor_id) location.hash = encodeURIComponent(r.competitor_id);
  } catch (err) {
    toast(err.message || "Couldn't save those prices.");
  }
}

async function showList() {
  killCharts();
  $v.innerHTML = '<p class="muted">Loading…</p>';
  DATA = await api("/api/competition/analytics" + qs());
  const d = DATA;
  const up = d.upcoming_events.map((e) => evRow(e, true)).join("");
  const rec = d.recurring_events.map((e) => evRow(e, true)).join("");
  const cards = `<div class="co-grid">${d.competitors.map((c) => `
    <button type="button" class="co-card" data-id="${esc(c.id)}">
      <h2><span class="co-swatch" style="background:${esc(c.color || "#888")}"></span>${esc(c.name)}</h2>
      <div class="co-kind">${esc(c.kind)}</div>
      <div class="co-stats">
        <div class="co-stat"><b>${c.counts.items}</b><span>Menu items</span></div>
        <div class="co-stat"><b>${c.counts.priced}</b><span>With a price</span></div>
        <div class="co-stat"><b>${c.counts.recurring_events + c.counts.upcoming_events}</b><span>Events (${c.counts.recurring_events} rec. / ${c.counts.upcoming_events} up.)</span></div>
      </div>
      <p class="co-drink">${drinkLine(c.counts)} · pulled ${esc(dateText(c.pulled_at))}</p>
    </button>`).join("")}</div>`;
  $v.innerHTML = `${ourVs(d)}
    <section class="co-sec" id="coAnalytics"><h3>Analytics <small>posted public prices and the Recurring Events calendar · filters update every chart</small></h3>
      ${filtersBar(d)}${charts(d)}</section>
    ${uploadPanel(d)}
    <section class="co-sec"><h3>Upcoming events <small>${d.upcoming_events.length}</small></h3><div class="co-ev">${up || '<p class="co-empty">None listed right now.</p>'}</div></section>
    <section class="co-sec"><h3>Recurring events <small>${d.recurring_events.length} on the calendar</small></h3><div class="co-ev">${rec || '<p class="co-empty">None on the calendar.</p>'}</div></section>
    <section class="co-sec"><h3>Competitors</h3>${cards}</section>`;
  document.title = "Competition · Gravcap Brewing";
  drawCharts(d);
}


const FOOD_SUB_ORDER = ["Appetizers", "Salads", "Soups", "Wraps & Pitas", "Burgers & Sandwiches", "Pizza", "Entrees", "Kids", "Brunch", "Desserts", "Add-ons", "Private events", "Other", "Packages", "Specials"];

function sortMenuItems(items, sort) {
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

function groupSubs(items, category) {
  const list = MENU_VIEW.hideStale ? items.filter((i) => !i.stale) : items.slice();
  const bags = new Map();
  for (const it of list) {
    const key = it.subcategory || "";
    if (!bags.has(key)) bags.set(key, []);
    bags.get(key).push(it);
  }
  const keys = [...bags.keys()];
  const ordered = FOOD_SUB_ORDER.filter((k) => bags.has(k)).concat(keys.filter((k) => k && !FOOD_SUB_ORDER.includes(k))).concat(keys.filter((k) => !k));
  return ordered.filter((k, i) => ordered.indexOf(k) === i && bags.has(k)).map((name) => ({ name, items: sortMenuItems(bags.get(name), MENU_VIEW.sort) }));
}


function menuToolbar(menu) {
  const total = menu.reduce((n, g) => n + g.items.length, 0);
  const stale = menu.reduce((n, g) => n + g.items.filter((i) => i.stale).length, 0);
  const shown = menu.reduce((n, g) => n + (MENU_VIEW.hideStale ? g.items.filter((i) => !i.stale).length : g.items.length), 0);
  return `<div class="co-menu-bar">
    <label class="co-toggle"><input type="checkbox" data-hide-stale${MENU_VIEW.hideStale ? " checked" : ""}> Hide stale${stale ? ` (${stale})` : ""}</label>
    <label>Sort <select data-menu-sort>
      <option value="menu"${MENU_VIEW.sort === "menu" ? " selected" : ""}>Menu order</option>
      <option value="az"${MENU_VIEW.sort === "az" ? " selected" : ""}>A–Z</option>
      <option value="price"${MENU_VIEW.sort === "price" ? " selected" : ""}>Price</option>
    </select></label>
    <span class="co-mini">${shown} of ${total} shown</span>
  </div>`;
}

function categoryBody(g) {
  const groups = groupSubs(g.items, g.category);
  if (!groups.length) return `<p class="co-empty">No items in this filter.</p>`;
  const named = groups.filter((s) => s.name);
  if (named.length <= 1) return itemRows(groups[0].items);
  return groups.map((s) => `<div class="co-sub">${s.name ? `<h4>${esc(s.name)} <small>${s.items.length}</small></h4>` : ""}${itemRows(s.items)}</div>`).join("");
}

function renderMenu(menu) {
  return (menu || []).map((g) => {
    const visible = MENU_VIEW.hideStale ? g.items.filter((i) => !i.stale) : g.items;
    return `<details class="co-cat${g.items.length >= 16 ? " co-cat-wide" : ""}" open>
      <summary>${esc(CAT_LABEL[g.category] || g.category)} <small>${visible.length}${MENU_VIEW.hideStale && visible.length !== g.items.length ? ` of ${g.items.length}` : ""} · ${visible.filter((i) => i.price !== null).length} priced</small></summary>
      ${categoryBody(g)}
    </details>`;
  }).join("");
}

function itemRows(items) {
  return `<div class="co-items">${items.map((i) => {
    const flag = [i.third_party ? "third-party" : "", i.stale ? "stale" : ""].filter(Boolean);
    const hasMore = i.description || i.source_url;
    return `<div class="co-item">
      <div class="co-item-row">
        <span class="co-n${hasMore ? " co-more" : ""}"${hasMore ? ' title="Show source and description"' : ""}>${esc(i.item)}${i.size ? `<span class="co-sz"> · ${esc(i.size)}</span>` : ""}${flag.map((f) => `<span class="co-flag">${f}</span>`).join("")}</span>
        <span class="co-p${i.price === null ? " none" : ""}">${i.price === null ? "—" : usd(i.price)}</span>
      </div>
      ${hasMore ? `<div hidden class="co-src">${i.description ? `${esc(i.description)} · ` : ""}Source: ${i.source_url ? `<a href="${esc(i.source_url)}" target="_blank" rel="noopener noreferrer">${esc(host(i.source_url) || "source")}</a>` : "—"}${i.source_date ? ` · ${esc(dateText(i.source_date))}` : ""}</div>` : ""}
    </div>`;
  }).join("")}</div>`;
}

async function showDetail(id) {
  killCharts();
  $v.innerHTML = '<p class="muted">Loading…</p>';
  let d;
  try { d = await api(`/api/competition/${encodeURIComponent(id)}`); } catch (e) { $v.innerHTML = `<a class="co-back" href="#">← All competitors</a><p class="co-empty">${esc(e.message || "Couldn't load that competitor.")}</p>`; return; }
  DETAIL = d;
  const c = d.competitor, n = d.counts;
  document.title = `${c.name} · Competition · Gravcap Brewing`;
  const rec = d.recurring_events.map((e) => evRow(e, false)).join("");
  const up = d.upcoming_events.map((e) => evRow(e, false)).join("");
  const menu = renderMenu(d.menu);
  $v.innerHTML = `<a class="co-back" href="#">← All competitors</a>
    <div class="co-head">
      <div class="co-head-main">
        <h2>${esc(c.name)}</h2>
        <div class="co-meta"><span>${esc(c.kind)}</span><span>${esc(c.address)}</span>${c.phone ? `<span>${esc(c.phone)}</span>` : ""}${c.website ? `<a href="${esc(c.website)}" target="_blank" rel="noopener noreferrer">${esc(host(c.website))}</a>` : ""}</div>
      </div>
      <div class="co-stats">
        <div class="co-stat"><b>${n.items}</b><span>Menu items</span></div>
        <div class="co-stat"><b>${n.priced}</b><span>With a price</span></div>
        <div class="co-stat"><b>${n.drinks_priced} / ${n.drinks}</b><span>Drinks priced</span></div>
      </div>
      ${c.notes ? `<p class="co-note">${esc(c.notes)}</p>` : ""}
    </div>
    <section class="co-sec"><h3>Menu and prices <small>pulled ${esc(dateText(c.pulled_at))} from public pages</small></h3>
      <div class="co-menu-tools">${menuToolbar(d.menu)}<div class="co-expand"><button type="button" data-open="1">Expand all</button><button type="button" data-open="0">Collapse all</button></div></div>
      <div class="co-menu-grid" id="coMenuGrid">${menu || '<p class="co-empty">No menu items yet.</p>'}</div></section>
    <section class="co-sec"><h3>Upcoming events <small>${n.upcoming_events}</small></h3><div class="co-ev">${up || '<p class="co-empty">None listed right now.</p>'}</div></section>
    <section class="co-sec"><h3>Recurring events <small>${n.recurring_events}</small></h3><div class="co-ev">${rec || '<p class="co-empty">None on the calendar.</p>'}</div></section>`;
  window.scrollTo(0, 0);
}

function rerenderMenu() {
  if (!DETAIL) return;
  const grid = document.getElementById("coMenuGrid");
  const bar = document.querySelector(".co-menu-tools");
  if (grid) grid.innerHTML = renderMenu(DETAIL.menu) || '<p class="co-empty">No menu items yet.</p>';
  if (bar) bar.innerHTML = `${menuToolbar(DETAIL.menu)}<div class="co-expand"><button type="button" data-open="1">Expand all</button><button type="button" data-open="0">Collapse all</button></div>`;
}

function route() {
  const id = decodeURIComponent(location.hash.replace(/^#/, ""));
  return id ? showDetail(id) : showList();
}

$v.addEventListener("click", (e) => {
  const tab = e.target.closest("[data-up-tab]");
  if (tab) {
    $v.querySelectorAll(".co-tab").forEach((b) => b.classList.toggle("on", b === tab));
    const photo = tab.dataset.upTab === "photo";
    const ta = $v.querySelector("#coUpText");
    const wrap = $v.querySelector("#coUpPhotoWrap");
    if (ta) ta.hidden = photo;
    if (wrap) wrap.hidden = !photo;
    return;
  }
  if (e.target.closest("[data-extract]")) { extractPrices(); return; }
  if (e.target.closest("[data-save-menu]")) { savePrices(); return; }
  if (e.target.closest("[data-add-row]")) {
    readReviewTable();
    if (!REVIEW) REVIEW = { items: [] };
    REVIEW.items.push({ item: "", category: "food", size: "", price: null });
    const box = $v.querySelector("#coReview");
    if (box) box.innerHTML = reviewHtml();
    return;
  }
  const chip = e.target.closest(".co-chip");
  if (chip && chip.closest("[data-f]")) {
    const k = chip.closest("[data-f]").dataset.f;
    const v = chip.dataset.v;
    const cur = new Set((FILTER[k] || []).map(String));
    if (cur.has(v)) cur.delete(v); else cur.add(v);
    FILTER[k] = k === "weekday" ? [...cur].map(Number) : [...cur];
    showList();
    return;
  }
  const cardEl = e.target.closest(".co-card");
  if (cardEl) { location.hash = encodeURIComponent(cardEl.dataset.id); return; }
  const more = e.target.closest(".co-more");
  if (more) {
    const src = more.closest(".co-item")?.querySelector(".co-src");
    if (src) src.hidden = !src.hidden;
    return;
  }
  if (e.target.closest("[data-hide-stale]")) return; // change handler
  const exp = e.target.closest("[data-open]");
  if (exp) {
    $v.querySelectorAll("details.co-cat").forEach((d) => { d.open = exp.dataset.open === "1"; });
    return;
  }
  const reset = e.target.closest("[data-reset]");
  if (reset) {
    FILTER = { competitor: [], category: [], price_min: "", price_max: "", event_type: [], weekday: [], date_from: "", date_to: "" };
    showList();
    return;
  }
  const m = e.target.closest("[data-match]");
  if (m) {
    api("/api/competition/matches", { method: "PUT", body: { our_item_id: m.dataset.match, competitor_item_id: Number(m.dataset.cid), status: m.dataset.status } })
      .then(() => showList())
      .catch((err) => { const t = document.getElementById("toast"); if (t) { t.textContent = err.message || "Couldn't save that match."; } });
  }
});

$v.addEventListener("change", (e) => {
  if (e.target.id === "coUpComp") {
    const neu = $v.querySelector("#coNew");
    if (neu) neu.hidden = e.target.value !== "__new";
    return;
  }
  if (e.target.id === "coUpPhoto") {
    const n = $v.querySelector("#coUpPhotoName");
    if (n) n.textContent = e.target.files?.[0]?.name || "";
    return;
  }
  if (e.target.closest("#coReview")) return;
  if (e.target.matches("[data-hide-stale]")) {
    MENU_VIEW.hideStale = e.target.checked;
    rerenderMenu();
    return;
  }
  if (e.target.matches("[data-menu-sort]")) {
    MENU_VIEW.sort = e.target.value;
    rerenderMenu();
    return;
  }
  const el = e.target.closest("[data-f]");
  if (!el || el.classList.contains("co-chips") || location.hash.replace(/^#/, "")) return;
  FILTER[el.dataset.f] = el.value;
  showList();
});

window.addEventListener("hashchange", route);
route().catch((e) => { $v.innerHTML = `<p class="co-empty">${esc(e.message || "Couldn't load the competition list.")}</p>`; });

// Weekly menu recheck (src/automations.js): pending changes are reviewed on the Automations page.
api("/api/automation/menu-changes").then(({ changes }) => {
  if (!changes || !changes.length) return;
  const bar = document.getElementById("coBar");
  if (bar) bar.insertAdjacentHTML("afterend", `<div class="ev-modebar"><b>${changes.length} menu change${changes.length === 1 ? "" : "s"} found by the weekly check.</b> <a href="/automations.html#menu">Review them</a></div>`);
}).catch(() => {});
