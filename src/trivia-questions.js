// Trivia Questions review (owner-only). The trivia app's question bank lives here once it's loaded: the owner edits each
// question, approves or rejects it, and can ask for a host video clip made by an original GravCap host character.
// Only APPROVED questions go to the trivia app (GET /api/trivia/service/bank, with the service token). A clip is handed over
// only when the question AND the clip are both approved; the trivia app plays it only when a game's host-video setting is on.
// Host characters are original (no real people or celebrities).
import { json, HttpError, readJson } from "./lib/http.js";
import { writeAudit } from "./lib/auth.js";
import BANK from "./data/triviaBank.js";

export const QTYPES = ["mc", "tf", "number", "emoji", "decade", "toplist", "timeline"];
export const QTYPE_LABEL = { mc: "Multiple choice", tf: "True / false", number: "Number guess", emoji: "Emoji", decade: "Decade", toplist: "Top of the list", timeline: "Timeline" };
export const STATUSES = ["needs_review", "approved", "rejected"];
export const VIDEO_STATUSES = ["none", "queued", "ready", "approved", "rejected"];
export const GENRES = [
  ["history", "History"], ["science", "Science"], ["geography", "Geography"], ["sports", "Sports"], ["movies", "Movies"], ["music", "Music"],
  ["tv", "TV"], ["food", "Food & Drink"], ["beer", "Beer"], ["pop", "Pop Culture & Games"], ["books", "Books & Words"], ["nature", "Animals & Nature"],
  ["local", "Around Here (Oxford & Michigan)"]
].map(([id, label]) => ({ id, label }));
const GENRE_IDS = new Set(GENRES.map((g) => g.id));

// ---------------- host characters (original) ----------------
export const HOSTS = [
  { id: "grandpa-dog", name: "Grandpa Hops", look: "a gray-muzzled talking grandpa dog in a flannel shirt and a GravCap cap", voice: "gruff, warm, storytelling", fits: "pets and animals, nature" },
  { id: "minuteman", name: "Private Barley", look: "a Revolutionary-era militiaman in a tricorn hat holding a GravCap pint", voice: "earnest and proud", fits: "colonial and Revolutionary history" },
  { id: "union-soldier", name: "Corporal Copperfield", look: "a Civil War-era Union soldier in a period kepi and blue wool coat, a GravCap bottle cap on his belt", voice: "dry, plainspoken", fits: "Civil War era history" },
  { id: "doughboy", name: "Sergeant Stout", look: "a World War I doughboy in a period helmet and wool uniform, with a GravCap patch", voice: "cheery and steady", fits: "World War I history" },
  { id: "gi", name: "Staff Sergeant Gold", look: "a World War II GI in a period helmet and olive uniform, with a GravCap patch", voice: "confident, quick", fits: "World War II history" },
  { id: "town-crier", name: "Town Crier Tobias", look: "a bell-ringing town crier in period dress with a GravCap pint", voice: "booming, theatrical", fits: "other history" },
  { id: "dr-malt", name: "Dr. Malt", look: "a GravCap brewer in a lab coat and safety goggles, holding a beaker of golden beer", voice: "excited, nerdy", fits: "science" },
  { id: "trail-guide", name: "Trailhead Tess", look: "a Michigan trail guide with a map and a GravCap trucker cap", voice: "outdoorsy and friendly", fits: "geography" },
  { id: "coach-copper", name: "Coach Copper", look: "a retired hockey coach in a GravCap jacket with a whistle", voice: "loud, encouraging", fits: "sports" },
  { id: "reel-rita", name: "Reel Rita", look: "a drive-in movie usher in a retro uniform with a GravCap pin", voice: "sparkly and dramatic", fits: "movies" },
  { id: "antenna-al", name: "Antenna Al", look: "a 1970s TV repairman with rabbit-ear antennas on his toolbelt and a GravCap cap", voice: "wisecracking", fits: "TV" },
  { id: "vinyl-vince", name: "Vinyl Vince", look: "a jukebox-loving roadie in a leather vest and a GravCap tee", voice: "laid back", fits: "music" },
  { id: "chef-cask", name: "Chef Cask", look: "a pub cook in a GravCap apron with a wooden spoon", voice: "bold, big-hearted", fits: "food and drink" },
  { id: "brewmaster-bernie", name: "Brewmaster Bernie", look: "the GravCap brewmaster in rubber boots and an apron by the brewing tanks", voice: "proud, a little sly", fits: "beer" },
  { id: "pixel-pete", name: "Pixel Pete", look: "an arcade attendant with a roll of tokens and a GravCap visor", voice: "hyper and playful", fits: "pop culture and games" },
  { id: "professor-hoot", name: "Professor Hoot", look: "an owl in a cardigan and round glasses with a GravCap bookmark", voice: "calm, bookish", fits: "books and words" },
  { id: "mitten-mike", name: "Mitten Mike", look: "an Oxford old-timer who points at the palm of his hand like a map of Michigan, in a GravCap cap", voice: "friendly, local drawl", fits: "Oxford, Oakland County and Michigan" },
  { id: "captain-cap", name: "Captain Cap", look: "the GravCap bottle-cap mascot with arms and legs and a big grin", voice: "upbeat game-show energy", fits: "everything else" }
];
export const HOST_IDS = new Set(HOSTS.map((h) => h.id));
const GENRE_HOST = { science: "dr-malt", geography: "trail-guide", sports: "coach-copper", movies: "reel-rita", tv: "antenna-al", music: "vinyl-vince", food: "chef-cask", beer: "brewmaster-bernie", pop: "pixel-pete", books: "professor-hoot", nature: "grandpa-dog", local: "mitten-mike" };

