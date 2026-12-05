// Back-office menu: how many website signups are waiting. Owners only.
import { api } from "./common.js";

(async () => {
  try {
    const r = await api("/api/website/signups/count");
    if (r.n) document.querySelectorAll("[data-ws-badge]").forEach((b) => { b.textContent = r.n; b.hidden = false; });
  } catch { /* owners only; optional */ }
})();
