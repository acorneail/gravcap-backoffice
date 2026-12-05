import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { suggestHost, hostScript, cleanQuestion, cleanClipUrl, HOSTS } from "../src/trivia-questions.js";

const ORIGIN = "https://app.test";
const TOKEN = "svc-token-for-tests-0123456789";

async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, TRIVIA_SERVICE_TOKEN: TOKEN };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Server", "employee") };
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload, extra = {}) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { ...(extra.noOrigin ? {} : { origin: ORIGIN }), "content-type": "application/json", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}), ...(extra.headers || {}) }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  const svc = (method, path, payload, token = TOKEN) => call(null, method, path, payload, { noOrigin: true, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { db, env, call, svc };
}
const imported = async () => { const h = await setup(); const r = await h.call("admin", "POST", "/api/trivia/import"); assert.equal(r.status, 200); return h; };
const list = async (h) => (await h.call("admin", "GET", "/api/trivia/questions")).body;

test("persona suggestions: grandpa dog for pets, the right period soldier for each war, original names only", () => {
  assert.equal(suggestHost("nature", { q: "Which dog breed is the tallest?", answer: "Great Dane", wrong: [] }), "grandpa-dog");
  assert.equal(suggestHost("pop", { q: "What does a goldfish remember?", answer: "x" }), "grandpa-dog");
  assert.equal(suggestHost("history", { q: "Which battle turned the Civil War in 1863?", answer: "Gettysburg" }), "union-soldier");
  assert.equal(suggestHost("history", { q: "In what year did D-Day happen?", answer: "1944" }), "gi");
  assert.equal(suggestHost("history", { q: "The armistice that ended the Great War was signed in which year?", answer: "1918" }), "doughboy");
  assert.equal(suggestHost("history", { q: "What was signed in Philadelphia in 1776?", answer: "The Declaration of Independence" }), "minuteman");
  assert.equal(suggestHost("history", { q: "Who built the pyramids at Giza?", answer: "Egyptians" }), "town-crier");
  assert.equal(suggestHost("beer", { q: "What grain is in a stout?", answer: "Barley" }), "brewmaster-bernie");
  assert.equal(suggestHost("local", { q: "Which lake is Oxford near?", answer: "Lake Orion" }), "mitten-mike");
  assert.equal(suggestHost("unknown", { q: "x" }), "captain-cap");
  assert.ok(HOSTS.length >= 15 && new Set(HOSTS.map((h) => h.id)).size === HOSTS.length);
  const real = /\b(trump|obama|lincoln|washington|einstein|elvis|churchill|disney|spielberg)\b/i;
  assert.ok(HOSTS.every((h) => !real.test(`${h.name} ${h.look}`)), "hosts must be original characters");
});

test("host script never reads the answer choices", () => {
  assert.equal(hostScript("mc", { q: "Which planet is red?" }), "Which planet is red?");
  assert.match(hostScript("tf", { q: "Sharks are fish." }), /^True or false\./);
  assert.ok(!/Mars/.test(hostScript("mc", { q: "Which planet is red?", answer: "Mars", wrong: ["a", "b", "c"] })));
});

test("validation: edits are checked per type", () => {
  const mc = { q: "Q?", answer: "A", wrong: ["B", "C", "D"], difficulty: 2 };
  assert.deepEqual(cleanQuestion("mc", { answer: "Z" }, mc).answer, "Z");
  assert.throws(() => cleanQuestion("mc", { wrong: ["B", "C"] }, mc), /three wrong/);
  assert.throws(() => cleanQuestion("mc", { wrong: ["A", "C", "D"] }, mc), /repeat/);
  assert.throws(() => cleanQuestion("mc", { q: "  " }, mc), /empty/);
  assert.throws(() => cleanQuestion("number", { answer: "lots" }, { q: "How many?", answer: 3 }), /number/);
  assert.equal(cleanQuestion("number", { answer: "1,200" }, { q: "How many?", answer: 3 }).answer, 1200);
  assert.throws(() => cleanQuestion("decade", { answer: 1975 }, { q: "x", answer: 1970 }), /decade/);
  assert.throws(() => cleanQuestion("tf", { answer: "yes" }, { q: "x", answer: true }), /true or false/i);
  const tl = cleanQuestion("timeline", { items: [{ text: "b", year: 1990 }, { text: "a", year: 1950 }, { text: "c", year: 2000 }] }, { q: "t", items: [] });
  assert.deepEqual(tl.items.map((i) => i.year), [1950, 1990, 2000]);
  assert.throws(() => cleanQuestion("timeline", { items: [{ text: "a", year: 1 }, { text: "b", year: 1 }, { text: "c", year: 2 }] }, { q: "t" }), /share a year/);
  assert.throws(() => cleanQuestion("toplist", { answers: [{ text: "a" }] }, { q: "t" }), /3 to 10/);
  assert.equal(cleanClipUrl("https://cdn.example.com/a.mp4"), "https://cdn.example.com/a.mp4");
  for (const bad of ["", "http://x.com/a.mp4", "javascript:alert(1)", "https://u:p@x.com/a.mp4", "not a url"]) assert.throws(() => cleanClipUrl(bad));
});

test("owner only: staff, signed-out and wrong tokens are all refused", async () => {
  const h = await imported();
  assert.equal((await h.call("sam", "GET", "/api/trivia/questions")).status, 403);
  assert.equal((await h.call(null, "GET", "/api/trivia/questions")).status, 401);
  assert.equal((await h.call("sam", "POST", "/api/trivia/import")).status, 403);
  assert.equal((await h.call("sam", "POST", "/api/trivia/questions/bulk", { ids: ["mc0001"], status: "approved" })).status, 403);
  assert.equal((await h.svc("GET", "/api/trivia/service/bank", undefined, null)).status, 401);
  assert.equal((await h.svc("GET", "/api/trivia/service/bank", undefined, "wrong")).status, 401);
  assert.equal((await h.svc("GET", "/api/trivia/service/queue", undefined, TOKEN + "x")).status, 401);
  // a staff session without the bearer token can't use the service routes either
  assert.equal((await h.call("sam", "GET", "/api/trivia/service/bank")).status, 401);
  h.env.TRIVIA_SERVICE_TOKEN = "";
  assert.equal((await h.svc("GET", "/api/trivia/service/bank")).status, 503);
});

test("import: the 115 local questions need review, everything else is approved, and it can be run again safely", async () => {
  const h = await imported();
  let l = await list(h);
  assert.equal(l.counts.total, 656);
  assert.equal(l.counts.local, 115);
  assert.equal(l.counts.local_needs_review, 115);
  assert.equal(l.counts.needs_review, 115);
  assert.equal(l.counts.approved, 541);
  assert.ok(l.questions.filter((q) => q.local).every((q) => q.status === "needs_review"));
  // edit one, import again: nothing is overwritten and nothing is duplicated
  const q = l.questions.find((x) => x.qtype === "mc" && !x.local);
  const d = (await h.call("admin", "GET", `/api/trivia/questions/${q.id}`)).body;
  await h.call("admin", "PATCH", `/api/trivia/questions/${q.id}`, { data: { q: "An edited question?" } });
  await h.call("admin", "POST", "/api/trivia/import");
  l = await list(h);
  assert.equal(l.counts.total, 656);
  assert.equal(l.questions.find((x) => x.id === q.id).prompt, "An edited question?");
  assert.notEqual(d.data.q, "An edited question?");
});

test("edit text, answers and category; approve, reject, and bulk approve; every change is audited", async () => {
  const h = await imported();
  const q = (await list(h)).questions.find((x) => x.qtype === "mc" && x.local);
  assert.equal(q.status, "needs_review");
  let r = await h.call("admin", "PATCH", `/api/trivia/questions/${q.id}`, { genre: "history", data: { q: "Edited?", answer: "New right", wrong: ["w1", "w2", "w3"] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.genre, "history");
  assert.equal(r.body.local, false, "moving out of Around Here clears the local flag");
  assert.equal(r.body.data.answer, "New right");
  assert.equal((await h.call("admin", "PATCH", `/api/trivia/questions/${q.id}`, { data: { wrong: ["x"] } })).status, 400);
  assert.equal((await h.call("admin", "PATCH", `/api/trivia/questions/${q.id}`, { genre: "nope" })).status, 400);
  r = await h.call("admin", "POST", `/api/trivia/questions/${q.id}/status`, { status: "approved" });
  assert.equal(r.body.status, "approved");
  r = await h.call("admin", "POST", `/api/trivia/questions/${q.id}/status`, { status: "rejected" });
  assert.equal(r.body.status, "rejected");
  assert.equal((await h.call("admin", "POST", `/api/trivia/questions/${q.id}/status`, { status: "bogus" })).status, 400);
  assert.equal((await h.call("admin", "GET", "/api/trivia/questions/nope")).status, 404);
  const need = (await list(h)).questions.filter((x) => x.status === "needs_review").map((x) => x.id);
  assert.equal(need.length, 114);
  const bulk = await h.call("admin", "POST", "/api/trivia/questions/bulk", { ids: need.slice(0, 50), status: "approved" });
  assert.equal(bulk.body.changed, 50);
  assert.equal(bulk.body.counts.needs_review, 64);
  assert.equal((await h.call("admin", "POST", "/api/trivia/questions/bulk", { ids: [], status: "approved" })).status, 400);
  const audit = (await h.db.prepare("SELECT action FROM security_audit WHERE action LIKE 'trivia_%'").all()).results.map((x) => x.action);
  for (const a of ["trivia_import", "trivia_edit", "trivia_status", "trivia_bulk_status"]) assert.ok(audit.includes(a), a);
});

test("only approved questions go to games: the service bank leaves out needs-review and rejected", async () => {
  const h = await imported();
  let b = (await h.svc("GET", "/api/trivia/service/bank")).body;
  const total = (x) => Object.values(x.bank).reduce((n, a) => n + a.length, 0);
  assert.equal(total(b), 541);
  assert.equal(Object.values(b.bank).flat().filter((q) => q.local || q.genre === "local").length, 0, "no local question until reviewed");
  const mc = (await list(h)).questions.filter((x) => x.qtype === "mc");
  const local = mc.find((x) => x.local), normal = mc.find((x) => !x.local);
  await h.call("admin", "POST", `/api/trivia/questions/${local.id}/status`, { status: "approved" });
  await h.call("admin", "POST", `/api/trivia/questions/${normal.id}/status`, { status: "rejected" });
  b = (await h.svc("GET", "/api/trivia/service/bank")).body;
  assert.equal(total(b), 541);
  const got = b.bank.mc.find((x) => x.id === local.id);
  assert.ok(got && got.local === true && got.genre === "local" && Array.isArray(got.wrong), "bank format is the trivia app's own");
  assert.ok(!b.bank.mc.some((x) => x.id === normal.id));
  assert.ok(!JSON.stringify(b).includes("needs Aaron review"));
});

test("host video: request queues with a fitting persona, clip is attached, owner approves; only then does the bank carry it", async () => {
  const h = await imported();
  const q = (await list(h)).questions.find((x) => x.genre === "nature" && x.qtype === "mc");
  let r = await h.call("admin", "POST", `/api/trivia/questions/${q.id}/video-request`, { note: "make it funny" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.video_status, "queued");
  assert.equal(r.body.host.id, "grandpa-dog");
  assert.equal(r.body.video_requested_by, "Aaron");
  assert.equal((await h.call("admin", "POST", `/api/trivia/questions/${q.id}/video-request`, {})).status, 409, "no double queue");
  assert.equal((await h.call("admin", "POST", `/api/trivia/questions/${q.id}/video-persona`, { persona: "dr-malt" })).body.host.id, "dr-malt");
  assert.equal((await h.call("admin", "POST", `/api/trivia/questions/${q.id}/video-persona`, { persona: "elvis" })).status, 400);
  // the bot sees it in the queue, with a brief
  const queue = (await h.svc("GET", "/api/trivia/service/queue")).body.queue;
  assert.equal(queue.length, 1);
  assert.equal(queue[0].id, q.id);
  assert.match(queue[0].brief, /Original character "Dr\. Malt"/);
  // can't approve before a clip exists
  assert.equal((await h.call("admin", "POST", `/api/trivia/questions/${q.id}/video-review`, { decision: "approve" })).status, 409);
  // the bot attaches a clip
  assert.equal((await h.svc("POST", "/api/trivia/service/video", { id: q.id, url: "http://bad.example/c.mp4" })).status, 400);
  assert.equal((await h.svc("POST", "/api/trivia/service/video", { id: "mc9999", url: "https://cdn.example.com/c.mp4" })).status, 404);
  const at = await h.svc("POST", "/api/trivia/service/video", { id: q.id, url: "https://cdn.example.com/c.mp4", secs: 11 });
  assert.equal(at.body.video_status, "ready");
  assert.equal((await h.svc("GET", "/api/trivia/service/queue")).body.queue.length, 0);
  // ready is not approved: the bank has no video yet
  let item = (await h.svc("GET", "/api/trivia/service/bank")).body.bank.mc.find((x) => x.id === q.id);
  assert.equal(item.video, undefined);
  r = await h.call("admin", "POST", `/api/trivia/questions/${q.id}/video-review`, { decision: "approve" });
  assert.equal(r.body.video_status, "approved");
  item = (await h.svc("GET", "/api/trivia/service/bank")).body.bank.mc.find((x) => x.id === q.id);
  assert.deepEqual(item.video, { url: "https://cdn.example.com/c.mp4", secs: 11, host: { id: "dr-malt", name: "Dr. Malt" } });
  // rejecting the question hides the clip with it
  await h.call("admin", "POST", `/api/trivia/questions/${q.id}/status`, { status: "rejected" });
  assert.ok(!(await h.svc("GET", "/api/trivia/service/bank")).body.bank.mc.some((x) => x.id === q.id));
  await h.call("admin", "POST", `/api/trivia/questions/${q.id}/status`, { status: "approved" });
  // changing the question wording makes the old clip stale: rejected, not played
  r = await h.call("admin", "PATCH", `/api/trivia/questions/${q.id}`, { data: { q: "A new wording?" } });
  assert.equal(r.body.video_status, "rejected");
  assert.match(r.body.video_note, /changed/);
  item = (await h.svc("GET", "/api/trivia/service/bank")).body.bank.mc.find((x) => x.id === q.id);
  assert.equal(item.video, undefined);
  // after a rejection a new clip can be requested again; remove clears everything
  r = await h.call("admin", "POST", `/api/trivia/questions/${q.id}/video-request`, { persona: "grandpa-dog" });
  assert.equal(r.body.video_status, "queued");
  assert.equal(r.body.video, null);
  await h.call("admin", "PUT", `/api/trivia/questions/${q.id}/video`, { url: "https://cdn.example.com/d.mp4" });
  r = await h.call("admin", "POST", `/api/trivia/questions/${q.id}/video-review`, { decision: "reject", note: "voice too low" });
  assert.equal(r.body.video_status, "rejected");
  assert.equal(r.body.video_note, "voice too low");
  r = await h.call("admin", "DELETE", `/api/trivia/questions/${q.id}/video`);
  assert.equal(r.body.video_status, "none");
  assert.equal(r.body.video, null);
  assert.equal((await h.call("sam", "POST", `/api/trivia/questions/${q.id}/video-request`, {})).status, 403);
});

test("an answer edit on a multiple-choice question doesn't invalidate a clip, but a wording change does", async () => {
  const h = await imported();
  const q = (await list(h)).questions.find((x) => x.qtype === "mc" && !x.local);
  await h.call("admin", "POST", `/api/trivia/questions/${q.id}/video-request`, {});
  await h.call("admin", "PUT", `/api/trivia/questions/${q.id}/video`, { url: "https://cdn.example.com/e.mp4", secs: 9 });
  await h.call("admin", "POST", `/api/trivia/questions/${q.id}/video-review`, { decision: "approve" });
  const r = await h.call("admin", "PATCH", `/api/trivia/questions/${q.id}`, { data: { answer: "Different answer" } });
  assert.equal(r.body.video_status, "approved");
});