const textBlob = (d) => [d.q, d.clue, String(d.answer ?? ""), ...(d.answers || []).map((a) => a.text), ...(d.items || []).map((i) => `${i.text} ${i.year ?? ""}`)].filter(Boolean).join(" ");
/** Suggest the host character that fits a question: a grandpa dog for pets, a soldier from the right war for war history, and so on. */
export function suggestHost(genre, data) {
  const t = textBlob(data || {});
  if (/\b(dog|dogs|puppy|cat|cats|kitten|pet|pets|hamster|goldfish)\b/i.test(t)) return "grandpa-dog";
  if (genre === "history" || /\b(war|battle|soldier|army)\b/i.test(t)) {
    const years = (t.match(/\b(1[0-9]{3}|20[0-2][0-9])\b/g) || []).map(Number);
    const y = years.length ? Math.min(...years) : null;
    if (/world war (ii|2)|wwii|pearl harbor|d-day|normandy|hiroshima/i.test(t) || (y && y >= 1939 && y <= 1945)) return "gi";
    if (/world war (i|1)\b|wwi\b|great war|armistice|trench/i.test(t) || (y && y >= 1914 && y <= 1918)) return "doughboy";
    if (/civil war|gettysburg|confederate|emancipation|\bunion army\b|fort sumter/i.test(t) || (y && y >= 1850 && y <= 1870)) return "union-soldier";
    if (/revolution|minuteman|declaration of independence|colonial|boston tea|1776|yorktown/i.test(t) || (y && y < 1800)) return "minuteman";
    if (genre === "history") return "town-crier";
  }
  return GENRE_HOST[genre] || "captain-cap";
}
export const hostById = (id) => HOSTS.find((h) => h.id === id) || null;

/** What the host says in the clip: the question read aloud (never the answer choices, since games shuffle them). */
export function hostScript(qtype, d) {
  switch (qtype) {
    case "tf": return `True or false. ${d.q}`;
    case "emoji": return "What do these emoji spell out?";
    case "decade": return `Which decade? ${d.q}`;
    case "toplist": return `${d.q} Name as many answers on the list as you can.`;
    case "timeline": return `${d.q}. Put them in order, oldest first.`;
    default: return d.q;
  }
}
/** The text handed to the video maker: the original character plus the line to say. */
export function videoBrief(persona, script) {
  const h = hostById(persona);
  return h ? `Original character "${h.name}": ${h.look}. Voice: ${h.voice}. Says to camera, then stops: "${script}"` : script;
}

