// Back-office menu: how many new advertiser inquiries (from the public Advertise page) are waiting. Owners only.
import { api } from "./common.js";

(async () => {
  try {
    const r = await api("/api/advertisers/new-count");
    if (r.new) document.querySelectorAll("[data-adv-badge]").forEach((b) => { b.textContent = r.new; b.hidden = false; });
  } catch { /* owners only; optional */ }
})();
