// Collapsible back-office nav groups. Categories start closed; the group that
// contains the current page opens so you can see where you are.
const TOGGLE = ".snav-group-toggle, .more-group-toggle";
const GROUP = ".snav-group, .more-group";
const PANEL = ".snav-group-panel, .more-group-panel";

function setOpen(group, open) {
  const btn = group.querySelector(TOGGLE);
  const panel = group.querySelector(PANEL);
  if (!btn || !panel) return;
  btn.setAttribute("aria-expanded", open ? "true" : "false");
  panel.hidden = !open;
  group.classList.toggle("is-open", open);
}

function itemIsCurrent(el) {
  if (el.dataset.route) {
    const name = location.hash.replace(/^#/, "").split("?")[0];
    const route = name && name !== "" ? name : "dashboard";
    return el.dataset.route === route;
  }
  const href = el.getAttribute("href");
  if (!href || href.startsWith("/manuals/")) return false;
  try {
    const u = new URL(href, location.origin);
    return u.pathname === location.pathname;
  } catch {
    return false;
  }
}

export function refreshNavGroupBadges() {
  document.querySelectorAll(GROUP).forEach((group) => {
    const btn = group.querySelector(":scope > .snav-group-toggle, :scope > .more-group-toggle");
    const badge = btn && btn.querySelector(".snav-group-badge");
    if (!badge) return;
    let n = 0;
    group.querySelectorAll(".nav-badge:not(.snav-group-badge)").forEach((b) => {
      if (!b.hidden) n += Number(b.textContent) || 0;
    });
    badge.textContent = String(n);
    badge.hidden = !n;
  });
}

export function syncNavGroups() {
  document.querySelectorAll(GROUP).forEach((group) => {
    const current = [...group.querySelectorAll("[data-route], a[href]")].some(itemIsCurrent);
    setOpen(group, current);
    group.classList.toggle("has-current", current);
  });
  refreshNavGroupBadges();
}

export function initNavGroups() {
  document.addEventListener("click", (e) => {
    const btn = e.target.closest(TOGGLE);
    if (!btn) return;
    e.preventDefault();
    const group = btn.closest(GROUP);
    if (!group) return;
    setOpen(group, btn.getAttribute("aria-expanded") !== "true");
  });
  const obs = new MutationObserver(() => refreshNavGroupBadges());
  document.querySelectorAll(".nav-badge:not(.snav-group-badge)").forEach((b) => {
    obs.observe(b, { attributes: true, attributeFilter: ["hidden"], childList: true, characterData: true, subtree: true });
  });
  syncNavGroups();
}
