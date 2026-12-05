// Manager iPad entry point. See mstation/core.js for sign-in and the 10-minute lock.
import { S, raw0, signedIn, showPicker, listenForWedge, SCAN_ICON, toast } from "./mstation/core.js";
import "./mstation/alerts.js";
import "./mstation/schedule.js";
import "./mstation/approvals.js";
import "./mstation/receiving.js";
import { scanAnything, openCode } from "./mstation/counts.js";
import "./mstation/hr.js";
import "./mstation/tasks.js";

const scanBtn = document.getElementById("scanBtn");
scanBtn.innerHTML = `${SCAN_ICON}<span>Scan</span>`;
scanBtn.addEventListener("click", () => scanAnything());
// A Bluetooth barcode scanner (it types the code and presses Enter) works on any screen once someone is signed in.
listenForWedge((code) => { if (S.manager) openCode(code).catch((e) => { if (!e.quiet) toast(e.message); }); });

(async function boot() {
  const r = await raw0("/api/mstation/me");
  if (r.data && r.data.manager) signedIn(r.data.manager); else showPicker();
})();

const scenesBox = document.getElementById("msScenes");
const sceneBtns = document.getElementById("msSceneBtns");
async function loadScenes() {
  if (!scenesBox || !sceneBtns) return;
  try {
    const r = await raw0("/api/tv/scenes");
    const list = r.data && r.data.scenes ? r.data.scenes : [];
    sceneBtns.innerHTML = list.map((s) => `<button type="button" class="k-btn" data-apply-scene="${s.id}">${s.name}</button>`).join("");
    scenesBox.hidden = !list.length;
  } catch { scenesBox.hidden = true; }
}
document.addEventListener("ms-signed-in", () => loadScenes());
sceneBtns?.addEventListener("click", async (ev) => {
  const btn = ev.target.closest("[data-apply-scene]");
  if (!btn) return;
  const name = btn.textContent;
  if (!confirm(`Apply “${name}” to all six TVs now?`)) return;
  const r = await raw0(`/api/tv/scenes/${btn.dataset.applyScene}/apply`, { method: "POST", body: {} });
  if (!r.ok) { toast((r.data && r.data.error) || "Couldn't apply that scene."); return; }
  toast(`${(r.data && r.data.name) || name} is on. The TVs will update within a few seconds.`);
});
