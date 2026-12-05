import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { DEFAULT_SAFETY_MODULES } from "../src/data/safetySeed.js";
import { COOK_RECIPES } from "../src/data/cookSeed.js";

const ORIGIN = "https://app.test";

async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async (req) => new Response("fake-mp4", { headers: { "content-type": "video/mp4" } }) }, APP_BASE_URL: ORIGIN };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron Corneail", "admin"), cook: await mk("cook@x.com", "Cy Cook", "employee"), brew: await mk("brew@x.com", "Bo Brewer", "employee"), server: await mk("srv@x.com", "Sam Server", "employee") };
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'cook')").bind(ids.cook).run();
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'brewer')").bind(ids.brew).run();
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'server')").bind(ids.server).run();
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const raw = async (who, method, path, payload, headers = {}) => worker.fetch(new Request(ORIGIN + path, {
    method, headers: { origin: ORIGIN, ...(payload !== undefined ? { "content-type": "application/json" } : {}), ...(who ? { cookie: `gc_session=${tok[who]}` } : {}), ...headers },
    body: payload === undefined ? undefined : JSON.stringify(payload)
  }), env);
  const call = async (who, method, path, payload) => {
    const res = await raw(who, method, path, payload);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body, headers: res.headers };
  };
  return { db, env, ids, call, raw };
}

function answersFor(slug, { wrong = 0 } = {}) {
  const m = DEFAULT_SAFETY_MODULES.find((x) => x.slug === slug);
  const answers = {};
  m.quiz.forEach((q, i) => { answers[q.id] = i < wrong ? (q.answer === 0 ? 1 : 0) : q.answer; });
  return answers;
}

test("default safety modules have 5–10 quiz questions that match the seed videos", () => {
  for (const m of DEFAULT_SAFETY_MODULES) {
    assert.ok(m.quiz.length >= 5 && m.quiz.length <= 10, m.slug);
    for (const q of m.quiz) {
      assert.ok(q.prompt.length > 8);
      assert.ok(q.choices.length >= 2 && q.choices.length <= 6);
      assert.ok(q.answer >= 0 && q.answer < q.choices.length);
    }
    assert.equal(m.pass_threshold, 80);
    assert.equal(m.youtube_id.length, 11, m.slug);
  }
  const food = DEFAULT_SAFETY_MODULES.find((m) => m.slug === "food");
  const brew = DEFAULT_SAFETY_MODULES.find((m) => m.slug === "brew");
  const bar = DEFAULT_SAFETY_MODULES.find((m) => m.slug === "bar");
  assert.equal(food.youtube_id, "71bKF2lE37E");
  assert.equal(bar.youtube_id, "JUKB08jvbF8");
  assert.equal(brew.youtube_id, "iyrgFZ2z6wY");
  assert.equal(brew.videos.length, 2);
  assert.equal(brew.videos[0].youtube_id, "iyrgFZ2z6wY");
  assert.equal(brew.videos[1].youtube_id, "BeaX0IRjyd8");
});

test("cooks, brewers, and servers are auto-assigned the module for their group", async () => {
  const h = await setup();
  const cook = await h.call("cook", "GET", "/api/safety/me");
  assert.equal(cook.status, 200, JSON.stringify(cook.body));
  assert.deepEqual(cook.body.modules.map((m) => m.slug).sort(), ["food"]);
  assert.equal(cook.body.pending, 1);
  const brew = await h.call("brew", "GET", "/api/safety/me");
  assert.deepEqual(brew.body.modules.map((m) => m.slug), ["brew"]);
  const srv = await h.call("server", "GET", "/api/safety/me");
  assert.deepEqual(srv.body.modules.map((m) => m.slug), ["bar"]);
  // Quiz payloads for staff never include the answer key
  const open = await h.call("cook", "GET", `/api/safety/modules/${cook.body.modules[0].id}`);
  assert.equal(open.status, 200);
  assert.ok(open.body.quiz.length >= 5);
  assert.equal(open.body.quiz[0].answer, undefined);
  assert.ok(open.body.attestation.includes("not a certification"));
});

