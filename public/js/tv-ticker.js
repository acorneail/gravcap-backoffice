// Owners: what the trivia TVs show around the game. The bottom ticker (today's food and drink specials, upcoming events),
// GravCap Quickfire breaks (video commercials, the Rewards Club ad and the "Advertise here" ad taking turns), the Rewards ad's
// benefits and the Advertise ad's text.
import { api, esc, toast } from "./common.js";

const $v = document.getElementById("tvView");
let D = null;          // GET /api/tv/settings
let specials = [];     // editing copy
let breaks = null;
let rewards = null;
let advertise = null;
let show = { events: [], series: [] };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const KIND = { drink: "🍺 Drink", food: "🍔 Food", special: "⭐ Special" };
const ICON = { drink: "🍺", food: "🍔", special: "⭐", event: "📅" };

function setTab(t) { document.querySelectorAll("#tvTabs a[data-tab]").forEach((a) => a.classList.toggle("on", a.dataset.tab === t)); }
const tab = () => (["ticker", "breaks", "photos", "rewards", "advertise"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "ticker");

let photos = null;
async function load() {
  D = await api("/api/tv/settings"); photos = (await api("/api/tv/photos")).photos;
  specials = structuredClone(D.specials); breaks = structuredClone(D.breaks); rewards = structuredClone(D.rewards); advertise = structuredClone(D.advertise); show = structuredClone(D.show_on_tv);
  if (!rewards.benefits?.length) rewards.benefits = [...D.default_benefits];
}
function render() {
  const t = tab(); setTab(t);
  $v.innerHTML = t === "breaks" ? breaksView() : t === "photos" ? photosView() : t === "rewards" ? rewardsViewHtml() : t === "advertise" ? advertiseViewHtml() : tickerView();
}

// ---------------- ticker ----------------
function stripPreview(items) {
  if (!items.length) return `<div class="tvt-strip empty">Nothing to show right now, so the TVs hide the ticker. Add a special or publish a free event.</div>`;
  return `<div class="tvt-strip"><span class="tvt-badge">GravCap</span><div class="tvt-items">${items.map((i) => `<span class="tvt-it"><b>${ICON[i.kind] || "⭐"} ${esc(i.title)}</b>${i.price ? ` <em>${esc(i.price)}</em>` : ""}${i.when ? ` <small>${esc(i.when)}</small>` : ""}${i.tag ? ` <i>${esc(i.tag)}</i>` : ""}</span>`).join('<span class="tvt-dot"></span>')}</div></div>`;
}
function specialRow(s, i) {
  return `<div class="tvt-sp${s.active ? "" : " off"}" data-i="${i}">
    <div class="tvt-sp-top">
      <label class="ev-f tvt-title"><span>Name</span><input data-f="title" maxlength="60" value="${esc(s.title)}" placeholder="Taco Tuesday"></label>
      <label class="ev-f tvt-price"><span>Price (optional)</span><input data-f="price" maxlength="24" value="${esc(s.price)}" placeholder="$3 tacos"></label>
      <label class="ev-f tvt-kind"><span>Type</span><select data-f="kind">${Object.entries(KIND).map(([k, l]) => `<option value="${k}" ${s.kind === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    </div>
    <div class="tvt-sp-when">
      <div class="tvt-days" role="group" aria-label="Days">${DAYS.map((d, k) => `<button type="button" data-day="${k}" class="${!s.days.length || s.days.includes(k) ? "on" : ""}">${d}</button>`).join("")}</div>
      <label class="ev-f tvt-time"><span>From</span><input type="time" data-f="start" value="${esc(s.start)}"></label>
      <label class="ev-f tvt-time"><span>Until</span><input type="time" data-f="end" value="${esc(s.end)}"></label>
      <label class="ev-check tvt-on"><input type="checkbox" data-f="active" ${s.active ? "checked" : ""}> On</label>
      <button type="button" class="btn btn-danger btn-sm" data-del="${i}">Remove</button>
    </div>
  </div>`;
}
function tickerView() {
  const hidden = D.hidden_events || [];
  const seriesMap = new Map();
  for (const e of hidden) if (e.series_id) { const s = seriesMap.get(e.series_id) || { id: e.series_id, title: e.series_title || e.title, nights: [] }; s.nights.push(e); seriesMap.set(e.series_id, s); }
  const singles = hidden.filter((e) => !e.series_id);
  const evNote = D.events_mode === "off"
    ? "Free events from Events &amp; Tickets show on the ticker by themselves. Ticket sales are off, so paid events stay hidden like on the public tickets page. Tick one here to show it on the TVs anyway (name, day and time only, no prices)."
    : "Events listed on the public tickets page show on the ticker by themselves.";
  const local = (l) => { const [d, t] = l.split("T"); const [y, m, dd] = d.split("-").map(Number); const [h, mi] = t.split(":").map(Number); return `${new Date(Date.UTC(y, m - 1, dd, 12)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" })}, ${h % 12 || 12}${mi ? ":" + String(mi).padStart(2, "0") : ""} ${h >= 12 ? "PM" : "AM"}`; };
  return `<section class="card tvt-card">
      <h2 class="ev-sect">What the TVs show right now</h2>
      <p class="ev-note">A slim strip along the bottom of every trivia TV (bar and party rooms), during any game and during breaks. It refreshes every few minutes.</p>
      ${stripPreview(D.preview.ticker.items)}
    </section>
    <section class="card tvt-card">
      <div class="ev-toolbar"><h2 class="ev-sect">Food &amp; drink specials</h2><button type="button" class="btn btn-outline btn-sm" id="addSp">+ Add a special</button></div>
      <p class="ev-note">A special shows on the days you pick. With a time window it shows until the window ends (for example “4 PM to 6 PM”, then “Now until 6 PM”). Leave the times empty for all day.</p>
      <div class="tvt-sps">${specials.map(specialRow).join("") || `<p class="muted">No specials yet.</p>`}</div>
      <div class="tvt-foot"><button type="button" class="btn btn-primary" id="saveSp">Save specials</button></div>
    </section>
    <section class="card tvt-card">
      <h2 class="ev-sect">Upcoming events on the ticker</h2>
      <p class="ev-note">The ticker shows events happening in the next 14 days (from today, Eastern time), up to 8. ${evNote}</p>
      ${D.events_mode === "off" ? (hidden.length ? `<div class="tvt-evs">
        ${[...seriesMap.values()].map((s) => `<label class="ev-check tvt-ev"><input type="checkbox" data-series="${s.id}" ${show.series.includes(s.id) ? "checked" : ""}><span><b>${esc(s.title)}</b> <span class="pill pill-neutral">Series</span><small>Every night in this series · next ${esc(local(s.nights[0].starts_local))}</small></span></label>`).join("")}
        ${singles.map((e) => `<label class="ev-check tvt-ev"><input type="checkbox" data-event="${e.id}" ${show.events.includes(e.id) ? "checked" : ""}><span><b>${esc(e.title)}</b><small>${esc(local(e.starts_local))}</small></span></label>`).join("")}
      </div><div class="tvt-foot"><button type="button" class="btn btn-primary" id="saveShow">Save events on TV</button></div>` : `<p class="muted">No upcoming paid events are hidden right now.</p>`) : ""}
    </section>`;
}

// ---------------- breaks ----------------
const freqSelect = (attr, cur) => `<select ${attr}>${(D.freq_options || []).map(([k, n]) => `<option value="${k}"${k === cur ? " selected" : ""}>${n}</option>`).join("")}</select>`;
const FREQ_NAME = (k) => ((D.freq_options || []).find(([x]) => x === k) || [k, k])[1].toLowerCase();
function videoRow(v, i) {
  return `<div class="tvt-vid${v.active ? "" : " off"}" data-v="${i}">
    <div class="tvt-vid-n">${i + 1}</div>
    <div class="tvt-vid-b">
      <label class="ev-f"><span>Name</span><input data-vf="title" maxlength="60" value="${esc(v.title)}"></label>
      <label class="ev-f"><span>Video link</span><input data-vf="url" value="${esc(v.url)}" placeholder="https://…/commercial.mp4" ${v.key ? "readonly" : ""}>${v.key ? "<small>Uploaded to the back office.</small>" : ""}</label>
      <div class="tvt-vid-opts">
        <label class="ev-f tvt-freq"><span>How often${breaks.mode === "timed" ? "" : " (timer mode)"}</span>${freqSelect(`data-vf="freq" ${breaks.mode === "timed" ? "" : "disabled"}`, v.freq)}</label>
        <label class="ev-f tvt-secs"><span>Length (seconds)</span><input type="number" min="0" max="180" data-vf="secs" value="${v.secs || ""}" placeholder="${breaks.secs}"></label>
        <label class="ev-check"><input type="checkbox" data-vf="sound" ${v.sound ? "checked" : ""}> Play with sound</label>
        <label class="ev-check"><input type="checkbox" data-vf="active" ${v.active ? "checked" : ""}> In rotation</label>
        <button type="button" class="btn btn-danger btn-sm" data-vdel="${i}">Remove</button>
      </div>
    </div>
  </div>`;
}
const AD_ROWS = { rewards: ["⭐", "Rewards Club ad", "Invites guests to join the club, with a QR code. Edit the text on the Rewards ad tab."], advertise: ["📣", "Advertise here ad", "Invites local businesses to advertise on the TVs, with a QR code. Edit the text on the Advertise ad tab."] };
function adRows(b) {
  return ["rewards", "advertise"].map((t) => {
    const r = b.rotation.find((x) => x.type === t) || { type: t, on: true }; const [ic, name, hint] = AD_ROWS[t];
    return `<div class="tvt-rot${r.on ? "" : " off"}" data-rot="${t}">
      <label class="ev-check tvt-rot-on"><input type="checkbox" data-rot-on ${r.on ? "checked" : ""}><span><b>${ic} ${name}</b><small>${esc(hint)}</small></span></label>
      <label class="ev-f tvt-freq"><span>How often</span>${freqSelect(`data-ad-freq="${t}" ${b.mode === "timed" ? "" : "disabled"}`, b.freqs[t])}</label>
    </div>`;
  }).join("");
}
function breaksView() {
  const b = breaks;
  const vids = b.videos.filter((v) => v.active);
  const adsOn = ["rewards", "advertise"].filter((t) => b.rotation.find((x) => x.type === t)?.on !== false);
  const items = [...vids.map((v) => `“${v.title}” ${FREQ_NAME(v.freq)}`), ...adsOn.map((t) => `the ${AD_ROWS[t][1]} ${FREQ_NAME(b.freqs[t])}`)];
  const rotate = b.mode !== "timed";
  const everyTxt = b.rotate_every === 1 ? "after every leaderboard" : b.rotate_every === 2 ? "after every other leaderboard" : `after every ${b.rotate_every === 3 ? "3rd" : b.rotate_every + "th"} leaderboard`;
  const rotItems = [...vids.map((v) => `“${v.title}”`), ...adsOn.map((t) => `the ${AD_ROWS[t][1]}`)];
  const plan = !b.enabled ? "Commercials and ads are off. GravCap Quickfire and trivia games run without stopping."
    : !items.length ? "Nothing is switched on, so nothing will play."
    : rotate ? `While a game is on, the TVs take turns, one ${everyTxt}: ${rotItems.join(", then ")}, then back to the start.`
    : `While a game is on, the TVs show: ${items.join("; ")}.`;
  return `<section class="card tvt-card">
      <h2 class="ev-sect">Commercials &amp; ads on the bar TVs</h2>
      <p class="ev-note">Commercials and ads only play right after a leaderboard (the end of a set of questions), never in the middle of a question and never when no game is on, one at a time. <b>Take turns</b> (the default for now): they play in order, one after every Nth leaderboard (every other one by default). <b>On a timer</b>: each one has its own “How often” (10 minutes up to once a week), and when several are due at the same leaderboard the one that has waited longest goes first and the others follow at the next ones. “Once a day” means once per bar day (4 AM to 4 AM, Eastern); “once a week”, once per week from Monday. Phones show “Quick break, back in 20s”. Scores carry on.</p>
      <label class="ev-free-toggle"><input type="checkbox" id="brOn" ${b.enabled ? "checked" : ""}><span><b>Show commercials and ads on the bar TVs</b><small>${esc(plan)}</small></span></label>
      <div class="tvt-brgrid">
        <label class="ev-f"><span>How they're picked</span><select id="brMode"><option value="rotate"${rotate ? " selected" : ""}>Take turns, in order</option><option value="timed"${rotate ? "" : " selected"}>On a timer (each has its own “How often”)</option></select><small>${rotate ? "Takes turns in the order below: your videos, the Rewards ad, then the Advertise ad." : "Each “How often” below decides when its turn comes."}</small></label>
        <label class="ev-f"><span>Show one</span><select id="brRot" ${rotate ? "" : "disabled"}>${[1, 2, 3, 4, 5, 6].map((n) => `<option value="${n}"${n === b.rotate_every ? " selected" : ""}>${n === 1 ? "after every leaderboard" : n === 2 ? "after every other leaderboard" : "after every " + (n === 3 ? "3rd" : n + "th") + " leaderboard"}</option>`).join("")}</select><small>${rotate ? "A leaderboard comes at the end of each set of questions. “Other” = every other set." : "Only used when “Take turns” is picked."}</small></label>
        <label class="ev-f"><span>Default length (seconds)</span><input type="number" id="brSecs" min="10" max="120" value="${b.secs}"><small>10 to 120. Used for the ads, and for any video without its own length.</small></label>
      </div>
    </section>
    <section class="card tvt-card">
      <h2 class="ev-sect">Our ads</h2>
      <p class="ev-note">Untick one to leave it out.</p>
      <div class="tvt-rots">${adRows(b)}</div>
    </section>
    <section class="card tvt-card">
      <div class="ev-toolbar"><h2 class="ev-sect">Video commercials</h2><div class="row-actions"><button type="button" class="btn btn-outline btn-sm" id="addVid">+ Add a video link</button>${D.uploads ? `<label class="btn btn-outline btn-sm tvt-up">Upload a video<input type="file" id="upVid" accept="video/mp4,video/webm,video/quicktime" hidden></label>` : ""}</div></div>
      <p class="ev-note">${D.uploads ? "Upload an .mp4 (1080p, under 95 MB) or paste a link to a video file." : "Paste a direct link to a video file (an .mp4 that opens and plays by itself in a browser tab). YouTube and Facebook pages can't play on the TVs. Uploading straight from here needs Cloudflare R2 turned on for the GravCap account."} Pick how often each one plays. Videos play with sound (untick “Play with sound” to mute one). A TV browser that hasn't been tapped once plays it muted until someone taps the TV screen. Leave the length empty to use the default length; a video shorter than its length loops.</p>
      <div class="tvt-vids">${b.videos.map(videoRow).join("") || `<p class="muted">No videos yet.</p>`}</div>
    </section>
    <div class="tvt-foot page"><button type="button" class="btn btn-primary" id="saveBr">Save</button></div>`;
}

// ---------------- photos (TV switcher "Photo slideshow": up to 3, 10 seconds each) ----------------
function photosView() {
  return `<section class="card tvt-card">
      <div class="ev-toolbar"><h2 class="ev-sect">Photos for the TVs</h2><div class="row-actions">${photos.length < 3 ? `<label class="btn btn-outline btn-sm">+ Upload a photo<input type="file" id="upPhoto" accept="image/*" hidden></label>` : ""}<a class="btn btn-outline btn-sm" href="/tv-switcher">Open TV switcher</a></div></div>
      <p class="ev-note">Up to 3 photos. Each shows for 10 seconds, one after another, then starts over. To show them, pick “Photo slideshow” for a TV on the TV switcher.</p>
      <div class="tvt-vids">${photos.map((p, i) => `<div class="ev-free-toggle"><img src="/api/public/tv-photo/${esc(p.id)}" alt="" style="width:160px;aspect-ratio:16/9;object-fit:cover;border-radius:6px"><span><b>Photo ${i + 1}</b><small>${esc(p.name)}</small></span><button type="button" class="btn btn-outline btn-sm" data-pdel="${esc(p.id)}">Remove</button></div>`).join("") || `<p class="muted">No photos yet.</p>`}</div>
    </section>`;
}
/** Shrink a photo to at most 1920 wide and save it as a JPEG under the size limit. */
async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1920 / bmp.width), c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  for (const q of [0.85, 0.75, 0.65, 0.5]) { const b = await new Promise((ok) => c.toBlob(ok, "image/jpeg", q)); if (b && b.size <= 1_150_000) return b; }
  throw new Error("That photo is too large. Try a smaller one.");
}

// ---------------- rewards ----------------
function rewardsViewHtml() {
  const r = rewards; const tiers = (D.preview.rewards.benefits || []).filter((x) => !r.benefits.includes(x) && !D.default_benefits.includes(x));
  return `<section class="card tvt-card">
      <h2 class="ev-sect">Rewards Club ad</h2>
      <p class="ev-note">It takes its turn in the break rotation (set on the Quickfire breaks tab). Guests scan the code and join on their phone: first name, phone number and an optional birthday. They're added to GravCap's Square Loyalty, the same rewards the servers look up on a tab.</p>
      <div class="tvt-adprev">
        <div><div class="tvt-ad-k">Join the club</div><div class="tvt-ad-h">${esc(r.headline || "Join the GravCap Rewards Club")}</div><ul>${[...tiers, ...r.benefits].map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>
        <div class="tvt-ad-qr"><span>QR code to</span><b>${esc(r.join_url || D.join_default)}</b></div>
      </div>
      ${tiers.length ? `<p class="ev-note">From your Square Loyalty program (added by itself): ${tiers.map(esc).join(" · ")}</p>` : `<p class="ev-note">When Square Loyalty is connected, its reward tiers (for example “$5 off at 100 points”) are added to this list by themselves. No amounts are shown until then, so type real ones only.</p>`}
    </section>
    <section class="card tvt-card ev-form">
      <label class="ev-f"><span>Headline</span><input id="rwHead" maxlength="60" value="${esc(r.headline)}" placeholder="Join the GravCap Rewards Club"></label>
      <div class="ev-f"><span>Benefits (one per line, up to 6)</span><textarea id="rwBen" rows="5">${esc(r.benefits.join("\n"))}</textarea><small>Use the real amounts you give (for example “$10 off on your birthday”). The birthday coupon itself is sent by Square (Square Loyalty or Marketing), so set it up there too.</small></div>
      <label class="ev-f"><span>Join link (optional)</span><input id="rwUrl" value="${esc(r.join_url)}" placeholder="${esc(D.join_default)}"><small>Empty uses the GravCap Rewards sign-up page.</small></label>
      <div class="tvt-foot"><button type="button" class="btn btn-primary" id="saveRw">Save Rewards ad</button></div>
    </section>`;
}

// ---------------- advertise ad ----------------
function advertiseViewHtml() {
  const a = advertise;
  return `<section class="card tvt-card">
      <h2 class="ev-sect">“Advertise here” ad</h2>
      <p class="ev-note">A break screen that invites local businesses (plumbers, contractors, salons, shops) to advertise on the TVs. The code on it opens the public <a href="/advertise" target="_blank" rel="noopener">Advertise page</a>, where they read about it and send the contact form. It takes its turn in the break rotation. Their messages land on <a href="/advertiser-inquiries.html">Advertiser inquiries</a>.</p>
      <div class="tvt-adprev">
        <div><div class="tvt-ad-k">Local business</div><div class="tvt-ad-h" id="adPvH">${esc(a.headline)}</div><p class="tvt-ad-p" id="adPvB">${esc(a.body)}</p></div>
        <div class="tvt-ad-qr"><span id="adPvC">${esc(a.cta)}</span><b>${esc(D.advertise_page)}</b></div>
      </div>
    </section>
    <section class="card tvt-card ev-form">
      <label class="ev-f"><span>Headline</span><input id="adHead" maxlength="60" value="${esc(a.headline)}" placeholder="${esc(D.advertise_defaults.headline)}"></label>
      <label class="ev-f"><span>Text under the headline</span><textarea id="adBody" rows="3" maxlength="200" placeholder="${esc(D.advertise_defaults.body)}">${esc(a.body)}</textarea><small>Up to 200 characters. Don't put prices or promises here unless they're real.</small></label>
      <label class="ev-f"><span>Text above the code</span><input id="adCta" maxlength="40" value="${esc(a.cta)}" placeholder="${esc(D.advertise_defaults.cta)}"></label>
      <label class="ev-f"><span>Rates shown on the Advertise page (optional)</span><textarea id="adPrice" rows="3" maxlength="400" placeholder="Leave empty to show “Contact us for rates”">${esc(a.price_text)}</textarea><small>Whatever you type here shows under “Rates” on the public page. Empty shows “Contact us for rates”.</small></label>
      <div class="tvt-foot"><button type="button" class="btn btn-primary" id="saveAd">Save Advertise ad</button></div>
    </section>`;
}
function readAdvertise() {
  const g = (id) => document.getElementById(id)?.value;
  if (document.getElementById("adHead")) advertise = { headline: g("adHead"), body: g("adBody"), cta: g("adCta"), price_text: g("adPrice") };
}

// ---------------- events ----------------
function readSpecials() {
  document.querySelectorAll(".tvt-sp").forEach((row) => {
    const s = specials[+row.dataset.i]; if (!s) return;
    row.querySelectorAll("[data-f]").forEach((el) => { s[el.dataset.f] = el.type === "checkbox" ? el.checked : el.value; });
  });
}
function readBreaks() {
  const s = document.getElementById("brSecs"); if (s) breaks.secs = +s.value;
  const md = document.getElementById("brMode"); if (md) breaks.mode = md.value;
  const ro = document.getElementById("brRot"); if (ro) breaks.rotate_every = +ro.value;
  const on = document.getElementById("brOn"); if (on) breaks.enabled = on.checked;
  document.querySelectorAll("[data-ad-freq]").forEach((el) => { breaks.freqs[el.dataset.adFreq] = el.value; });
  document.querySelectorAll("[data-rot]").forEach((row) => { const r = breaks.rotation.find((x) => x.type === row.dataset.rot); if (r) r.on = row.querySelector("[data-rot-on]").checked; });
  document.querySelectorAll(".tvt-vid").forEach((row) => {
    const v = breaks.videos[+row.dataset.v]; if (!v) return;
    row.querySelectorAll("[data-vf]").forEach((el) => { v[el.dataset.vf] = el.type === "checkbox" ? el.checked : el.type === "number" ? +el.value || 0 : el.value; });
  });
}
const rid = () => Math.random().toString(36).slice(2, 10);
async function refreshPreview() { try { D.preview = (await api("/api/tv/settings")).preview; } catch { /* keep the old one */ } }

$v.addEventListener("change", (ev) => { if (ev.target.id === "brMode" || ev.target.id === "brRot") { readBreaks(); render(); } });
$v.addEventListener("click", async (ev) => {
  const t = ev.target.closest("button"); if (!t) return;
  try {
    if (t.id === "addSp") { readSpecials(); specials.push({ id: rid(), title: "", price: "", kind: "drink", days: [], start: "", end: "", active: true }); render(); document.querySelector(".tvt-sp:last-child [data-f=title]")?.focus(); }
    else if (t.dataset.del != null) { readSpecials(); specials.splice(+t.dataset.del, 1); render(); }
    else if (t.dataset.day != null) {
      readSpecials(); const s = specials[+t.closest(".tvt-sp").dataset.i]; const d = +t.dataset.day;
      let days = s.days.length ? [...s.days] : [0, 1, 2, 3, 4, 5, 6];
      days = days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort();
      if (!days.length) return toast("Pick at least one day.");
      s.days = days.length === 7 ? [] : days; render();
    } else if (t.id === "saveSp") {
      readSpecials(); t.disabled = true;
      specials = (await api("/api/tv/specials", { method: "PUT", body: { specials } })).specials;
      await refreshPreview(); render(); toast("Specials saved. The TVs pick them up within a few minutes.");
    } else if (t.id === "saveShow") {
      const events = [...document.querySelectorAll("[data-event]:checked")].map((x) => +x.dataset.event);
      const series = [...document.querySelectorAll("[data-series]:checked")].map((x) => +x.dataset.series);
      show = (await api("/api/tv/show-on-tv", { method: "PUT", body: { events, series } })).show_on_tv;
      await refreshPreview(); render(); toast("Saved.");
    } else if (t.id === "addVid") { readBreaks(); breaks.videos.push({ id: rid(), title: `Video ${breaks.videos.length + 1}`, url: "", key: null, secs: 0, sound: true, freq: "30m", active: true }); render(); }
    else if (t.dataset.vdel != null) { readBreaks(); breaks.videos.splice(+t.dataset.vdel, 1); render(); }
    else if (t.id === "saveBr") {
      readBreaks(); t.disabled = true;
      breaks = (await api("/api/tv/breaks", { method: "PUT", body: { breaks } })).breaks;
      render(); toast("Breaks saved. The bar TVs use them from the next break.");
    } else if (t.dataset.pdel) {
      photos = (await api(`/api/tv/photos/${encodeURIComponent(t.dataset.pdel)}`, { method: "DELETE" })).photos; render(); toast("Photo removed.");
    } else if (t.id === "saveAd") {
      readAdvertise(); t.disabled = true;
      const r = await api("/api/tv/advertise", { method: "PUT", body: { advertise } });
      advertise = r.advertise; D.advertise = r.advertise; render(); toast("Advertise ad saved.");
    } else if (t.id === "saveRw") {
      const body = { rewards: { headline: document.getElementById("rwHead").value, join_url: document.getElementById("rwUrl").value, benefits: document.getElementById("rwBen").value.split("\n") } };
      t.disabled = true;
      const r = await api("/api/tv/rewards", { method: "PUT", body });
      rewards = r.rewards; D.preview.rewards = r.view; render(); toast("Rewards ad saved.");
    }
  } catch (e) { toast(e.message); t.disabled = false; }
});
$v.addEventListener("change", async (ev) => {
  if (ev.target.id === "brOn" || ev.target.hasAttribute("data-rot-on") || ev.target.dataset.vf === "active") { readBreaks(); render(); }
  if (ev.target.id === "upPhoto" && ev.target.files[0]) {
    const f = ev.target.files[0]; toast("Uploading…");
    try {
      const blob = await shrink(f);
      const res = await fetch("/api/tv/photos", { method: "POST", credentials: "same-origin", headers: { "content-type": "image/jpeg", "x-photo-name": f.name.replace(/[^\w .-]/g, "").slice(0, 60) }, body: blob });
      const d = await res.json().catch(() => ({})); if (!res.ok) throw new Error(d.error || "Upload failed.");
      photos = d.photos; render(); toast("Photo added.");
    } catch (e) { toast(e.message); }
    return;
  }
  if (ev.target.id !== "upVid" || !ev.target.files[0]) return;
  const f = ev.target.files[0];
  if (f.size > 95 * 1024 * 1024) return toast("That video is over 95 MB. Export a smaller version.");
  readBreaks(); toast("Uploading…");
  let secs = 0;
  try { secs = await new Promise((ok) => { const v = document.createElement("video"); v.preload = "metadata"; v.onloadedmetadata = () => { ok(Math.round(v.duration) || 0); URL.revokeObjectURL(v.src); }; v.onerror = () => ok(0); v.src = URL.createObjectURL(f); }); } catch { secs = 0; }
  try {
    const res = await fetch("/api/tv/videos/upload", { method: "POST", credentials: "same-origin", headers: { "content-type": f.type || "video/mp4" }, body: f });
    const d = await res.json().catch(() => ({})); if (!res.ok) throw new Error(d.error || "Upload failed.");
    breaks.videos.push({ id: rid(), title: f.name.replace(/\.[^.]+$/, "").slice(0, 60), url: d.url, key: d.key, secs: Math.min(180, secs), sound: true, freq: "30m", active: true });
    render(); toast("Uploaded. Press Save breaks to put it in rotation.");
  } catch (e) { toast(e.message); }
});
addEventListener("hashchange", () => { readSpecials(); if (breaks) readBreaks(); readAdvertise(); render(); });

load().then(render).catch((e) => { $v.innerHTML = `<div class="ev-err">${esc(e.message)}</div>`; });
