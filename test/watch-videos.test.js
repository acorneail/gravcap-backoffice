import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { cleanVideoUrl, videoView, parseClock } from "../src/watch-videos.js";
import { STEP_TYPES, DEFAULT_CLIPS, stepTypeOf } from "../src/data/brewStepVideos.js";
import { BREWING_RECIPES } from "../src/data/brewingSeed.js";

const ORIGIN = "https://app.test";

async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Server", "employee"), bob: await mk("bob@x.com", "Bob Brewer", "employee") };
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'server')").bind(ids.sam).run();
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'brewer')").bind(ids.bob).run();
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}) }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  await call("admin", "PUT", "/api/pos/config", { enabled: true });
  return { db, env, ids, call };
}

test("video links: YouTube links are normalized, other https links kept, everything else refused", () => {
  assert.equal(cleanVideoUrl(""), null);
  assert.equal(cleanVideoUrl("   "), null);
  assert.equal(cleanVideoUrl("https://youtu.be/dCGS067s0zo?t=30"), "https://www.youtube.com/watch?v=dCGS067s0zo&t=30");
  assert.equal(cleanVideoUrl("youtube.com/shorts/dCGS067s0zo"), "https://www.youtube.com/watch?v=dCGS067s0zo");
  assert.equal(cleanVideoUrl("https://vimeo.com/123456"), "https://vimeo.com/123456");
  assert.throws(() => cleanVideoUrl("http://example.com/a.mp4"), /https/);
  assert.throws(() => cleanVideoUrl("javascript:alert(1)"), /https/);
  assert.throws(() => cleanVideoUrl("https://" + "a".repeat(600) + ".com"), /too long/);
  assert.deepEqual(videoView("https://www.youtube.com/watch?v=dCGS067s0zo&t=30"), { url: "https://www.youtube.com/watch?v=dCGS067s0zo&t=30", kind: "youtube", youtube_id: "dCGS067s0zo", start: 30 });
  assert.equal(videoView("https://vimeo.com/123456").kind, "link");
  assert.equal(videoView(null), null);
});

test("menu item videos: owner sets one; the POS item and the Kitchen iPad ticket line get it; other items get nothing", async () => {
  const h = await setup();
  const list = await h.call("admin", "GET", "/api/menu-videos");
  assert.equal(list.status, 200);
  assert.ok(list.body.items.length > 3);
  assert.ok(list.body.items.every((i) => i.video_url === ""));
  let menu = (await h.call("sam", "GET", "/api/pos/menu")).body;
  assert.ok(menu.items.every((i) => !("video" in i)), "no video key at all until a link is set");
  const club = list.body.items.find((i) => /club/i.test(i.name)) || list.body.items[0];
  const put = await h.call("admin", "PUT", `/api/menu-videos/${encodeURIComponent(club.id)}`, { video_url: "https://youtu.be/dCGS067s0zo" });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(put.body.video.youtube_id, "dCGS067s0zo");
  menu = (await h.call("sam", "GET", "/api/pos/menu")).body;
  const withVid = menu.items.filter((i) => i.video);
  assert.deepEqual(withVid.map((i) => i.id), [club.id]);
  assert.equal(withVid[0].video.kind, "youtube");
  // the kitchen board matches ticket lines by item name
  const board = (await h.call("admin", "GET", "/api/kitchen/board")).body;
  const lines = board.tickets.flatMap((t) => t.items);
  const named = lines.filter((i) => i.name.toLowerCase() === club.name.toLowerCase());
  for (const i of named) assert.equal(i.video.youtube_id, "dCGS067s0zo");
  assert.ok(lines.filter((i) => i.name.toLowerCase() !== club.name.toLowerCase()).every((i) => !i.video));
  // blank removes it
  assert.equal((await h.call("admin", "PUT", `/api/menu-videos/${encodeURIComponent(club.id)}`, { video_url: "" })).body.video, null);
  assert.ok((await h.call("sam", "GET", "/api/pos/menu")).body.items.every((i) => !i.video));
  // bad link, unknown item, and non-owners
  assert.equal((await h.call("admin", "PUT", `/api/menu-videos/${encodeURIComponent(club.id)}`, { video_url: "ftp://x.y/z" })).status, 400);
  assert.equal((await h.call("admin", "PUT", "/api/menu-videos/NOPE", { video_url: "https://youtu.be/dCGS067s0zo" })).status, 404);
  assert.equal((await h.call("sam", "PUT", `/api/menu-videos/${encodeURIComponent(club.id)}`, { video_url: "https://youtu.be/dCGS067s0zo" })).status, 403);
  assert.equal((await h.call("sam", "GET", "/api/menu-videos")).status, 403);
});