test("staff must watch, then quiz; a passing signed attempt is recorded; a fail keeps history and allows a retake", async () => {
  const h = await setup();
  const mine = (await h.call("cook", "GET", "/api/safety/me")).body.modules[0];
  assert.equal((await h.call("cook", "POST", `/api/safety/modules/${mine.id}/quiz`, { answers: answersFor("food") })).status, 409);
  const watched = await h.call("cook", "POST", `/api/safety/modules/${mine.id}/watched`, {});
  assert.equal(watched.status, 200);
  // Fail first (all wrong — well under 80%)
  const fail = await h.call("cook", "POST", `/api/safety/modules/${mine.id}/quiz`, { answers: answersFor("food", { wrong: 8 }) });
  assert.equal(fail.status, 200, JSON.stringify(fail.body));
  assert.equal(fail.body.passed, false);
  assert.ok(fail.body.missed.length >= 1);
  const signedFail = await h.call("cook", "POST", `/api/safety/attempts/${fail.body.attempt_id}/sign`, { typed_name: "Cy Cook", esign: true });
  assert.equal(signedFail.status, 200);
  assert.equal(signedFail.body.passed, false);
  // Retake: watch again (new attempt) and pass
  await h.call("cook", "POST", `/api/safety/modules/${mine.id}/watched`, {});
  const pass = await h.call("cook", "POST", `/api/safety/modules/${mine.id}/quiz`, { answers: answersFor("food") });
  assert.equal(pass.body.passed, true);
  assert.ok(pass.body.score >= 80);
  const signed = await h.call("cook", "POST", `/api/safety/attempts/${pass.body.attempt_id}/sign`, { typed_name: "Cy Cook", esign: true });
  assert.equal(signed.body.passed, true);
  const mine2 = await h.call("cook", "GET", "/api/safety/me");
  assert.equal(mine2.body.pending, 0);
  assert.equal(mine2.body.modules[0].status, "passed");
  assert.equal(mine2.body.modules[0].attempts.length, 2);
});

test("moving jobs drops unstarted old-position modules and assigns the new one", async () => {
  const h = await setup();
  await h.call("cook", "GET", "/api/safety/me");
  const before = await h.db.prepare("SELECT module_id FROM safety_assignments WHERE user_id = ?").bind(h.ids.cook).all();
  assert.ok(before.results.length >= 1);
  const moved = await h.call("admin", "PUT", `/api/users/${h.ids.cook}/groups`, { groups: ["server"] });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const mine = await h.call("cook", "GET", "/api/safety/me");
  assert.deepEqual(mine.body.modules.map((m) => m.slug).sort(), ["bar"]);
});

test("moving jobs keeps a completed module's assignment and attempt history", async () => {
  const h = await setup();
  const mine = (await h.call("cook", "GET", "/api/safety/me")).body.modules[0];
  await h.call("cook", "POST", `/api/safety/modules/${mine.id}/watched`, {});
  const pass = await h.call("cook", "POST", `/api/safety/modules/${mine.id}/quiz`, { answers: answersFor("food") });
  await h.call("cook", "POST", `/api/safety/attempts/${pass.body.attempt_id}/sign`, { typed_name: "Cy Cook", esign: true });
  const moved = await h.call("admin", "PUT", `/api/users/${h.ids.cook}/groups`, { groups: ["server"] });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const after = await h.call("cook", "GET", "/api/safety/me");
  const slugs = after.body.modules.map((m) => m.slug).sort();
  assert.deepEqual(slugs, ["bar", "food"]);
  const food = after.body.modules.find((m) => m.slug === "food");
  assert.equal(food.status, "passed");
  assert.ok(food.attempts.length >= 1);
});

