import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { triviaBase, DEFAULT_TRIVIA_URL } from "../src/tv-screens.js";

const ORIGIN = "https://app.test";
async function setup(extraEnv = {}) {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, HOST_PIN: "123456", ...extraEnv };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Server", "employee") };
  const tok = {}; for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const get = async (who, path, method = "GET") => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: who ? { cookie: `gc_session=${tok[who]}` } : {}, redirect: "manual" }), env);
    return { status: res.status, headers: res.headers, text: await res.text() };
  };
  return { get };
}

test("the old Live TV screens URL redirects to the TV switcher, with no leftover page", async () => {
  const { get } = await setup();
  for (const who of ["admin", "sam", null]) {
    const r = await get(who, who === null ? "/tv-screens/" : "/tv-screens");
    assert.equal(r.status, 302);
    assert.equal(new URL(r.headers.get("location"), ORIGIN).pathname, "/tv-switcher");
    assert.ok(!r.text.includes("<iframe"));
    assert.doesNotMatch(r.text, /Live TV screens/);
  }
});

test("TRIVIA_URL: only a plain https origin is accepted, anything else falls back to the live app", () => {
  assert.equal(triviaBase({}), DEFAULT_TRIVIA_URL);
  assert.equal(triviaBase({ TRIVIA_URL: "https://trivia.gravcapbrewing.com/some/path" }), "https://trivia.gravcapbrewing.com");
  assert.equal(triviaBase({ TRIVIA_URL: "https://127.0.0.1:8883" }), "https://127.0.0.1:8883");
  assert.equal(triviaBase({ TRIVIA_URL: "http://127.0.0.1:8883/" }), "http://127.0.0.1:8883");

  for (const bad of ["http://evil.test", "javascript:alert(1)", "https://u:p@evil.test", "not a url", "https://x.test; script-src *"]) assert.equal(triviaBase({ TRIVIA_URL: bad }), DEFAULT_TRIVIA_URL);
});
