// Recurring Events planning calendar: newly added, upcoming, competitor performers, weekly regulars, 12 month cards.
import { api, esc, toast } from "./common.js";
import { WEEKDAYS, MONTHS_LONG, projectDate, ruleWords, longDate, windowLabel, windowMonths, weekdaysOf } from "./community-events-rules.js";

const $v = document.getElementById("ceView");
const $dlg = document.getElementById("ceDialog");
let EVENTS = [], CATS = [], UPCOMING = [], BANDS = [], F = { q: "", cat: "", venue: "", old: false, ptype: "" };
const PTYPES = ["Band", "Solo/Duo", "Dueling Pianos", "Magician", "DJ", "Comedy", "Trivia", "Karaoke", "Bingo", "Games", "Paint/Craft", "Food Truck", "Tasting/Pairing", "Holiday/Seasonal", "Sports watch party", "Other"];
const tzNow = () => { const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", year: "numeric", month: "numeric", day: "numeric" }).formatToParts(new Date()); return { year: +p.find((x) => x.type === "year").value, month: +p.find((x) => x.type === "month").value, day: +p.find((x) => x.type === "day").value }; };
const NOW = tzNow();
const TODAY = `${NOW.year}-${String(NOW.month).padStart(2, "0")}-${String(NOW.day).padStart(2, "0")}`;
const EST_YEAR = NOW.year + 1;
const catOf = (e) => CATS.find((c) => c.id === e.category_id) || { id: e.category_id, name: e.category_id, color: "#6b7a82" };
const color = (e) => catOf(e).color;
const plural = (list) => (list.length === 1 ? `${WEEKDAYS[list[0]]}s` : list.map((d) => WEEKDAYS[d].slice(0, 3)).join("/"));
const est = (e) => (e.active_recent ? projectDate(e.rule, EST_YEAR) : null);
const isOld = (e) => e.category_id !== "dda" && !e.active_recent;
const yrs = (e) => (e.years.length > 1 ? `${e.years[0]}–${e.years[e.years.length - 1]}` : `${e.years[0]}`);
const status = (e) => (e.venue || e.category_id === "gravcap" ? (e.active_recent ? `<span class="pill pill-ok">Active ${e.years[e.years.length - 1] >= 2026 ? "2025–26" : "2025"}</span>` : `<span class="pill pill-neutral">Last seen ${e.years[e.years.length - 1]}</span>`) : "");
const isRecent = (iso, days) => { const t = Date.parse(iso || ""); return Number.isFinite(t) && (Date.now() - t) <= days * 86400000 && (Date.now() - t) >= -60000; };
const matches = (e) => (!F.cat || e.category_id === F.cat) && (!F.venue || e.venue === F.venue) && (F.old || !isOld(e)) && (!F.q || `${e.name} ${e.timing} ${e.notes} ${e.venue} ${(e.variants || []).join(" ")}`.toLowerCase().includes(F.q.toLowerCase()));
const qok = (s) => !F.q || String(s).toLowerCase().includes(F.q.toLowerCase());

const CAT_KEY = { GravCap: "gravcap", DDA: "dda", Competition: "competition" };
const catByKey = (k) => CATS.find((c) => c.id === (CAT_KEY[k] || k.toLowerCase())) || { id: k, name: k, color: "#6b7a82" };

function chip(e, w, m) {
  const first = windowMonths(w)[0], span = windowMonths(w).length > 1;
  const days = weekdaysOf(e.dates);
  const lead = e.kind === "season" ? `${plural(days)} · ` : "";
  const ep = est(e);
  const estMonth = ep && +ep.slice(5, 7) === m ? `<em>${EST_YEAR} estimate: ${esc(longDate(ep).replace(/, \d{4}$/, ""))}</em>` : "";
  return `<button type="button" class="ce-chip${span && m !== first ? " cont" : ""}${e.notes ? " has-notes" : ""}" data-id="${esc(e.id)}" style="--c:${color(e)}" aria-label="${esc(e.name)}, ${esc(windowLabel(w))}. Open details">
    <b>${esc(e.name)}</b>${e.venue ? `<em class="ce-venue">${esc(e.venue)}</em>` : ""}<span>${esc(lead + windowLabel(w))}${span && m !== first ? " (continues)" : ""}</span>${estMonth}</button>`;
}

function fbId(url) { const m = String(url).match(/facebook\.com\/events\/(\d+)/); return m ? m[1] : url; }
function isOccurrence(url) { return /[?&]event_time_id=/.test(url); }

function upcomingGroups() {
  const by = new Map();
  for (const r of UPCOMING) {
    if (!r.start_date || r.start_date < TODAY) continue;
    if (F.venue && r.venue !== F.venue) continue;
    if (F.cat && (CAT_KEY[r.category] || r.category.toLowerCase()) !== F.cat) continue;
    if (!qok(`${r.name} ${r.venue} ${r.category}`)) continue;
    const id = fbId(r.url);
    if (!by.has(id)) by.set(id, []);
    by.get(id).push(r);
  }
  const groups = [];
  for (const [id, rows] of by) {
    const occ = rows.filter((r) => isOccurrence(r.url));
    const use = occ.length ? occ : rows;
    const dates = [...new Set(use.map((r) => r.start_date))].sort();
    if (!dates.length) continue;
    const newest = use.reduce((a, b) => (a.added_at > b.added_at ? a : b));
    const parent = rows.find((r) => !isOccurrence(r.url)) || use[0];
    groups.push({
      id, name: parent.name, category: parent.category, venue: parent.venue,
      url: parent.url, dates, added_at: newest.added_at, fresh: use.some((r) => isRecent(r.added_at, 3))
    });
  }
  const rank = { GravCap: 0, DDA: 1, Competition: 2 };
  groups.sort((a, b) => (b.fresh - a.fresh) || ((rank[a.category] ?? 9) - (rank[b.category] ?? 9)) || a.dates[0].localeCompare(b.dates[0]) || a.name.localeCompare(b.name));
  return groups;
}


function shortMd(iso, withYear) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", weekday: "short", month: "short", day: "numeric", year: "numeric" }).formatToParts(new Date(iso + "T12:00:00-05:00"));
  const g = (t) => p.find((x) => x.type === t).value;
  const y = withYear || g("year") !== String(NOW.year);
  return { wd: g("weekday"), md: `${g("month")} ${g("day")}${y ? `, ${g("year")}` : ""}` };
}
function upcomingWhen(dates) {
  const tip = dates.map((d) => { const s = shortMd(d, true); return `${s.wd}, ${s.md}`; }).join("; ");
  if (dates.length === 1) { const s = shortMd(dates[0]); return { text: `${s.wd}, ${s.md}`, title: "" }; }
  const wd0 = shortMd(dates[0]).wd;
  const same = dates.every((d) => shortMd(d).wd === wd0);
  const gaps = dates.slice(1).map((d, i) => (Date.parse(d + "T12:00:00-05:00") - Date.parse(dates[i] + "T12:00:00-05:00")) / 86400000);
  const weekly = same && gaps.every((g) => g >= 6 && g <= 8);
  if (weekly) {
    const a = shortMd(dates[0]), b = shortMd(dates[dates.length - 1], dates[dates.length - 1].slice(0, 4) !== dates[0].slice(0, 4));
    const weekday = { Sun: "Sundays", Mon: "Mondays", Tue: "Tuesdays", Wed: "Wednesdays", Thu: "Thursdays", Fri: "Fridays", Sat: "Saturdays" }[wd0] || `${wd0}s`;
    return { text: `${weekday}, ${a.md} – ${b.md} (${dates.length} dates)`, title: tip };
  }
  const s = shortMd(dates[0]);
  return { text: `${s.wd}, ${s.md} +${dates.length - 1} more`, title: tip };
}

