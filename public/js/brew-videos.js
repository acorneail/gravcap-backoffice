// Public brew-step video list. No login. Shows step names, a short description, and the shared clips.
const list = document.getElementById("bvList");
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function embedUrl(s) {
  const p = new URLSearchParams({ rel: "0", modestbranding: "1", playsinline: "1", iv_load_policy: "3" });
  if (s.start) p.set("start", String(s.start));
  if (s.end) p.set("end", String(s.end));
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(s.youtube_id)}?${p}`;
}

const res = await fetch("/api/brew-videos");
if (!res.ok) { list.innerHTML = `<p class="bv-msg">Couldn't load the videos. Try again in a moment.</p>`; }
else {
  const data = await res.json();
  const steps = data.steps || [];
  if (!steps.length) list.innerHTML = `<p class="bv-msg">No step videos yet.</p>`;
  else list.innerHTML = `<div class="bv-list">${steps.map((s) => `
    <section class="bv-step">
      <h2>${esc(s.label)}</h2>
      ${s.description ? `<p class="bv-desc">${esc(s.description)}</p>` : ""}
      <div class="bv-frame"><iframe src="${esc(embedUrl(s))}" title="${esc(s.label)}" allow="encrypted-media; picture-in-picture; fullscreen" allowfullscreen loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe></div>
    </section>`).join("")}</div>`;
}