// ---------------- validation ----------------
const str = (v, name, max = 300, req = true) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  if (req && !s) throw new HttpError(400, `${name} can't be empty.`);
  if (s.length > max) throw new HttpError(400, `${name} is too long.`);
  return s;
};
const wrong3 = (d) => {
  const w = (Array.isArray(d.wrong) ? d.wrong : []).map((x) => str(x, "A wrong answer", 120));
  if (w.length !== 3) throw new HttpError(400, "Give exactly three wrong answers.");
  return w;
};
/** Check an edited question and return it cleaned, keeping any extra fields (difficulty, why, ...). */
export function cleanQuestion(qtype, input, current = {}) {
  const d = { ...current, ...input };
  const out = { ...current };
  const needDistinct = (answer, wrong) => { const all = [answer, ...wrong].map((x) => x.toLowerCase()); if (new Set(all).size !== all.length) throw new HttpError(400, "The answers can't repeat."); };
  switch (qtype) {
    case "mc": {
      out.q = str(d.q, "The question"); out.answer = str(d.answer, "The right answer", 120); out.wrong = wrong3(d); needDistinct(out.answer, out.wrong);
      const df = Number(d.difficulty ?? 1); if (![1, 2, 3].includes(df)) throw new HttpError(400, "Difficulty is 1, 2 or 3."); out.difficulty = df; break;
    }
    case "emoji": out.clue = str(d.clue, "The emoji clue", 40); out.answer = str(d.answer, "The right answer", 120); out.wrong = wrong3(d); needDistinct(out.answer, out.wrong); break;
    case "tf": {
      out.q = str(d.q, "The statement"); if (typeof d.answer !== "boolean") throw new HttpError(400, "Choose true or false."); out.answer = d.answer;
      const why = str(d.why, "The explanation", 300, false); if (why) out.why = why; else delete out.why; break;
    }
    case "number": {
      out.q = str(d.q, "The question"); const n = Number(String(d.answer).replace(/,/g, "")); if (!Number.isFinite(n)) throw new HttpError(400, "The answer must be a number."); out.answer = n;
      out.unit = str(d.unit, "The unit", 30, false); break;
    }
    case "decade": {
      out.q = str(d.q, "The event"); const n = Number(d.answer); if (!Number.isInteger(n) || n % 10 || n < 1000 || n > 2090) throw new HttpError(400, "The decade must be a year ending in 0, like 1970."); out.answer = n; break;
    }
    case "toplist": {
      out.q = str(d.q, "The question"); out.ranked = !!d.ranked;
      const a = (Array.isArray(d.answers) ? d.answers : []).map((x) => ({ text: str(x?.text, "An answer", 80), aliases: (Array.isArray(x?.aliases) ? x.aliases : String(x?.aliases || "").split(",")).map((s) => String(s).trim()).filter(Boolean).slice(0, 8).map((s) => str(s, "An alias", 80)) }));
      if (a.length < 3 || a.length > 10) throw new HttpError(400, "A list needs 3 to 10 answers."); out.answers = a; break;
    }
    case "timeline": {
      out.q = str(d.q, "The title");
      const it = (Array.isArray(d.items) ? d.items : []).map((x) => { const y = Number(x?.year); if (!Number.isInteger(y)) throw new HttpError(400, "Every event needs a year."); return { text: str(x?.text, "An event", 100), year: y }; });
      if (it.length < 3 || it.length > 6) throw new HttpError(400, "A timeline needs 3 to 6 events."); if (new Set(it.map((x) => x.year)).size !== it.length) throw new HttpError(400, "Two events can't share a year.");
      out.items = it.sort((x, y) => x.year - y.year); break;
    }
    default: throw new HttpError(400, "Unknown question type.");
  }
  return out;
}
/** The fields a clip depends on: if any of them change, an existing clip no longer matches the question. */
export const spoken = (qtype, d) => JSON.stringify([d.q, d.clue, qtype === "mc" || qtype === "emoji" ? null : d.answer]);

export function cleanClipUrl(raw) {
  const s = String(raw ?? "").trim();
  if (!s) throw new HttpError(400, "Paste the clip's link.");
  if (s.length > 500) throw new HttpError(400, "That link is too long.");
  let u; try { u = new URL(s); } catch { throw new HttpError(400, "Paste a full link, like https://…/clip.mp4"); }
  if (u.protocol !== "https:" || !u.hostname.includes(".") || u.username || u.password) throw new HttpError(400, "Use an https:// link to the video file.");
  return u.toString();
}

