// Owners: edit the public GravCap website (text, photos, sections on/off, live events). Saves publish right away.
import { api, esc, toast } from "./common.js";

const $v = document.getElementById("weView");
const $q = document.getElementById("weSearch");
let D = null;               // GET /api/website/cms
const edits = new Map();    // "kind:key" -> row
const open = new Set(["events"]);

const ek = (kind, key) => `${kind}:${key}`;
const when = (s) => new Date(String(s).replace(" ", "T") + "Z").toLocaleString("en-US", { timeZone: "America/Detroit", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

async function load() {
  D = await api("/api/website/cms");
  edits.clear();
  for (const e of D.edits) edits.set(ek(e.kind, e.key), e);
  if (D.site_url) document.getElementById("weSite").href = D.site_url;
  draw();
}

function textItem(it) {
  const e = edits.get(ek("text", it.k));
  const val = e ? e.value : it.default;
  const rows = Math.min(8, Math.max(1, Math.ceil(val.length / 60) + (val.match(/\n/g) || []).length));
  return `<div class="we-item" data-k="${esc(it.k)}" data-kind="text">
    <div class="we-lab"><span>${esc(it.label)}</span>${e ? `<span class="we-edited">Edited by ${esc(e.updated_by)} · ${esc(when(e.updated_at))}</span>` : ""}</div>
    <textarea rows="${rows}" data-orig="${esc(val)}" aria-label="${esc(it.label)}">${esc(val)}</textarea>
    <div class="we-row"><button type="button" class="btn btn-sm" data-act="save" disabled>Save</button>${e ? `<button type="button" class="btn btn-outline btn-sm" data-act="reset">Reset</button>` : ""}</div>
  </div>`;
}

function imgItem(it) {
  const e = edits.get(ek("img", it.k)), a = edits.get(ek("alt", it.k));
  const src = e ? `/api/public/website/img/${encodeURIComponent(e.value)}` : `/api/website/cms/site-asset?p=${encodeURIComponent(it.src)}`;
  const alt = a ? a.value : it.alt || "";
  return `<div class="we-item" data-k="${esc(it.k)}" data-kind="img">
    <div class="we-lab"><span>Photo</span>${e ? `<span class="we-edited">Replaced by ${esc(e.updated_by)} · ${esc(when(e.updated_at))}</span>` : ""}</div>
    <div class="we-img"><img src="${esc(src)}" alt="" loading="lazy" />
      <div>
        <div class="we-row"><label class="btn btn-sm we-file">Replace photo<input type="file" accept="image/*" data-act="file" /></label>${e ? `<button type="button" class="btn btn-outline btn-sm" data-act="img-reset">Reset</button>` : ""}</div>
        <label class="we-lab" style="margin-top:10px"><span>Photo description (for screen readers)</span></label>
        <textarea rows="2" data-orig="${esc(alt)}" data-alt aria-label="Photo description">${esc(alt)}</textarea>
        <div class="we-row"><button type="button" class="btn btn-sm" data-act="save-alt" disabled>Save description</button></div>
      </div>
    </div>
  </div>`;
}

function eventsPanel() {
  const ev = D.events || { weekly: [], upcoming: [] };
  const o = D.options || {};
  return `<div class="we-events">
    <h3>Live events</h3>
    <label class="we-switch"><input type="checkbox" data-opt="events_upcoming" ${o.events_upcoming === "1" ? "checked" : ""} />“Coming up” list fills itself from the back office</label>
    ${ev.upcoming.length ? `<ul>${ev.upcoming.map((r) => `<li>${esc(r.date)}${r.time ? ` ${esc(r.time)}` : ""} · ${esc(r.title)}</li>`).join("")}</ul>` : `<p class="muted">No upcoming one-time GravCap events in the next 90 days, so the website keeps its own list.</p>`}
    <label class="we-switch"><input type="checkbox" data-opt="events_weekly" ${o.events_weekly === "1" ? "checked" : ""} />Weekly nights come from Events &amp; tickets (recurring events)</label>
    ${ev.weekly.length ? `<ul>${ev.weekly.map((r) => `<li>${esc(r.day)} · ${esc(r.title)} · ${esc(r.when)}</li>`).join("")}</ul>` : `<p class="muted">No active weekly recurring events, so the website keeps its own weekly cards.</p>`}
    <p class="muted">When a switch is on, that part of the Events section shows the back office's events instead of the text below.</p>
  </div>`;
}

function draw() {
  if (!D.manifest) { $v.innerHTML = `<div class="ev-err">${esc(D.manifest_error || "Couldn't load the website.")}</div>`; return; }
  const q = $q.value.trim().toLowerCase();
  const hidden = new Set([...edits.values()].filter((e) => e.kind === "sec" && e.value === "1").map((e) => e.key));
  const html = D.manifest.sections.map((s) => {
    const items = D.manifest.items.filter((it) => it.sec === s.id && (!q || `${it.default || ""} ${it.alt || ""} ${(edits.get(ek("text", it.k)) || {}).value || ""}`.toLowerCase().includes(q)));
    if (q && !items.length) return "";
    const n = D.manifest.items.filter((it) => it.sec === s.id && (edits.has(ek("text", it.k)) || edits.has(ek("img", it.k)))).length;
    const canHide = s.id !== "head" && s.id !== "page";
    const isHidden = hidden.has(s.id);
    return `<details class="we-sec${isHidden ? " is-hidden" : ""}" data-sec="${esc(s.id)}" ${open.has(s.id) || q ? "open" : ""}>
      <summary><span class="we-sec-name">${esc(s.label)} <small>${items.length} item${items.length === 1 ? "" : "s"}${n ? ` · ${n} edited` : ""}</small></span>
        ${canHide ? `<label class="we-switch" title="Show this section on the website"><input type="checkbox" data-sec-toggle ${isHidden ? "" : "checked"} />${isHidden ? "Hidden" : "Shown"}</label>` : ""}</summary>
      <div class="we-sec-body">${s.id === "events" && !q ? eventsPanel() : ""}${items.map((it) => (it.type === "img" ? imgItem(it) : textItem(it))).join("")}</div>
    </details>`;
  }).join("");
  const keep = new Map([...$v.querySelectorAll(".we-item.is-dirty textarea")].map((t) => [`${itemOf(t).dataset.k}|${t.hasAttribute("data-alt")}`, t.value]));
  $v.innerHTML = html || `<p class="muted">Nothing on the site matches “${esc(q)}”.</p>`;
  for (const t of $v.querySelectorAll(".we-item textarea")) {
    const v = keep.get(`${itemOf(t).dataset.k}|${t.hasAttribute("data-alt")}`);
    if (v !== undefined && v !== t.value) { t.value = v; t.dispatchEvent(new Event("input", { bubbles: true })); }
  }
}

function itemOf(el) { return el.closest(".we-item"); }
function busy(el, on) { el.classList.toggle("we-busy", on); }

$v.addEventListener("toggle", (ev) => { const d = ev.target; if (d.matches?.("details.we-sec")) d.open ? open.add(d.dataset.sec) : open.delete(d.dataset.sec); }, true);

$v.addEventListener("input", (ev) => {
  const t = ev.target;
  if (t.tagName !== "TEXTAREA") return;
  const item = itemOf(t), dirty = t.value !== t.dataset.orig;
  item.classList.toggle("is-dirty", dirty);
  const btn = item.querySelector(t.hasAttribute("data-alt") ? '[data-act="save-alt"]' : '[data-act="save"]');
  if (btn) btn.disabled = !dirty;
});

$v.addEventListener("change", async (ev) => {
  const t = ev.target;
  if (t.matches("[data-sec-toggle]")) {
    const id = t.closest("details").dataset.sec;
    try { await api("/api/website/cms/section", { method: "PUT", body: { id, hidden: !t.checked } }); toast(t.checked ? "Section is showing on the website." : "Section is hidden on the website."); await load(); }
    catch (e) { toast(e.message); t.checked = !t.checked; }
    return;
  }
  if (t.matches("[data-opt]")) {
    try { await api("/api/website/cms/option", { method: "PUT", body: { name: t.dataset.opt, value: t.checked ? "1" : "0" } }); toast("Saved. Live on the website in a few seconds."); await load(); }
    catch (e) { toast(e.message); t.checked = !t.checked; }
    return;
  }
  if (t.matches('[data-act="file"]') && t.files && t.files[0]) {
    const item = itemOf(t);
    busy(item, true); toast("Shrinking and uploading…");
    try {
      const out = await shrink(t.files[0]);
      const res = await fetch(`/api/website/cms/image/${encodeURIComponent(item.dataset.k)}?w=${out.w}&h=${out.h}`, { method: "POST", credentials: "same-origin", headers: { "content-type": out.blob.type }, body: out.blob });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || `Upload failed (${res.status})`);
      toast(`Photo replaced (${Math.round(d.size / 1024)} KB). Live in a few seconds.`);
      await load();
    } catch (e) { toast(e.message || "Couldn't upload that photo."); busy(item, false); }
  }
});

$v.addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-act]");
  if (!b || b.dataset.act === "file") return;
  const item = itemOf(b), key = item.dataset.k;
  busy(item, true);
  try {
    if (b.dataset.act === "save") {
      await api("/api/website/cms/text", { method: "PUT", body: { key, value: item.querySelector("textarea").value } });
      toast("Saved. Live on the website in a few seconds.");
    } else if (b.dataset.act === "reset") {
      if (!confirm("Put back the original text?")) { busy(item, false); return; }
      await api("/api/website/cms/text", { method: "PUT", body: { key, value: null } });
      toast("Original text is back.");
    } else if (b.dataset.act === "save-alt") {
      await api("/api/website/cms/alt", { method: "PUT", body: { key, value: item.querySelector("textarea[data-alt]").value } });
      toast("Photo description saved.");
    } else if (b.dataset.act === "img-reset") {
      if (!confirm("Put back the original photo?")) { busy(item, false); return; }
      await api(`/api/website/cms/image/${encodeURIComponent(key)}`, { method: "DELETE" });
      toast("Original photo is back.");
    }
    await load();
  } catch (e) { toast(e.message); busy(item, false); }
});

let qt = 0;
$q.addEventListener("input", () => { clearTimeout(qt); qt = setTimeout(draw, 150); });

/** Resize on the phone: longest side 1600px, WebP (JPEG where the browser can't make WebP), under ~1.4 MB. */
async function shrink(file) {
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch {
    const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
    src = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("That file isn't a photo this browser can open.")); i.src = url; });
  }
  const sw = src.width, sh = src.height;
  for (const [max, q] of [[1600, 0.82], [1400, 0.75], [1100, 0.7]]) {
    const s = Math.min(1, max / Math.max(sw, sh)), w = Math.round(sw * s), h = Math.round(sh * s);
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    c.getContext("2d").drawImage(src, 0, 0, w, h);
    let blob = await new Promise((r) => c.toBlob(r, "image/webp", q));
    if (!blob || blob.type !== "image/webp") blob = await new Promise((r) => c.toBlob(r, "image/jpeg", q + 0.04));
    if (blob && blob.size <= 1_400_000) return { blob, w, h };
  }
  throw new Error("That photo is too big even after shrinking. Try another one.");
}

load().catch((e) => { $v.innerHTML = `<div class="ev-err">${esc(e.message)}</div>`; });