function freshness(last) {
  if (!last) return "Low";
  if (last >= TODAY) return "High";
  const a = Date.parse(`${last}T12:00:00-05:00`), b = Date.parse(`${TODAY}T12:00:00-05:00`);
  const days = (b - a) / 86400000;
  if (days <= 90) return "High";
  if (days <= 365) return "Medium";
  return "Low";
}

function contactCell(b) {
  const bits = [];
  if (b.website) bits.push(`<a href="${esc(b.website)}" target="_blank" rel="noopener noreferrer">Website</a>`);
  if (b.email) bits.push(`<a href="mailto:${esc(b.email)}">${esc(b.email)}</a>`);
  if (b.phone) bits.push(`<a href="tel:${esc(b.phone.replace(/[^0-9+]/g, ""))}">${esc(b.phone)}</a>`);
  if (b.facebook_url) bits.push(`<a href="${esc(b.facebook_url)}" target="_blank" rel="noopener noreferrer">Facebook</a>`);
  return bits.length ? bits.join("<br>") : "";
}

function pageLabel(url) {
  try {
    const h = new URL(url).hostname.replace(/^www\./, "");
    if (h === "facebook.com" || h.endsWith(".facebook.com")) return "Facebook";
    if (h === "instagram.com" || h.endsWith(".instagram.com")) return "Instagram";
    if (h === "bandcamp.com" || h.endsWith(".bandcamp.com")) return "Bandcamp";
    return "Website";
  } catch {
    return "Page";
  }
}