// ---------------- views ----------------
export const promptOf = (qtype, d) => (qtype === "emoji" ? `${d.clue}  ${"What is it?"}` : d.q);
export function answerText(qtype, d) {
  if (qtype === "toplist") return (d.answers || []).map((a) => a.text).join(", ");
  if (qtype === "timeline") return (d.items || []).map((i) => `${i.text} (${i.year})`).join(" → ");
  if (qtype === "tf") return d.answer ? "True" : "False";
  return `${d.answer}${d.unit ? ` ${d.unit}` : ""}`;
}
export function summary(r) {
  const d = JSON.parse(r.data);
  return { id: r.id, qtype: r.qtype, genre: r.genre, local: !!r.local, status: r.status, prompt: promptOf(r.qtype, d), answer: answerText(r.qtype, d), video_status: r.video_status, host_persona: r.host_persona || null, updated_by: r.updated_by_name || null };
}
export function detail(r) {
  const h = hostById(r.host_persona);
  const d = JSON.parse(r.data);
  return { ...summary(r), data: d, review_note: r.review_note || null, host: h ? { id: h.id, name: h.name, look: h.look } : null, suggested_host: suggestHost(r.genre, d), host_script: r.host_script || hostScript(r.qtype, d), video: r.video_url ? { url: r.video_url, secs: r.video_secs } : null, video_note: r.video_note || null, video_requested_by: r.video_requested_by || null, video_requested_at: r.video_requested_at || null, updated_at: r.updated_at };
}
export function counts(rows) {
  const c = { total: rows.length, approved: 0, needs_review: 0, rejected: 0, local: 0, local_needs_review: 0, video_queued: 0, video_ready: 0, video_approved: 0 };
  for (const r of rows) {
    c[r.status]++; if (r.local) { c.local++; if (r.status === "needs_review") c.local_needs_review++; }
    if (r.video_status === "queued") c.video_queued++; if (r.video_status === "ready") c.video_ready++; if (r.video_status === "approved") c.video_approved++;
  }
  return c;
}

/** The trivia app's bank format, approved questions only. A clip is included only when it's approved too. */
export function buildBank(rows) {
  const bank = Object.fromEntries(QTYPES.map((t) => [t, []]));
  for (const r of rows) {
    if (r.status !== "approved") continue;
    const item = { genre: r.genre, ...(r.local ? { local: true } : {}), id: r.id, ...JSON.parse(r.data) };
    if (r.video_status === "approved" && r.video_url) { const h = hostById(r.host_persona); item.video = { url: r.video_url, secs: r.video_secs || 12, host: h ? { id: h.id, name: h.name } : null }; }
    bank[r.qtype].push(item);
  }
  return bank;
}

// ---------------- database ----------------
async function allRows(db) { return (await db.prepare("SELECT * FROM trivia_questions ORDER BY id").all()).results; }
async function getRow(db, id) {
  const r = await db.prepare("SELECT * FROM trivia_questions WHERE id = ?").bind(String(id)).first();
  if (!r) throw new HttpError(404, "That question isn't in the list.");
  return r;
}
/** Load the bundled bank. Safe to run again: it only adds questions that aren't there, never touching ones you've edited.
 *  Local questions start as "needs review"; the rest start approved. */
