// Public: local businesses read about advertising on GravCap's TVs and send the contact form (QR code on the trivia TV's "Advertise here" ad).
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

fetch("/api/public/advertise").then((r) => r.json()).then((d) => {
  if (d.price_text) { $("#advPriceText").textContent = d.price_text; $("#advPrice").hidden = false; }
}).catch(() => { $("#advPrice").hidden = false; });

$("#advForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target); const body = Object.fromEntries(f.entries()); body.consent = f.get("consent") === "on";
  const btn = $("#advGo"); btn.disabled = true; $("#advErr").innerHTML = "";
  try {
    const res = await fetch("/api/public/advertise/inquiry", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || "That didn't go through. Please try again.");
    const how = { phone: "by phone", text: "by text", email: "by email" }[body.preferred_contact] || "";
    e.target.outerHTML = `<div class="rw-card rw-done"><div class="big">👍</div><h2>Thanks, ${esc(body.name)}!</h2><p>We got your message about ${esc(body.business)}. We'll reach out to you ${how}.</p></div>`;
  } catch (err) { $("#advErr").innerHTML = `<div class="rw-err">${esc(err.message)}</div>`; btn.disabled = false; }
});