test("changing a job title on the employee profile auto-assigns the mapped module", async () => {
  const h = await setup();
  const extra = (await h.db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES ('new@x.com', 'Pat New', 'employee', 'x', datetime('now'))").run()).meta.last_row_id;
  // Direct profile save (same path as the Manager Station / HR form)
  const { saveProfile } = await import("../src/stations/hr.js");
  await saveProfile(h.env, { id: h.ids.admin, name: "Aaron Corneail", role: "admin" }, extra, { position: "Line Cook" });
  const tok = await createSession(h.db, extra);
  const res = await h.raw(null, "GET", "/api/safety/me", undefined, { cookie: `gc_session=${tok}` });
  const body = await res.json();
  assert.deepEqual(body.modules.map((m) => m.slug), ["food"]);
});

test("owner can edit the quiz, and reassign so people must retake", async () => {
  const h = await setup();
  await h.call("cook", "GET", "/api/safety/me");
  const mods = (await h.call("admin", "GET", "/api/safety/admin/modules")).body.modules;
  const food = mods.find((m) => m.slug === "food");
  const quiz = food.quiz.map((q) => ({ ...q }));
  quiz[0] = { ...quiz[0], prompt: quiz[0].prompt + " (updated)" };
  const saved = await h.call("admin", "PUT", `/api/safety/admin/modules/${food.id}`, { title: food.title, description: food.description, pass_threshold: 85, quiz });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.needs_reassign, true);
  assert.equal(saved.body.module.pass_threshold, 85);
  const re = await h.call("admin", "POST", `/api/safety/admin/modules/${food.id}/reassign`, { scope: "assigned" });
  assert.equal(re.body.count >= 1, true);
  const dash = await h.call("admin", "GET", "/api/safety/admin/dashboard");
  assert.equal(dash.status, 200);
  const row = dash.body.rows.find((r) => r.user_id === h.ids.cook && r.slug === "food");
  assert.equal(row.assigned, true);
  assert.equal(row.passed, false);
  const csv = await h.raw("admin", "GET", "/api/safety/admin/export.csv");
  assert.equal(csv.status, 200);
  const text = await csv.text();
  assert.match(text, /Name,Email/);
  assert.match(text, /Cy Cook/);
});

test("staff cannot edit modules; owner can reset the default video", async () => {
  const h = await setup();
  const mods = (await h.call("admin", "GET", "/api/safety/admin/modules")).body.modules;
  const food = mods.find((m) => m.slug === "food");
  assert.equal((await h.call("cook", "PUT", `/api/safety/admin/modules/${food.id}`, { title: "Nope" })).status, 403);
  const reset = await h.call("admin", "POST", `/api/safety/admin/modules/${food.id}/reset-video`, {});
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  assert.equal(reset.body.module.video.kind, "youtube");
  assert.equal(reset.body.module.video.youtube_id, "71bKF2lE37E");
  const brew = mods.find((m) => m.slug === "brew");
  assert.equal(brew.video.youtube_id, "iyrgFZ2z6wY");
  assert.equal(brew.videos.length, 2);
  assert.deepEqual(brew.videos.map((v) => v.youtube_id), ["iyrgFZ2z6wY", "BeaX0IRjyd8"]);
  const bar = mods.find((m) => m.slug === "bar");
  assert.equal(bar.video.youtube_id, "JUKB08jvbF8");
});

test("prior official YouTube defaults are upgraded, including brew's second video and a new quiz", async () => {
  const h = await setup();
  await h.call("admin", "GET", "/api/safety/admin/modules");
  await h.db.prepare(
    "UPDATE safety_modules SET youtube_id = 'GX1wsNcUq6E', youtube_title = 'Brewers Association Brewery Safety Training', youtube_channel = 'Brewers Association', video_title = 'Brewers Association Brewery Safety Training', quiz_json = '[{\"id\":\"old\"}]' WHERE slug = 'brew'"
  ).run();
  const { ensureSafetySeeded } = await import("../src/safety-training.js");
  await ensureSafetySeeded(h.db);
  const mods = (await h.call("admin", "GET", "/api/safety/admin/modules")).body.modules;
  const brew = mods.find((m) => m.slug === "brew");
  assert.equal(brew.video.youtube_id, "iyrgFZ2z6wY");
  assert.equal(brew.videos.length, 2);
  assert.equal(brew.videos[1].youtube_id, "BeaX0IRjyd8");
  assert.ok(brew.quiz.length >= 5);
  assert.notEqual(brew.quiz[0].id, "old");
});