export async function importBank(db, bank = BANK) {
  let added = 0; const stmts = [];
  for (const t of QTYPES) for (const q of bank[t] || []) {
    const { id, genre, local, review, ...data } = q;
    const isLocal = genre === "local" || !!local;
    stmts.push(db.prepare("INSERT OR IGNORE INTO trivia_questions (id, qtype, genre, local, data, status, review_note) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, t, genre, isLocal ? 1 : 0, JSON.stringify(data), isLocal ? "needs_review" : "approved", review || null));
  }
  for (let i = 0; i < stmts.length; i += 40) { const res = await db.batch(stmts.slice(i, i + 40)); added += res.length; }
  const n = (await db.prepare("SELECT COUNT(*) n FROM trivia_questions").first()).n;
  return { total: n };
}

export function serviceAuth(request, env) {
  const want = env.TRIVIA_SERVICE_TOKEN;
  if (!want) throw new HttpError(503, "The trivia link isn't set up yet.");
  const got = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (got.length !== want.length) throw new HttpError(401, "Not allowed.");
  let diff = 0; for (let i = 0; i < want.length; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
  if (diff) throw new HttpError(401, "Not allowed.");
}

// ---------------- routes ----------------
export function registerTriviaQuestionRoutes(route) {
  const SORT = (a, b) => a.id.localeCompare(b.id);
  route("GET", "/api/trivia/questions", "admin", async ({ env }) => {
    const rows = await allRows(env.DB);
    return json({ counts: counts(rows), genres: GENRES, qtypes: QTYPES.map((id) => ({ id, label: QTYPE_LABEL[id] })), hosts: HOSTS, questions: rows.map(summary).sort(SORT) });
  });
  route("POST", "/api/trivia/import", "admin", async ({ env, user }) => {
    const r = await importBank(env.DB);
    await writeAudit(env.DB, { actor: user, action: "trivia_import", detail: `${r.total} questions` });
    return json(r);
  });
  route("GET", "/api/trivia/questions/:id", "admin", async ({ env, params }) => json(detail(await getRow(env.DB, params.id))));
  route("PATCH", "/api/trivia/questions/:id", "admin", async ({ env, user, params, request }) => {
    const b = await readJson(request); const r = await getRow(env.DB, params.id); const cur = JSON.parse(r.data);
    const genre = b.genre == null ? r.genre : String(b.genre);
    if (!GENRE_IDS.has(genre)) throw new HttpError(400, "Pick one of the topics.");
    const data = cleanQuestion(r.qtype, b.data || {}, cur);
    // A clip reads the old wording: once the question changes, it no longer matches, so it goes back to rejected.
    const stale = ["ready", "approved"].includes(r.video_status) && spoken(r.qtype, data) !== spoken(r.qtype, cur);
    await env.DB.prepare(`UPDATE trivia_questions SET genre = ?, local = ?, data = ?, review_note = ?, host_script = CASE WHEN video_status = 'none' THEN NULL ELSE ? END,
      video_status = CASE WHEN ? THEN 'rejected' ELSE video_status END, video_note = CASE WHEN ? THEN 'The question changed after this clip was made. Ask for a new one.' ELSE video_note END,
      updated_by_name = ?, updated_at = datetime('now') WHERE id = ?`)
      .bind(genre, genre === "local" ? 1 : 0, JSON.stringify(data), b.review_note == null ? r.review_note : str(b.review_note, "The note", 300, false) || null, hostScript(r.qtype, data), stale ? 1 : 0, stale ? 1 : 0, user.name, r.id).run();
    if (b.status) await setStatuses(env.DB, [r.id], b.status, user);
    await writeAudit(env.DB, { actor: user, action: "trivia_edit", detail: r.id });
    return json(detail(await getRow(env.DB, r.id)));
  });
  async function setStatuses(db, ids, status, user) {
    if (!STATUSES.includes(status)) throw new HttpError(400, "Pick approved, rejected or needs review.");
    for (let i = 0; i < ids.length; i += 80) {
      const part = ids.slice(i, i + 80);
      await db.prepare(`UPDATE trivia_questions SET status = ?, updated_by_name = ?, updated_at = datetime('now') WHERE id IN (${part.map(() => "?").join(",")})`).bind(status, user.name, ...part).run();
    }
  }
  route("POST", "/api/trivia/questions/:id/status", "admin", async ({ env, user, params, request }) => {
    const b = await readJson(request); const r = await getRow(env.DB, params.id);
    await setStatuses(env.DB, [r.id], String(b.status), user);
    await writeAudit(env.DB, { actor: user, action: "trivia_status", detail: `${r.id} -> ${b.status}` });
    return json(detail(await getRow(env.DB, r.id)));
  });
  route("POST", "/api/trivia/questions/bulk", "admin", async ({ env, user, request }) => {
    const b = await readJson(request);
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(String))];
    if (!ids.length) throw new HttpError(400, "Select some questions first.");
    if (ids.length > 800) throw new HttpError(400, "That's too many at once.");
    await setStatuses(env.DB, ids, String(b.status), user);
    await writeAudit(env.DB, { actor: user, action: "trivia_bulk_status", detail: `${ids.length} questions -> ${b.status}` });
    return json({ changed: ids.length, counts: counts(await allRows(env.DB)) });
  });

  // ----- host videos -----
  route("POST", "/api/trivia/questions/:id/video-request", "admin", async ({ env, user, params, request }) => {
    const b = await readJson(request); const r = await getRow(env.DB, params.id);
    if (!["none", "rejected"].includes(r.video_status)) throw new HttpError(409, r.video_status === "queued" ? "Already in the queue." : "This question already has a clip. Remove it first to ask for a new one.");
    const d = JSON.parse(r.data); const persona = b.persona ? String(b.persona) : suggestHost(r.genre, d);
    if (!HOST_IDS.has(persona)) throw new HttpError(400, "Pick one of the GravCap hosts.");
    await env.DB.prepare(`UPDATE trivia_questions SET video_status = 'queued', host_persona = ?, host_script = ?, video_url = NULL, video_secs = NULL, video_note = ?, video_requested_by = ?, video_requested_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`)
      .bind(persona, hostScript(r.qtype, d), str(b.note, "The note", 300, false) || null, user.name, r.id).run();
    await writeAudit(env.DB, { actor: user, action: "trivia_video_request", detail: `${r.id} (${persona})` });
    return json(detail(await getRow(env.DB, r.id)));
  });
  route("POST", "/api/trivia/questions/:id/video-persona", "admin", async ({ env, params, request }) => {
    const b = await readJson(request); const r = await getRow(env.DB, params.id);
    if (r.video_status !== "queued") throw new HttpError(409, "Only a queued request can change host.");
    if (!HOST_IDS.has(String(b.persona))) throw new HttpError(400, "Pick one of the GravCap hosts.");
    await env.DB.prepare("UPDATE trivia_questions SET host_persona = ?, updated_at = datetime('now') WHERE id = ?").bind(String(b.persona), r.id).run();
    return json(detail(await getRow(env.DB, r.id)));
  });
  async function attach(db, id, url, secs, who) {
    const r = await getRow(db, id);
    if (!["queued", "ready"].includes(r.video_status)) throw new HttpError(409, "Request a video for this question first.");
    const s = secs == null || secs === "" ? null : Math.round(Number(secs)); if (s != null && (!Number.isFinite(s) || s < 1 || s > 60)) throw new HttpError(400, "A clip is 1 to 60 seconds.");
    await db.prepare("UPDATE trivia_questions SET video_status = 'ready', video_url = ?, video_secs = ?, video_note = NULL, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?").bind(cleanClipUrl(url), s, who, r.id).run();
    return getRow(db, r.id);
  }
  route("PUT", "/api/trivia/questions/:id/video", "admin", async ({ env, user, params, request }) => {
    const b = await readJson(request);
    const r = await attach(env.DB, params.id, b.url, b.secs, user.name);
    await writeAudit(env.DB, { actor: user, action: "trivia_video_attach", detail: r.id });
    return json(detail(r));
  });
  route("POST", "/api/trivia/questions/:id/video-review", "admin", async ({ env, user, params, request }) => {
    const b = await readJson(request); const r = await getRow(env.DB, params.id);
    if (r.video_status !== "ready") throw new HttpError(409, "There's no clip waiting for review.");
    if (!["approve", "reject"].includes(b.decision)) throw new HttpError(400, "Approve or reject.");
    await env.DB.prepare("UPDATE trivia_questions SET video_status = ?, video_note = ?, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?")
      .bind(b.decision === "approve" ? "approved" : "rejected", b.decision === "reject" ? str(b.note, "The note", 300, false) || null : null, user.name, r.id).run();
    await writeAudit(env.DB, { actor: user, action: "trivia_video_review", detail: `${r.id} ${b.decision}` });
    return json(detail(await getRow(env.DB, r.id)));
  });
  route("DELETE", "/api/trivia/questions/:id/video", "admin", async ({ env, user, params }) => {
    const r = await getRow(env.DB, params.id);
    await env.DB.prepare("UPDATE trivia_questions SET video_status = 'none', video_url = NULL, video_secs = NULL, video_note = NULL, host_script = NULL, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?").bind(user.name, r.id).run();
    await writeAudit(env.DB, { actor: user, action: "trivia_video_remove", detail: r.id });
    return json(detail(await getRow(env.DB, r.id)));
  });

  // ----- service (the trivia app, and the bot that makes clips): a shared secret, not a login -----
  route("GET", "/api/trivia/service/bank", null, async ({ env, request }) => {
    serviceAuth(request, env);
    const rows = await allRows(env.DB);
    return json({ generated_at: new Date().toISOString(), counts: counts(rows), bank: buildBank(rows) });
  });
  route("GET", "/api/trivia/service/queue", null, async ({ env, request }) => {
    serviceAuth(request, env);
    const rows = (await env.DB.prepare("SELECT * FROM trivia_questions WHERE video_status = 'queued' ORDER BY video_requested_at, id").all()).results;
    return json({ queue: rows.map((r) => { const h = hostById(r.host_persona); return { id: r.id, genre: r.genre, host: h, script: r.host_script, brief: videoBrief(r.host_persona, r.host_script || ""), note: r.video_note, requested_by: r.video_requested_by, requested_at: r.video_requested_at }; }) });
  });
  route("POST", "/api/trivia/service/video", null, async ({ env, request }) => {
    serviceAuth(request, env);
    const b = await readJson(request);
    const r = await attach(env.DB, b.id, b.url, b.secs, "Video maker");
    await writeAudit(env.DB, { actor: { name: "Video maker (bot)" }, action: "trivia_video_attach", detail: r.id });
    return json({ id: r.id, video_status: r.video_status });
  });
}