test("brewing step videos: owner sets one; recipe and every batch checklist (Brew iPad too) show it; brewers can't set them", async () => {
  const h = await setup();
  const recs = (await h.call("admin", "GET", "/api/recipes?book=brewing")).body;
  const rec = (recs.recipes || recs).find((r) => r.book === "brewing" || r.kind === "beer");
  const r = (await h.call("admin", "GET", `/api/recipes/${rec.id}`)).body;
  assert.ok(r.data.steps.length > 0);
  assert.ok(r.data.steps.every((s) => s.video && s.video.youtube_id && s.step_type), "every brewing step gets a shared clip");
  const step = r.data.steps[2];
  const put = await h.call("admin", "PUT", `/api/recipes/${rec.id}/step-videos/${step.id}`, { video_url: "https://youtu.be/dCGS067s0zo?t=5" });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const r2 = (await h.call("bob", "GET", `/api/recipes/${rec.id}`)).body;
  assert.equal(r2.data.steps[2].video.youtube_id, "dCGS067s0zo");
  assert.ok(r2.data.steps.filter((s) => s.id !== step.id).every((s) => s.video && s.video.youtube_id));
  const b = await h.call("bob", "POST", "/api/batches", { recipe_id: rec.id, brew_date: new Date().toISOString().slice(0, 10), vessel: "FV1", brewers: "Bob" });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  const bv = (await h.call("bob", "GET", `/api/batches/${b.body.id}`)).body;
  assert.equal(bv.steps.find((s) => s.id === step.id).video.start, 5);
  // a tick returns the batch with its videos still there
  const tick = await h.call("bob", "POST", `/api/batches/${b.body.id}/steps/${bv.steps[0].id}`, { done: true });
  assert.equal(tick.status, 200, JSON.stringify(tick.body));
  assert.ok(tick.body.steps.find((s) => s.id === step.id).video);
  assert.equal((await h.call("bob", "PUT", `/api/recipes/${rec.id}/step-videos/${step.id}`, { video_url: "https://youtu.be/dCGS067s0zo" })).status, 403);
  assert.equal((await h.call("admin", "PUT", `/api/recipes/${rec.id}/step-videos/zzz-not-a-step`, { video_url: "https://youtu.be/dCGS067s0zo" })).status, 404);
  assert.equal((await h.call("admin", "PUT", `/api/recipes/${rec.id}/step-videos/${step.id}`, { video_url: "" })).body.video, null);
  const after = (await h.call("bob", "GET", `/api/batches/${b.body.id}`)).body;
  const restored = after.steps.find((s) => s.id === step.id);
  assert.ok(restored.video && restored.video.youtube_id !== "dCGS067s0zo", "removing the override falls back to the shared clip");
});

test("parseClock accepts seconds and mm:ss", () => {
  assert.equal(parseClock(""), null);
  assert.equal(parseClock("90"), 90);
  assert.equal(parseClock("1:30"), 90);
  assert.equal(parseClock("1:02:03"), 3723);
  assert.throws(() => parseClock("nope"), /mm:ss/);
});

test("every seeded brewing step maps to a type that has a default video", () => {
  for (const rec of BREWING_RECIPES) {
    for (const s of rec.steps) {
      const type = stepTypeOf(s);
      assert.ok(DEFAULT_CLIPS[type], `${rec.title}: "${s.stage}" / "${s.title}" mapped to ${type} but has no clip`);
      assert.match(DEFAULT_CLIPS[type].youtube_id, /^[A-Za-z0-9_-]{11}$/);
    }
  }
  assert.equal(STEP_TYPES.length, Object.keys(DEFAULT_CLIPS).length);
  assert.ok(STEP_TYPES.every((t) => DEFAULT_CLIPS[t.id]));
});

test("shared brew step videos: public list has every type; owner can change and reset one; others cannot", async () => {
  const h = await setup();
  const pub = await h.call(null, "GET", "/api/brew-videos");
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.equal(pub.body.steps.length, STEP_TYPES.length);
  assert.ok(pub.body.steps.every((s) => s.label && s.description && s.youtube_id && s.title && !("recipe" in s) && !("ingredients" in s)));
  const recs = (await h.call("admin", "GET", "/api/recipes?book=brewing")).body;
  const rec = (recs.recipes || recs).find((r) => r.kind === "beer") || (recs.recipes || recs)[0];
  const before = (await h.call("admin", "GET", `/api/recipes/${rec.id}`)).body;
  const mash = before.data.steps.find((s) => s.step_type === "mash_in") || before.data.steps.find((s) => /mash in/i.test(s.title));
  assert.ok(mash);
  const orig = mash.video.youtube_id;
  const other = DEFAULT_CLIPS.mill;
  const put = await h.call("admin", "PUT", "/api/brew-step-types/mash_in", { url: `https://youtu.be/${other.youtube_id}`, start: "1:30", end: "2:00" });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(put.body.video.youtube_id, other.youtube_id);
  assert.equal(put.body.video.start, 90);
  assert.equal(put.body.video.end, 120);
  const after = (await h.call("bob", "GET", `/api/recipes/${rec.id}`)).body;
  assert.ok(after.data.steps.filter((s) => s.step_type === "mash_in").every((s) => s.video.youtube_id === other.youtube_id && s.video.start === 90));
  const pub2 = (await h.call(null, "GET", "/api/brew-videos")).body;
  assert.equal(pub2.steps.find((s) => s.type === "mash_in").start, 90);
  assert.equal((await h.call("bob", "PUT", "/api/brew-step-types/mash_in", { url: `https://youtu.be/${other.youtube_id}` })).status, 403);
  const reset = await h.call("admin", "PUT", "/api/brew-step-types/mash_in", { reset: true });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  assert.equal(reset.body.video.youtube_id, orig);
});