function pageCell(b) {
  if (!b.page_url) return "—";
  return `<a href="${esc(b.page_url)}" target="_blank" rel="noopener noreferrer">${esc(pageLabel(b.page_url))}</a>`;
}

function draw() {
  const list = EVENTS.filter(matches);
  const hiddenOld = EVENTS.filter((e) => isOld(e) && (!F.cat || e.category_id === F.cat) && (!F.venue || e.venue === F.venue)).length;
  const venues = [...new Set([...EVENTS.map((e) => e.venue), ...UPCOMING.map((u) => u.venue)].filter(Boolean))].sort();
  const regs = list.filter((e) => e.pattern === "regular").sort((a, b) => (a.venue || "~").localeCompare(b.venue || "~") || b.active_recent - a.active_recent || a.name.localeCompare(b.name));
  const counts = (id) => EVENTS.filter((e) => e.category_id === id).length;
  const tools = `<div class="ce-tools">
    <input type="search" id="ceQ" placeholder="Search events, performers or notes" aria-label="Search events, performers or notes" value="${esc(F.q)}" />
    <div class="ce-cats" role="group" aria-label="Categories: color key and filter"><button type="button" data-cat="" class="${F.cat ? "" : "on"}">All (${EVENTS.length})</button>${CATS.map((c) => `<button type="button" data-cat="${esc(c.id)}" class="${F.cat === c.id ? "on" : ""}"><i class="ce-dot" style="--c:${esc(c.color)}"></i>${esc(c.name)} (${counts(c.id)})</button>`).join("")}</div>
    ${venues.length ? `<label class="ce-venue-pick">Venue <select id="ceVenue" aria-label="Filter by venue"><option value="">All venues</option>${venues.map((v) => `<option value="${esc(v)}"${F.venue === v ? " selected" : ""}>${esc(v)}</option>`).join("")}</select></label>
    <label class="ce-old"><input type="checkbox" id="ceOld"${F.old ? " checked" : ""} /> Include events not seen since 2024${F.old || !hiddenOld ? "" : ` (${hiddenOld} hidden)`}</label>` : ""}
  </div>
  <p class="ce-sum">${list.length} recurring event${list.length === 1 ? "" : "s"}${F.cat || F.q || F.venue || !F.old ? ` (of ${EVENTS.length})` : ""}. Tap a recurring event for its timing, years, Facebook link and your notes. Newly added entries are at the top.</p>`;

  const fresh = list.filter((e) => isRecent(e.added_at, 21)).sort((a, b) => String(b.added_at).localeCompare(String(a.added_at)) || a.name.localeCompare(b.name));
  const newStrip = fresh.length ? `<section class="ce-new" aria-labelledby="ce-new-h"><h2 id="ce-new-h">Newly added <small>${fresh.length} recurring event${fresh.length === 1 ? "" : "s"} added in the last three weeks, newest first.</small></h2>
    <div class="ce-reg-grid">${fresh.map((e) => `<button type="button" class="ce-reg${e.notes ? " has-notes" : ""}" data-id="${esc(e.id)}" style="--c:${color(e)}"><b>${esc(e.name)}</b>${e.venue ? `<em class="ce-venue">${esc(e.venue)}</em>` : ""}<span>${esc(e.timing)}</span><span class="ce-reg-foot">${esc(yrs(e))} ${status(e)}</span></button>`).join("")}</div></section>` : "";

  const ugs = upcomingGroups();
  let upHtml = "";
  if (ugs.length) {
    const mixNew = ugs.some((g) => g.fresh) && !ugs.every((g) => g.fresh);
    let body = "";
    let lastCat = "";
    for (const g of ugs) {
      const c = catByKey(g.category);
      const when = upcomingWhen(g.dates);
      if (g.category !== lastCat) {
        if (lastCat) body += `</div>`;
        body += `<h3 class="ce-up-cat">${esc(catByKey(g.category).name)}</h3><div class="ce-up-grid">`;
        lastCat = g.category;
      }
      body += `<article class="ce-up-tile${mixNew && g.fresh ? " fresh" : ""}" style="--c:${c.color}"><div class="ce-up-tile-head"><b>${esc(g.name)}</b>${mixNew && g.fresh ? ' <span class="pill pill-warn">New</span>' : ""}</div><em class="ce-venue">${esc(g.venue)}</em><span class="ce-up-when"${when.title ? ` title="${esc(when.title)}"` : ""}>${esc(when.text)}</span><a class="ce-up-link" href="${esc(g.url)}" target="_blank" rel="noopener noreferrer">Facebook</a></article>`;
    }
    if (lastCat) body += `</div>`;
    upHtml = `<section class="ce-up" aria-labelledby="ce-up-h"><h2 id="ce-up-h">Upcoming events <small>${ugs.length} dated listing${ugs.length === 1 ? "" : "s"} still ahead (today is ${esc(longDate(TODAY))}, America/Detroit). Past dates are hidden. Weekly series are grouped. Newly imported listings are marked New and sort first.</small></h2>${body}</section>`;
  } else if (UPCOMING.length) {
    upHtml = `<section class="ce-up" aria-labelledby="ce-up-h"><h2 id="ce-up-h">Upcoming events</h2><p class="ce-empty">No upcoming dates match the current filters (or all of them are in the past).</p></section>`;
  }

  const RATE = { High: 0, Medium: 1, Low: 2 };
  const pool = BANDS.filter((b) => qok(`${b.name} ${b.venues.join(" ")} ${b.performer_type || ""}`) && (!F.venue || b.venues.includes(F.venue)) && (!F.cat || F.cat === "competition"))
    .map((b) => ({ ...b, performer_type: b.performer_type || "Other", rating: freshness(b.last_date) }));
  const typeCounts = Object.fromEntries(PTYPES.map((t) => [t, pool.filter((b) => b.performer_type === t).length]));
  const bands = pool.filter((b) => !F.ptype || b.performer_type === F.ptype)
    .sort((a, b) => RATE[a.rating] - RATE[b.rating] || b.play_count - a.play_count || a.name.localeCompare(b.name));
  const withContact = bands.filter((b) => b.website || b.email || b.phone || b.facebook_url).length;
  const typeChips = `<div class="ce-ptypes" role="group" aria-label="Filter performers by category"><button type="button" data-ptype="" class="${F.ptype ? "" : "on"}">All (${pool.length})</button>${PTYPES.filter((t) => typeCounts[t] || t === F.ptype).map((t) => `<button type="button" data-ptype="${esc(t)}" class="${F.ptype === t ? "on" : ""}">${esc(t)} (${typeCounts[t]})</button>`).join("")}</div>`;
  const bandHtml = (!F.cat || F.cat === "competition") && pool.length ? `<section class="ce-bands" aria-labelledby="ce-bands-h"><h2 id="ce-bands-h">Competitor performers <small>${pool.length} named act${pool.length === 1 ? "" : "s"} and recurring show${pool.length === 1 ? "" : "s"} from competitor Facebook event titles. Categories come from the titles themselves (Band, Solo/Duo, DJ, Comedy, Trivia, Karaoke, Bingo, and others). Recurring named shows count even when the individual performers are not listed. Generic titles such as Live Music Saturdays are skipped. Freshness: High if the act played in the last 90 days or has an upcoming date; Medium if the last date was 90 days to 12 months ago; Low if nothing in the last 12 months. Sorted by rating, then by how often they played. Page is the act's own public Facebook, website or Bandcamp when one could be confirmed. Contact is only public information published by the act; a blank cell means none was found.</small></h2>
    ${typeChips}
    <div class="ce-table-wrap"><table class="ce-table"><thead><tr><th>Performer</th><th>Category</th><th class="num">Frequency</th><th class="num">Unique competitors</th><th>Freshness</th><th>Venues</th><th>Last date</th><th>Page</th><th>Contact</th></tr></thead>
    <tbody>${bands.length ? bands.map((b) => `<tr class="rate-${b.rating.toLowerCase()}"><td data-th="Performer"><b>${esc(b.name)}</b></td><td data-th="Category">${esc(b.performer_type)}</td><td class="num" data-th="Frequency">${b.play_count}</td><td class="num" data-th="Unique competitors">${b.venue_count}</td><td data-th="Freshness"><span class="ce-rate ${b.rating.toLowerCase()}">${esc(b.rating)}</span></td><td data-th="Venues">${b.venues.map(esc).join("<br>")}</td><td data-th="Last date">${esc(longDate(b.last_date))}</td><td class="ce-page" data-th="Page">${pageCell(b)}</td><td class="ce-contact" data-th="Contact">${contactCell(b) || "—"}</td></tr>`).join("") : `<tr><td colspan="9">No performers in that category.</td></tr>`}</tbody></table></div>
    <p class="ce-small">${withContact} of ${bands.length} have public contact information on file.</p></section>` : "";

  const strip = regs.length ? `<section class="ce-regs" aria-labelledby="ce-regs-h"><h2 id="ce-regs-h">Weekly, monthly &amp; through-the-year regulars <small>${regs.length} ongoing series. They repeat too often to pin to a month, so they are listed here instead of on the month cards.</small></h2>
    <div class="ce-reg-grid">${regs.map((e) => `<button type="button" class="ce-reg${e.notes ? " has-notes" : ""}${isOld(e) ? " old" : ""}" data-id="${esc(e.id)}" style="--c:${color(e)}"><b>${esc(e.name)}</b>${e.venue ? `<em class="ce-venue">${esc(e.venue)}</em>` : ""}<span>${esc(e.timing)}</span><span class="ce-reg-foot">${esc(yrs(e))} ${status(e)}</span></button>`).join("")}</div></section>` : "";
  let months = "";
  for (let m = 1; m <= 12; m++) {
    const items = [];
    for (const e of list.filter((x) => x.pattern !== "regular")) e.windows.forEach((w) => { if (windowMonths(w).includes(m)) items.push([e, w]); });
    items.sort((a, b) => a[1].s.localeCompare(b[1].s) || a[0].name.localeCompare(b[0].name));
    months += `<section class="ce-month${m === NOW.month ? " now" : ""}" aria-labelledby="ce-m${m}"><h2 id="ce-m${m}">${MONTHS_LONG[m - 1]}<small>${items.length ? `${items.length} event${items.length === 1 ? "" : "s"}` : ""}</small></h2>
      <div class="ce-chips">${items.length ? items.map(([e, w]) => chip(e, w, m)).join("") : '<div class="ce-empty">Nothing on record</div>'}</div></section>`;
  }
  $v.innerHTML = tools + newStrip + upHtml + bandHtml + strip + (list.length ? `<div class="ce-year">${months}</div>` : '<div class="ce-none">No events match that search.</div>');
  const vs = document.getElementById("ceVenue"); if (vs) vs.addEventListener("change", () => { F.venue = vs.value; draw(); });
  const od = document.getElementById("ceOld"); if (od) od.addEventListener("change", () => { F.old = od.checked; draw(); });
  const q = document.getElementById("ceQ");
  q.addEventListener("input", () => { F.q = q.value; const pos = q.selectionStart; draw(); const n = document.getElementById("ceQ"); n.focus(); n.setSelectionRange(pos, pos); });
}

