// Manager iPad: drink-frequency safety alerts, and any time a server or bartender overrode one.
import { SCREENS, mapi, view, esc, timeOf, dtShort } from "./core.js";

function when(iso) {
  if (!iso) return "—";
  const t = timeOf(iso);
  if (t && t !== "—") return `${dtShort ? dtShort(iso) : ""}`.trim() || t;
  try {
    return new Date(iso.includes("T") ? iso : iso.replace(" ", "T") + "Z").toLocaleString("en-US", {
      timeZone: "America/Detroit", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit"
    });
  } catch { return iso; }
}

function label(a) {
  const who = a.guest || a.tab || "Tab";
  const tab = a.guest && a.tab && a.tab !== a.guest ? a.tab : null;
  return tab ? `${who} · ${tab}` : who;
}

SCREENS.alerts = async () => {
  const d = await mapi("/alerts");
  const list = d.alerts || [];
  view.innerHTML = `<div class="ms-alerts">
    <h2 class="st-h">Alerts</h2>
    <p class="st-sum">Drink-frequency warnings as they fire, and any time a server or bartender sent or made a drink anyway. ${d.limits?.enabled ? `Limit is ${d.limits.max_drinks} drinks in ${d.limits.window_hours} hours` : "Drink limits are off."}${d.limits?.min_minutes ? `, at least ${d.limits.min_minutes} min apart` : ""}.</p>
    ${list.length ? `<div class="ms-list">${list.map((a) => `<article class="ms-row ms-alert${a.overridden ? " is-ovr" : ""}${a.example ? " is-ex" : ""}">
      <div class="ms-row-main">
        <b>${esc(label(a))}</b>
        <span>${esc(a.who || "Unknown")} · ${esc(a.role || "")}${a.drink_count ? ` · ${a.drink_count} drink${a.drink_count === 1 ? "" : "s"}` : ""}${a.example ? " · example" : ""}</span>
        <span>${esc(a.warnings || "")}</span>
        ${a.overridden && a.override_reason ? `<span class="ms-alert-reason">Reason: ${esc(a.override_reason)}</span>` : ""}
      </div>
      <div class="ms-alert-meta">
        <span class="ms-pill ${a.overridden ? "ms-pill-ovr" : ""}">${a.overridden ? "Overridden" : "Alert"}</span>
        <span class="st-dim">${esc(when(a.at))}</span>
      </div>
    </article>`).join("")}</div>` : `<p class="st-dim">No drink-frequency alerts yet. When a server or bartender hits the limit, or goes ahead anyway, it shows up here.</p>`}
  </div>`;
};
