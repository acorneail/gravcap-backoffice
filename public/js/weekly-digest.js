import { api, esc, toast } from "./common.js";

const form = document.getElementById("wdForm");
const readyEl = document.getElementById("wdReady");
const recEl = document.getElementById("wdRecipients");
const subEl = document.getElementById("wdSubject");
const testBtn = document.getElementById("wdTest");
const frame = document.querySelector(".wd-frame");

function showReady(r) {
  readyEl.className = r.live ? "muted wd-ready-ok" : "muted wd-ready-wait";
  readyEl.textContent = r.reason;
  testBtn.hidden = false;
  testBtn.disabled = !r.live;
  testBtn.title = r.live ? "Send this week's digest to your login email" : r.reason;
}

async function load() {
  const d = await api("/api/weekly-digest");
  form.from_name.value = d.settings.from_name || "";
  form.from_email.value = d.settings.from_email || "";
  form.reply_to.value = d.settings.reply_to || "";
  showReady(d.readiness);
  subEl.textContent = d.subject;
  if (!d.recipients.length) recEl.textContent = "No owners or managers with an email address yet.";
  else recEl.innerHTML = d.recipients.map((r) => `${esc(r.name)} &lt;${esc(r.email)}&gt;`).join("<br>");
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const d = await api("/api/weekly-digest/settings", {
      method: "PUT",
      body: { from_name: form.from_name.value, from_email: form.from_email.value, reply_to: form.reply_to.value }
    });
    showReady(d.readiness);
    toast("Sender saved");
  } catch (ex) { toast(ex.message); }
});

testBtn.addEventListener("click", async () => {
  testBtn.disabled = true;
  try {
    const d = await api("/api/weekly-digest/test", { method: "POST", body: {} });
    toast(`Test sent to ${d.to}`);
  } catch (ex) { toast(ex.message); }
  finally { if (!testBtn.title || !testBtn.disabled) testBtn.disabled = false; }
});

load().catch((ex) => { readyEl.textContent = ex.message; });