$v.addEventListener("click", (ev) => {
  const p = ev.target.closest("[data-ptype]"); if (p) { F.ptype = p.getAttribute("data-ptype") || ""; draw(); return; }
  const c = ev.target.closest("[data-cat]"); if (c) { F.cat = c.dataset.cat; F.ptype = ""; draw(); return; }
  const b = ev.target.closest(".ce-chip, .ce-reg"); if (b) openEvent(b.dataset.id);
});

function savedLine(e) {
  if (!e.notes_updated_at) return "Not saved yet.";
  const d = new Date(e.notes_updated_at);
  const when = d.toLocaleString("en-US", { timeZone: "America/Detroit", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  return `Saved${e.notes_by ? ` by ${e.notes_by}` : ""} · ${when} ET`;
}

function openEvent(id) {
  const e = EVENTS.find((x) => x.id === id); if (!e) return;
  const ep = est(e);
  const kindLabel = { single: "Once a year", season: "Season of dates", occasional: "Irregular timing" }[e.kind] || "";
  const dateLines = e.kind === "season" || e.kind === "occasional"
    ? Object.entries(e.dates).map(([y, ds]) => `<div><b>${y}</b>: ${ds.length} date${ds.length === 1 ? "" : "s"}, ${esc(longDate(ds[0]).replace(/, \d{4}$/, ""))}${ds.length > 1 ? ` – ${esc(longDate(ds[ds.length - 1]).replace(/, \d{4}$/, ""))}` : ""}</div>`).join("")
    : Object.entries(e.dates).map(([y, ds]) => `<div><b>${y}</b>: ${ds.map((d) => esc(longDate(d).replace(/, \d{4}$/, ""))).join(", ")}</div>`).join("");
  const twoYears = e.years.length < 3 ? " It has only two years of history, so treat it as a rough guide." : "";
  const estBox = ep
    ? `<div class="ce-est"><strong>${esc(longDate(ep))}</strong> <span class="pill pill-warn">Estimate</span><small>Worked out from the pattern “${esc(ruleWords(e.rule))}” (matched ${esc(e.rule_note)}).${twoYears} ${e.venue ? `Confirm with ${esc(e.venue)} once they announce it.` : "Confirm with Downtown Oxford once they announce it."}</small></div>`
    : e.pattern === "regular" ? `<p>${!e.active_recent ? `Last seen in ${e.years[e.years.length - 1]}, so it may not be running any more.` : "An ongoing series, so there is no single 2027 date. Plan around the usual timing above."}</p>`
    : !e.active_recent ? `<p>No estimate: this was last seen in ${e.years[e.years.length - 1]}, so it may not be running any more.</p>`
    : `<p>No fixed date rule for ${EST_YEAR}. ${e.kind === "season" ? "The start date moves a little each year, so plan around the usual season above." : "The date moves around, so plan around the usual timing above."}</p>`;
  $dlg.innerHTML = `<div class="ce-dlg">
    <div class="ce-dlg-head"><div><h2 id="ceDlgTitle">${esc(e.name)}</h2><div class="ce-tags"><span class="pill pill-forest"><i class="ce-dot" style="--c:${color(e)}"></i>&nbsp;${esc(catOf(e).name)}</span>${e.venue ? `<span class="pill pill-neutral">${esc(e.venue)}</span>` : ""}${status(e)}<span class="pill pill-neutral">${esc(e.event_type)}</span><span class="pill pill-neutral">${esc(e.pattern === "regular" ? "Ongoing series" : kindLabel)}</span></div></div><button type="button" class="ce-x" id="ceClose" aria-label="Close">×</button></div>
    <div class="ce-sec"><h3>Usual timing</h3><p>${esc(e.timing)}</p></div>
    <div class="ce-sec"><h3>${EST_YEAR} date (estimate)</h3>${estBox}</div>
    <div class="ce-sec"><h3>Years it happened (${e.years.length})</h3><div class="ce-years">${e.years.map((y) => `<span class="pill pill-ok">${y}</span>`).join("")}</div><div class="ce-dates">${dateLines}</div></div>
    <div class="ce-sec"><h3>Facebook</h3><p>${e.fb_url ? `<a href="${esc(e.fb_url)}" target="_blank" rel="noopener noreferrer">Most recent Facebook event (${esc(longDate(e.fb_url_date))})</a>` : "No link on record."}</p>
      <p class="ce-small">Source: ${esc(e.source)}</p>
      ${e.variants.length > 1 ? `<p class="ce-small">Listed on Facebook as: ${e.variants.map(esc).join(" · ")}</p>` : ""}</div>
    <div class="ce-sec ce-notes"><h3><label for="ceNotes">GravCap plans &amp; notes</label></h3>
      <textarea id="ceNotes" maxlength="4000" placeholder="Ideas for GravCap: specials, staffing, a beer release, food trucks…">${esc(e.notes)}</textarea>
      <div class="ce-note-foot"><button type="button" class="btn btn-forest btn-sm" id="ceSave">Save notes</button><span class="st" id="ceSt" aria-live="polite">${esc(savedLine(e))}</span></div></div>
  </div>`;
  if (!$dlg.open) $dlg.showModal();
  document.getElementById("ceClose").addEventListener("click", () => $dlg.close());
  const ta = document.getElementById("ceNotes"), st = document.getElementById("ceSt"), btn = document.getElementById("ceSave");
  ta.addEventListener("input", () => { st.className = "st"; st.textContent = "Unsaved changes."; });
  btn.addEventListener("click", async () => {
    btn.disabled = true; st.className = "st"; st.textContent = "Saving…";
    try {
      const r = await api(`/api/community-events/${encodeURIComponent(e.id)}/notes`, { method: "PUT", body: { notes: ta.value } });
      Object.assign(e, { notes: r.notes, notes_by: r.notes_by, notes_updated_at: r.notes_updated_at });
      ta.value = r.notes; st.textContent = savedLine(e); toast("Notes saved"); draw();
    } catch (err) { st.className = "st err"; st.textContent = err.message || "Couldn't save. Try again."; }
    btn.disabled = false;
  });
}
$dlg.addEventListener("click", (ev) => { if (ev.target === $dlg) $dlg.close(); });

(async function load() {
  try { const d = await api("/api/community-events"); EVENTS = d.events; CATS = d.categories; UPCOMING = d.upcoming || []; BANDS = d.bands || []; draw(); }
  catch (err) { $v.innerHTML = `<div class="ev-err">${esc(err.message || "Couldn't load the calendar.")}</div>`; }
})();
// Local public calendars (src/automations.js): new events wait on the Automations page until an owner approves them.
api("/api/automation/local-events").then(({ events }) => {
  if (!events || !events.length) return;
  const bar = document.getElementById("ceBar");
  if (bar) bar.insertAdjacentHTML("afterend", `<div class="ev-modebar"><b>${events.length} local event${events.length === 1 ? "" : "s"} from Oxford, Lake Orion and Lapeer calendars waiting for approval.</b> <a href="/automations.html#events">Review them</a></div>`);
}).catch(() => {});
