import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { cleanSignup } from "../src/website-signups.js";

const ORIGIN = "https://app.test";
async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, BUSINESS_TZ: "America/Detroit" };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Server", "employee") };
  await db.prepare("INSERT INTO passkeys (user_id, credential_id, public_key, name) VALUES (?, 'cred', 'pk', 'iPhone')").bind(ids.admin).run();
  const tok = {}; for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  let ipN = 10;
  const call = async (who, method, path, payload, headers = {}) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { ...(headers.origin === false ? {} : { origin: headers.origin || ORIGIN }), "content-type": "application/json", "cf-connecting-ip": headers.ip || "203.0.113." + ipN, ...(who ? { cookie: `gc_session=${tok[who]}` } : {}) }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  return { db, call, newIp: () => { ipN++; } };
}

test("cleanSignup: requires a valid email, forces source=website, trims fields", () => {
  assert.throws(() => cleanSignup({}), /email/);
  assert.throws(() => cleanSignup({ email: "nope" }), /look right/);
  const v = cleanSignup({ email: "  Pat@Example.com ", form: "newsletter", utm_source: "flyer", company: "bots" });
  assert.equal(v.email, "pat@example.com");
  assert.equal(v.source, "website");
  assert.equal(v.utm_source, "flyer");
});

test("public signup: saved without Origin (site worker forward); honeypot ignored; owners list and delete; employees can't", async () => {
  const h = await setup();
  const r = await h.call(null, "POST", "/api/public/website/signup", { email: "Pat@Example.com", form: "newsletter", utm_source: "test", utm_medium: "qa" }, { origin: false });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const row = await h.db.prepare("SELECT * FROM website_signups").first();
  assert.equal(row.email, "pat@example.com");
  assert.equal(row.source, "website");
  assert.equal(row.utm_source, "test");

  const hp = await h.call(null, "POST", "/api/public/website/signup", { email: "bot@example.com", company: "Acme" }, { origin: false });
  assert.equal(hp.status, 201);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM website_signups").first()).n, 1);

  assert.equal((await h.call(null, "GET", "/api/website/signups")).status, 401);
  assert.equal((await h.call("sam", "GET", "/api/website/signups")).status, 403);
  assert.equal((await h.call("sam", "GET", "/api/website/signups/count")).status, 403);
  assert.equal((await h.call("sam", "DELETE", `/api/website/signups/${row.id}`)).status, 403);

  const list = (await h.call("admin", "GET", "/api/website/signups")).body;
  assert.equal(list.signups.length, 1);
  assert.equal((await h.call("admin", "GET", "/api/website/signups/count")).body.n, 1);
  assert.equal((await h.call("admin", "DELETE", `/api/website/signups/${row.id}`)).status, 200);
  assert.equal((await h.call("admin", "GET", "/api/website/signups/count")).body.n, 0);
});

test("public signup: bad email is 400; rate limit after five from one IP", async () => {
  const h = await setup();
  assert.equal((await h.call(null, "POST", "/api/public/website/signup", { email: "nope" }, { origin: false })).status, 400);
  for (let i = 0; i < 5; i++) {
    const r = await h.call(null, "POST", "/api/public/website/signup", { email: `n${i}@example.com` }, { origin: false });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  assert.equal((await h.call(null, "POST", "/api/public/website/signup", { email: "n5@example.com" }, { origin: false })).status, 429);
  h.newIp();
  assert.equal((await h.call(null, "POST", "/api/public/website/signup", { email: "other@example.com" }, { origin: false })).status, 201);
});