test("seeded cook recipes get a default how-to video; cooks can play, only owners can replace or remove", async () => {
  const h = await setup();
  const list = await h.call("cook", "GET", "/api/cook-recipes");
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.recipes.length, COOK_RECIPES.length);
  assert.ok(list.body.recipes.every((r) => r.has_video && r.video && r.video.kind === "youtube" && r.video.youtube_id));
  const burger = list.body.recipes.find((r) => r.slug === "starter-classic-burger");
  const detail = await h.call("cook", "GET", `/api/cook-recipes/${burger.id}`);
  assert.equal(detail.body.video.youtube_id, "Pv15WV-g-Z0");
  assert.equal(detail.body.default_video.youtube_id, "Pv15WV-g-Z0");
  assert.equal(detail.body.video.kind, "youtube");
  assert.equal((await h.call("cook", "PUT", `/api/cook-recipes/${burger.id}/video`, { remove: true })).status, 403);
  const removed = await h.call("admin", "PUT", `/api/cook-recipes/${burger.id}/video`, { remove: true });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(removed.body.video, null);
  const restored = await h.call("admin", "POST", `/api/cook-recipes/${burger.id}/video/default`, {});
  assert.equal(restored.body.video.kind, "youtube");
  assert.equal(restored.body.video.youtube_id, "Pv15WV-g-Z0");
});

test("dashboard CSV includes assignment, watched, score, signed, and date columns", async () => {
  const h = await setup();
  await h.call("cook", "GET", "/api/safety/me");
  const csv = await (await h.raw("admin", "GET", "/api/safety/admin/export.csv")).text();
  for (const col of ["Assigned", "Watched", "Score", "Signed", "Signed at"]) assert.match(csv, new RegExp(col));
});

test("owner can replace the second brew video without dropping the first", async () => {
  const h = await setup();
  const mods = (await h.call("admin", "GET", "/api/safety/admin/modules")).body.modules;
  const brew = mods.find((m) => m.slug === "brew");
  const beforeQuiz = brew.quiz[0].id;
  const r = await h.call("admin", "POST", `/api/safety/admin/modules/${brew.id}/video`, {
    slot: 1,
    video: { kind: "youtube", youtube_id: "AAAAAAAAAAA", title: "Replacement confined space video", channel: "Owner pick" }
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.needs_reassign, true);
  assert.equal(r.body.module.videos.length, 2);
  assert.equal(r.body.module.videos[0].youtube_id, "iyrgFZ2z6wY");
  assert.equal(r.body.module.videos[1].youtube_id, "AAAAAAAAAAA");
  assert.equal(r.body.module.quiz[0].id, beforeQuiz);
  const reset = await h.call("admin", "POST", `/api/safety/admin/modules/${brew.id}/reset-video`, {});
  assert.deepEqual(reset.body.module.videos.map((v) => v.youtube_id), ["iyrgFZ2z6wY", "BeaX0IRjyd8"]);
});

test("owner can add and remove quiz questions, keeping at least one", async () => {
  const h = await setup();
  const food = (await h.call("admin", "GET", "/api/safety/admin/modules")).body.modules.find((m) => m.slug === "food");
  const quiz = [
    { prompt: "Only question left?", choices: ["Yes", "No"], answer: 0 }
  ];
  const saved = await h.call("admin", "PUT", `/api/safety/admin/modules/${food.id}`, { quiz });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.module.quiz.length, 1);
  assert.equal(saved.body.module.quiz[0].prompt, "Only question left?");
  const empty = await h.call("admin", "PUT", `/api/safety/admin/modules/${food.id}`, { quiz: [] });
  assert.equal(empty.status, 400);
});
