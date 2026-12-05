// HR Safety Training: modules (video + quiz + typed-name e-signature), auto-assignment
// by group / role / position, attempt history, and the owner completion dashboard.
import { HttpError, json, readJson } from "./lib/http.js";
import { writeAudit } from "./lib/auth.js";
import { GROUPS, GROUP_LABELS, groupsOf } from "./recipes.js";
import { DEFAULT_SAFETY_MODULES, SAFETY_SEED_KEY, DEFAULT_PASS_THRESHOLD, defaultSafetyVideo, defaultSafetyVideos } from "./data/safetySeed.js";
import { playable, youtubeVideo, normalizeStepVideo, streamVideo, streamAssetFile } from "./stations/videos.js";
import { cleanStr } from "./stations/core.js";
import { pushToUsers, pushConfig } from "./push.js";

const ATTESTATION = (title) =>
  `I confirm that I watched GravCap's ${title} training, completed the quiz on my own, and that the score shown is mine. I understand this is a starter overview, not a certification, and I will follow GravCap procedures and Michigan and local health department rules.`;

function parseQuiz(raw) {
  try { return typeof raw === "string" ? JSON.parse(raw) : (raw || []); } catch { return []; }
}

function publicQuiz(quiz) {
  return (quiz || []).map((q) => ({ id: q.id, prompt: q.prompt, choices: q.choices }));
}

function publicVideo(row) {
  if (!row) return null;
  if (row.video_kind === "asset" || row.kind === "asset") {
    return { kind: "asset", asset_key: row.asset_key, title: row.video_title || row.title, is_default: true };
  }
  if (row.video_kind === "youtube" || row.kind === "youtube") {
    const def = defaultSafetyVideo(row.slug);
    const isDefault = !!(def && def.youtube_id === row.youtube_id);
    return playable({ kind: "youtube", youtube_id: row.youtube_id, title: row.youtube_title || row.video_title || row.title, channel: row.youtube_channel, start: row.start_s ?? null, end: row.end_s ?? null, is_default: isDefault });
  }
  if (row.video_kind === "upload" || row.kind === "upload") {
    return playable({ kind: "upload", video_id: row.video_id, title: row.video_title || row.title });
  }
  return null;
}

function parseVideosJson(raw) {
  try {
    const a = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(a) && a.length ? a : null;
  } catch { return null; }
}

function storedToPublic(v, def = null) {
  if (!v) return null;
  const kind = v.kind || v.video_kind;
  if (kind === "asset") {
    return { kind: "asset", asset_key: v.asset_key, title: v.video_title || v.title, is_default: true };
  }
  if (kind === "youtube") {
    const isDefault = !!(def && def.youtube_id === v.youtube_id);
    return playable({ kind: "youtube", youtube_id: v.youtube_id, title: v.youtube_title || v.video_title || v.title, channel: v.youtube_channel || v.channel, start: v.start_s ?? v.start ?? null, end: v.end_s ?? v.end ?? null, is_default: isDefault });
  }
  if (kind === "upload") {
    return playable({ kind: "upload", video_id: v.video_id, title: v.video_title || v.title });
  }
  return null;
}

function videoFieldsFromPublic(v) {
  if (!v) return { video_kind: "youtube", asset_key: null, youtube_id: null, youtube_title: null, youtube_channel: null, start_s: null, end_s: null, video_id: null, video_title: null };
  if (v.video_kind) {
    return { video_kind: v.video_kind, asset_key: v.asset_key || null, youtube_id: v.youtube_id || null, youtube_title: v.youtube_title || null, youtube_channel: v.youtube_channel || null, start_s: v.start_s ?? null, end_s: v.end_s ?? null, video_id: v.video_id || null, video_title: v.video_title || v.title || null };
  }
  if (v.kind === "asset") return { video_kind: "asset", asset_key: v.asset_key, youtube_id: null, youtube_title: null, youtube_channel: null, start_s: null, end_s: null, video_id: null, video_title: v.title || "Safety training" };
  if (v.kind === "upload") return { video_kind: "upload", asset_key: null, youtube_id: null, youtube_title: null, youtube_channel: null, start_s: null, end_s: null, video_id: v.video_id, video_title: v.title || "Safety training" };
  return { video_kind: "youtube", asset_key: null, youtube_id: v.youtube_id, youtube_title: v.title || v.youtube_title, youtube_channel: v.channel || v.youtube_channel, start_s: v.start ?? v.start_s ?? null, end_s: v.end ?? v.end_s ?? null, video_id: null, video_title: v.title || v.youtube_title };
}

function toStoredVideo(v) {
  const f = videoFieldsFromPublic(v);
  return { kind: f.video_kind, asset_key: f.asset_key, youtube_id: f.youtube_id, youtube_title: f.youtube_title, youtube_channel: f.youtube_channel, start_s: f.start_s, end_s: f.end_s, video_id: f.video_id, title: f.video_title };
}

function videosFromRow(row) {
  const defs = defaultSafetyVideos(row && row.slug);
  const stored = parseVideosJson(row && row.videos_json);
  if (stored) return stored.map((v, i) => storedToPublic(v, defs[i] || null)).filter(Boolean);
  const primary = publicVideo(row);
  if (primary && primary.is_default && defs.length > 1) return defs;
  return primary ? [primary] : [];
}

function listMatchesDefaults(slug, list) {
  const defs = defaultSafetyVideos(slug);
  if (!defs.length || list.length !== defs.length) return false;
  return list.every((v, i) => v && v.kind === "youtube" && v.youtube_id === defs[i].youtube_id);
}

function publicVideos(row) {
  return videosFromRow(row);
}

function withVideos(obj, row) {
  const videos = publicVideos(row);
  return { ...obj, video: videos[0] || null, videos };
}

export function defaultAssetVideo(key, title) {
  return { kind: "asset", asset_key: key, title, is_default: true };
}

export async function ensureSafetySeeded(db) {
  const already = await db.prepare("SELECT 1 x FROM settings WHERE key = ?").bind(SAFETY_SEED_KEY).first();
  if (!already) {
    const stmts = [];
    for (const m of DEFAULT_SAFETY_MODULES) {
      stmts.push(db.prepare(
        `INSERT INTO safety_modules (slug, title, description, sort_order, active, builtin, video_kind, asset_key, youtube_id, youtube_title, youtube_channel, video_title, pass_threshold, quiz_json, content_version)
         SELECT ?, ?, ?, ?, 1, 1, 'youtube', NULL, ?, ?, ?, ?, ?, ?, 1
          WHERE NOT EXISTS (SELECT 1 FROM safety_modules s WHERE s.slug = ?)`
      ).bind(m.slug, m.title, m.description, m.sort_order, m.youtube_id, m.youtube_title, m.youtube_channel, m.video_title, m.pass_threshold, JSON.stringify(m.quiz), m.slug));
      for (const tgt of m.targets) {
        stmts.push(db.prepare(
          `INSERT OR IGNORE INTO safety_module_targets (module_id, target_type, target_value)
           SELECT id, ?, ? FROM safety_modules WHERE slug = ?`
        ).bind(tgt.type, tgt.value, m.slug));
      }
    }
    await db.batch(stmts);
    await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind(SAFETY_SEED_KEY, new Date().toISOString()).run();
  }
  await upgradeSafetyDefaults(db);
}

/** Replace generated MP4 defaults on builtin modules with the current YouTube how-tos and matching quizzes. Leave owner-replaced videos and custom quizzes alone. */
async function upgradeSafetyDefaults(db) {
  const rows = (await db.prepare("SELECT * FROM safety_modules WHERE builtin = 1").all()).results;
  for (const row of rows) {
    const m = DEFAULT_SAFETY_MODULES.find((x) => x.slug === row.slug);
    if (!m) continue;
    const stillAsset = row.video_kind === "asset";
    const alreadyDefault = row.video_kind === "youtube" && row.youtube_id === m.youtube_id;
    const priorDefault = row.video_kind === "youtube" && (m.prior_youtube_ids || []).includes(row.youtube_id);
    if (!stillAsset && alreadyDefault) continue;
    if (!stillAsset && row.video_kind !== "youtube") continue; // upload or something custom
    if (!stillAsset && row.youtube_id && row.youtube_id !== m.youtube_id && !priorDefault) continue; // owner picked a different YouTube
    const sets = [`video_kind = 'youtube'`, "asset_key = NULL", "youtube_id = ?", "youtube_title = ?", "youtube_channel = ?", "video_title = ?", "start_s = NULL", "end_s = NULL", "video_id = NULL", "description = ?", "updated_at = datetime('now')"];
    const vals = [m.youtube_id, m.youtube_title, m.youtube_channel, m.video_title, m.description];
    if (stillAsset || priorDefault || row.youtube_id !== m.youtube_id) {
      sets.push("quiz_json = ?", "content_version = content_version + 1");
      vals.push(JSON.stringify(m.quiz));
    }
    vals.push(row.id);
    await db.prepare(`UPDATE safety_modules SET ${sets.join(", ")} WHERE id = ?`).bind(...vals).run();
  }
}

function requireAdmin(user) {
  if (!user || user.role !== "admin") throw new HttpError(403, "Owners and managers only.");
}
function requireUser(user) {
  if (!user || user.device) throw new HttpError(401, "Please sign in.");
}

async function moduleRow(db, idOrSlug) {
  const byId = await db.prepare("SELECT * FROM safety_modules WHERE id = ?").bind(+idOrSlug || 0).first();
  if (byId) return byId;
  return db.prepare("SELECT * FROM safety_modules WHERE slug = ?").bind(String(idOrSlug || "")).first();
}

async function requireModule(db, idOrSlug, { activeOnly = false } = {}) {
  const m = await moduleRow(db, idOrSlug);
  if (!m) throw new HttpError(404, "That safety module isn't here.");
  if (activeOnly && !m.active) throw new HttpError(404, "That safety module isn't available.");
  return m;
}

async function userProfile(db, userId) {
  const u = await db.prepare("SELECT id, name, email, role, disabled FROM users WHERE id = ?").bind(userId).first();
  if (!u) return null;
  const p = await db.prepare("SELECT position FROM employee_profiles WHERE user_id = ?").bind(userId).first();
  const groups = await groupsOf(db, userId);
  return { ...u, position: (p && p.position) || "", groups };
}

/** Modules this person should have, based on the current mapping. */
export async function modulesForPerson(db, person) {
  const targets = (await db.prepare(
    `SELECT t.module_id, t.target_type, t.target_value, m.active
       FROM safety_module_targets t JOIN safety_modules m ON m.id = t.module_id WHERE m.active = 1`
  ).all()).results;
  const want = new Set();
  const pos = String(person.position || "").trim().toLowerCase();
  const groups = new Set(person.groups || []);
  for (const t of targets) {
    if (t.target_type === "group" && groups.has(t.target_value)) want.add(t.module_id);
    else if (t.target_type === "role" && person.role === t.target_value) want.add(t.module_id);
    else if (t.target_type === "position" && pos && pos === String(t.target_value).trim().toLowerCase()) want.add(t.module_id);
  }
  return [...want];
}

/** Auto-assigned reasons that can be dropped when a job move no longer maps to the module. */
const AUTO_ASSIGN_REASONS = new Set(["hire", "position_change", "groups_change", "mapping_change", "sync", "manual_sync"]);

async function assignmentStarted(db, userId, moduleId, status) {
  if (status === "passed") return true;
  const row = await db.prepare(
    `SELECT 1 x FROM safety_attempts
      WHERE user_id = ? AND module_id = ? AND (watched_at IS NOT NULL OR finished_at IS NOT NULL)
      LIMIT 1`
  ).bind(userId, moduleId).first();
  return !!row;
}

/**
 * Assign any modules the person's current group, role, or position maps to.
 * When someone moves jobs, unstarted auto-assigned modules for the old position are dropped
 * (completed history and any started attempt stay).
 */
export async function syncSafetyForUser(env, userId, { reason = "sync", actor = null, notify = true } = {}) {
  const db = env.DB;
  await ensureSafetySeeded(db);
  const person = await userProfile(db, userId);
  if (!person || person.disabled) return { added: [], dropped: [] };
  const want = await modulesForPerson(db, person);
  const existing = (await db.prepare("SELECT * FROM safety_assignments WHERE user_id = ?").bind(userId).all()).results;
  const have = new Set(existing.map((r) => r.module_id));
  const wantSet = new Set(want);
  const dropped = [];
  for (const row of existing) {
    if (wantSet.has(row.module_id)) continue;
    if (!AUTO_ASSIGN_REASONS.has(row.assigned_reason)) continue;
    if (await assignmentStarted(db, userId, row.module_id, row.status)) continue;
    await db.prepare("DELETE FROM safety_assignments WHERE id = ?").bind(row.id).run();
    dropped.push({ id: row.module_id });
  }
  const added = [];
  for (const mid of want) {
    if (have.has(mid)) continue;
    const m = await db.prepare("SELECT id, title, content_version FROM safety_modules WHERE id = ? AND active = 1").bind(mid).first();
    if (!m) continue;
    await db.prepare(
      `INSERT OR IGNORE INTO safety_assignments (user_id, module_id, assigned_reason, assigned_by_name, content_version, status)
       VALUES (?, ?, ?, ?, ?, 'assigned')`
    ).bind(userId, m.id, reason, actor ? actor.name : "System", m.content_version).run();
    added.push({ id: m.id, title: m.title });
  }
  if (added.length && notify && person.role !== "admin") {
    try {
      if (pushConfig(env).enabled) {
        const names = added.map((a) => a.title).join(", ");
        await pushToUsers(env, [userId], {
          title: added.length === 1 ? "Safety training assigned" : "Safety training assigned",
          body: added.length === 1 ? `Please complete ${names}.` : `Please complete: ${names}.`,
          url: "/safety-training.html"
        }, { kind: "safety" });
      }
    } catch (e) { console.error("safety push failed", e && e.message); }
  }
  return { added, dropped };
}

export async function syncSafetyForAll(env, { reason = "sync", actor = null, notify = false } = {}) {
  await ensureSafetySeeded(env.DB);
  const ids = (await env.DB.prepare("SELECT id FROM users WHERE disabled = 0").all()).results.map((r) => r.id);
  const summary = [];
  for (const id of ids) {
    const r = await syncSafetyForUser(env, id, { reason, actor, notify });
    if (r.added.length || (r.dropped && r.dropped.length)) summary.push({ user_id: id, added: r.added, dropped: r.dropped });
  }
  return { users: summary.length, assignments: summary.reduce((n, s) => n + s.added.length, 0), dropped: summary.reduce((n, s) => n + (s.dropped ? s.dropped.length : 0), 0) };
}

async function latestAttempt(db, userId, moduleId) {
  return db.prepare(
    "SELECT * FROM safety_attempts WHERE user_id = ? AND module_id = ? ORDER BY id DESC LIMIT 1"
  ).bind(userId, moduleId).first();
}

async function assignmentOf(db, userId, moduleId) {
  return db.prepare("SELECT * FROM safety_assignments WHERE user_id = ? AND module_id = ?").bind(userId, moduleId).first();
}

function attemptView(a) {
  if (!a) return null;
  return {
    id: a.id, content_version: a.content_version, started_at: a.started_at, watched_at: a.watched_at,
    finished_at: a.finished_at, score: a.score, passed: a.passed == null ? null : !!a.passed,
    missed: a.missed_json ? parseQuiz(a.missed_json) : null,
    signature_name: a.signature_name, signed_at: a.signed_at
  };
}

export async function mySafety(env, user) {
  requireUser(user);
  await ensureSafetySeeded(env.DB);
  await syncSafetyForUser(env, user.id, { reason: "sync", notify: false });
  const rows = (await env.DB.prepare(
    `SELECT a.*, m.slug, m.title, m.description, m.video_kind, m.asset_key, m.youtube_id, m.youtube_title, m.youtube_channel,
            m.start_s, m.end_s, m.video_id, m.video_title, m.pass_threshold, m.content_version AS module_version, m.quiz_json, m.active
       FROM safety_assignments a JOIN safety_modules m ON m.id = a.module_id
      WHERE a.user_id = ? AND m.active = 1
      ORDER BY m.sort_order, m.title`
  ).bind(user.id).all()).results;
  const attemptsBy = {};
  const allAttempts = (await env.DB.prepare(
    "SELECT * FROM safety_attempts WHERE user_id = ? ORDER BY id DESC"
  ).bind(user.id).all()).results;
  for (const a of allAttempts) (attemptsBy[a.module_id] ||= []).push(attemptView(a));
  const modules = rows.map((r) => {
    const attempts = attemptsBy[r.module_id] || [];
    const current = r.status === "passed"; // a pass stands until the owner reassigns the new version
    return withVideos({
      id: r.module_id, slug: r.slug, title: r.title, description: r.description,
      pass_threshold: r.pass_threshold,
      content_version: r.module_version, assigned_version: r.content_version,
      assigned_at: r.assigned_at, assigned_reason: r.assigned_reason,
      status: current ? "passed" : "assigned",
      passed_at: current ? r.passed_at : null, passed_score: current ? r.passed_score : null,
      needs_retake: !current && attempts.some((x) => x.passed),
      watched: !!(attempts.find((x) => x.content_version === r.module_version && x.watched_at)),
      quiz_length: parseQuiz(r.quiz_json).length,
      attempts, last_attempt: attempts[0] || null
    }, r);
  });
  const pending = modules.filter((m) => m.status !== "passed").length;
  return { modules, pending, attestation_sample: ATTESTATION("this") };
}

export async function openModule(env, user, id) {
  requireUser(user);
  await ensureSafetySeeded(env.DB);
  const m = await requireModule(env.DB, id, { activeOnly: true });
  const asg = await assignmentOf(env.DB, user.id, m.id);
  if (!asg && user.role !== "admin") throw new HttpError(403, "This module hasn't been assigned to you.");
  const attempts = (await env.DB.prepare(
    "SELECT * FROM safety_attempts WHERE user_id = ? AND module_id = ? ORDER BY id DESC"
  ).bind(user.id, m.id).all()).results.map(attemptView);
  const watched = !!(attempts.find((x) => x.content_version === m.content_version && x.watched_at));
  const currentPass = asg && asg.status === "passed" && asg.content_version === m.content_version;
  return withVideos({
    id: m.id, slug: m.slug, title: m.title, description: m.description,
    pass_threshold: m.pass_threshold, content_version: m.content_version,
    quiz: publicQuiz(parseQuiz(m.quiz_json)),
    assigned: !!asg, status: currentPass ? "passed" : (asg ? "assigned" : "unassigned"),
    passed_at: currentPass ? asg.passed_at : null, passed_score: currentPass ? asg.passed_score : null,
    watched, attempts, last_attempt: attempts[0] || null,
    attestation: ATTESTATION(m.title)
  }, m);
}

export async function markWatched(env, user, id, request) {
  requireUser(user);
  const m = await requireModule(env.DB, id, { activeOnly: true });
  const asg = await assignmentOf(env.DB, user.id, m.id);
  if (!asg && user.role !== "admin") throw new HttpError(403, "This module hasn't been assigned to you.");
  // Reuse an open (unfinished, unsigned) attempt for this version, or start a new one.
  let a = await env.DB.prepare(
    `SELECT * FROM safety_attempts WHERE user_id = ? AND module_id = ? AND content_version = ? AND finished_at IS NULL
      ORDER BY id DESC LIMIT 1`
  ).bind(user.id, m.id, m.content_version).first();
  if (!a) {
    const r = await env.DB.prepare(
      "INSERT INTO safety_attempts (user_id, module_id, content_version, watched_at, ip, user_agent) VALUES (?, ?, ?, datetime('now'), ?, ?)"
    ).bind(user.id, m.id, m.content_version, (request && request.headers.get("cf-connecting-ip")) || null, (request && (request.headers.get("user-agent") || "")).slice(0, 300) || null).run();
    a = await env.DB.prepare("SELECT * FROM safety_attempts WHERE id = ?").bind(r.meta.last_row_id).first();
  } else if (!a.watched_at) {
    await env.DB.prepare("UPDATE safety_attempts SET watched_at = datetime('now') WHERE id = ?").bind(a.id).run();
    a = await env.DB.prepare("SELECT * FROM safety_attempts WHERE id = ?").bind(a.id).first();
  }
  return { ok: true, attempt_id: a.id, watched: true };
}

export async function submitQuiz(env, user, id, body) {
  requireUser(user);
  const m = await requireModule(env.DB, id, { activeOnly: true });
  const asg = await assignmentOf(env.DB, user.id, m.id);
  if (!asg && user.role !== "admin") throw new HttpError(403, "This module hasn't been assigned to you.");
  const quiz = parseQuiz(m.quiz_json);
  if (!quiz.length) throw new HttpError(400, "This module doesn't have a quiz yet. Ask a manager.");
  let a = await env.DB.prepare(
    `SELECT * FROM safety_attempts WHERE user_id = ? AND module_id = ? AND content_version = ? AND finished_at IS NULL
      ORDER BY id DESC LIMIT 1`
  ).bind(user.id, m.id, m.content_version).first();
  if (!a || !a.watched_at) throw new HttpError(409, "Watch the video first, then take the quiz.");
  const given = body && typeof body.answers === "object" && body.answers ? body.answers : {};
  const missed = [];
  let correct = 0;
  const answers = quiz.map((q) => {
    const choice = Number(given[q.id]);
    const ok = Number.isInteger(choice) && choice === q.answer;
    if (ok) correct += 1;
    else missed.push({ id: q.id, prompt: q.prompt, choices: q.choices, chosen: Number.isInteger(choice) ? choice : null, answer: q.answer });
    return { id: q.id, choice: Number.isInteger(choice) ? choice : null, correct: ok };
  });
  const score = Math.round((correct / quiz.length) * 100);
  const passed = score >= (m.pass_threshold || DEFAULT_PASS_THRESHOLD);
  await env.DB.prepare(
    `UPDATE safety_attempts SET finished_at = datetime('now'), score = ?, passed = ?, answers_json = ?, missed_json = ? WHERE id = ?`
  ).bind(score, passed ? 1 : 0, JSON.stringify(answers), JSON.stringify(missed), a.id).run();
  return {
    attempt_id: a.id, score, passed, pass_threshold: m.pass_threshold, correct, total: quiz.length,
    missed, attestation: ATTESTATION(m.title)
  };
}

export async function signAttempt(env, user, attemptId, body, request) {
  requireUser(user);
  const a = await env.DB.prepare("SELECT * FROM safety_attempts WHERE id = ?").bind(+attemptId).first();
  if (!a || a.user_id !== user.id) throw new HttpError(404, "That attempt isn't here.");
  if (a.finished_at == null) throw new HttpError(409, "Finish the quiz first.");
  if (a.signed_at) throw new HttpError(409, "You already signed this attempt.");
  const typed = String(body.typed_name || "").replace(/\s+/g, " ").trim();
  if (typed.length < 2 || typed.length > 80) throw new HttpError(400, "Type your full name.");
  if (body.esign !== true) throw new HttpError(400, "Agree to sign electronically.");
  const ip = (request && (request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for"))) || null;
  const ua = (request && (request.headers.get("user-agent") || "")).slice(0, 300) || null;
  await env.DB.prepare(
    "UPDATE safety_attempts SET signature_name = ?, signed_at = datetime('now'), esign = 1, ip = COALESCE(?, ip), user_agent = COALESCE(?, user_agent) WHERE id = ?"
  ).bind(typed, ip, ua, a.id).run();
  if (a.passed) {
    await env.DB.prepare(
      `UPDATE safety_assignments SET status = 'passed', passed_at = datetime('now'), passed_score = ?, passed_attempt_id = ?, content_version = ?
        WHERE user_id = ? AND module_id = ?`
    ).bind(a.score, a.id, a.content_version, user.id, a.module_id).run();
  }
  const m = await env.DB.prepare("SELECT title FROM safety_modules WHERE id = ?").bind(a.module_id).first();
  await writeAudit(env.DB, { actor: user, action: "safety_signed", target: user, detail: `${m ? m.title : "Safety module"} ${a.passed ? "passed" : "failed"} with ${a.score}% and signed` });
  return { ok: true, passed: !!a.passed, score: a.score, signature_name: typed, signed_at: new Date().toISOString(), missed: a.missed_json ? parseQuiz(a.missed_json) : [] };
}

async function streamModuleVideo(env, user, id, request) {
  if (!user) throw new HttpError(401, "Please sign in.");
  const m = await requireModule(env.DB, id);
  if (user.role !== "admin") {
    const asg = await assignmentOf(env.DB, user.id, m.id);
    if (!asg) throw new HttpError(403, "This module hasn't been assigned to you.");
  }
  const url = new URL(request.url);
  const slot = Math.max(0, parseInt(url.searchParams.get("slot") || "0", 10) || 0);
  const v = videosFromRow(m)[slot];
  if (v && v.kind === "upload" && v.video_id) return streamVideo(env, v.video_id, request);
  if (v && v.kind === "asset" && v.asset_key && env.ASSETS) {
    return streamAssetFile(env, request, `/videos/${v.asset_key}.mp4`);
  }
  if (!v && m.video_kind === "upload" && m.video_id) return streamVideo(env, m.video_id, request);
  if (!v && m.video_kind === "asset" && m.asset_key && env.ASSETS) {
    return streamAssetFile(env, request, `/videos/${m.asset_key}.mp4`);
  }
  return new Response("Not found", { status: 404 });
}

// ---------- admin ----------
function normalizeQuiz(input) {
  if (!Array.isArray(input)) throw new HttpError(400, "Send the quiz as a list of questions.");
  if (input.length < 1 || input.length > 20) throw new HttpError(400, "Use between 1 and 20 questions.");
  return input.map((q, i) => {
    const prompt = cleanStr(q.prompt, 400);
    if (!prompt) throw new HttpError(400, `Question ${i + 1} needs a prompt.`);
    const choices = Array.isArray(q.choices) ? q.choices.map((c) => cleanStr(c, 240)).filter(Boolean) : [];
    if (choices.length < 2 || choices.length > 6) throw new HttpError(400, `Question ${i + 1} needs 2 to 6 choices.`);
    const answer = Number(q.answer);
    if (!Number.isInteger(answer) || answer < 0 || answer >= choices.length) throw new HttpError(400, `Question ${i + 1} needs a marked correct answer.`);
    return { id: cleanStr(q.id, 20) || `q${i + 1}`, prompt, choices, answer };
  });
}

function quizEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function videoFromBody(env, body, fetcher) {
  if (!body || !body.video) return null;
  const v = body.video;
  if (v.kind === "asset") {
    const key = cleanStr(v.asset_key, 80);
    if (!key) throw new HttpError(400, "That default video is missing.");
    return { video_kind: "asset", asset_key: key, youtube_id: null, youtube_title: null, youtube_channel: null, start_s: null, end_s: null, video_id: null, video_title: cleanStr(v.title, 160) || "Safety training" };
  }
  if (v.kind === "youtube" || v.url) {
    const yt = v.youtube_id && v.title ? v : await youtubeVideo(v.url || v.youtube_id, { start: v.start, end: v.end }, fetcher);
    return { video_kind: "youtube", asset_key: null, youtube_id: yt.youtube_id, youtube_title: yt.title, youtube_channel: yt.channel, start_s: yt.start, end_s: yt.end, video_id: null, video_title: yt.title };
  }
  if (v.kind === "upload") {
    const norm = await normalizeStepVideo(env.DB, v, new Set(), fetcher);
    if (!norm) throw new HttpError(400, "That upload didn't finish.");
    return { video_kind: "upload", asset_key: null, youtube_id: null, youtube_title: null, youtube_channel: null, start_s: null, end_s: null, video_id: norm.video_id, video_title: norm.title };
  }
  return null;
}

export async function listModulesAdmin(env) {
  await ensureSafetySeeded(env.DB);
  const mods = (await env.DB.prepare("SELECT * FROM safety_modules ORDER BY sort_order, title").all()).results;
  const targets = (await env.DB.prepare("SELECT * FROM safety_module_targets").all()).results;
  const by = {};
  for (const t of targets) (by[t.module_id] ||= []).push({ type: t.target_type, value: t.target_value });
  return {
    modules: mods.map((m) => withVideos({
      id: m.id, slug: m.slug, title: m.title, description: m.description, sort_order: m.sort_order,
      active: !!m.active, builtin: !!m.builtin, pass_threshold: m.pass_threshold,
      quiz: parseQuiz(m.quiz_json), content_version: m.content_version, updated_at: m.updated_at,
      updated_by_name: m.updated_by_name, targets: by[m.id] || [],
      default_video: m.builtin ? defaultSafetyVideo(m.slug) : null,
      default_videos: m.builtin ? defaultSafetyVideos(m.slug) : []
    }, m)),
    groups: GROUPS.map((g) => ({ key: g, label: GROUP_LABELS[g] })),
    roles: [{ key: "employee", label: "All employees" }, { key: "admin", label: "Owners & managers" }],
    default_pass_threshold: DEFAULT_PASS_THRESHOLD
  };
}

export async function saveModule(env, user, id, body, fetcher = fetch) {
  requireAdmin(user);
  await ensureSafetySeeded(env.DB);
  const creating = !id;
  const current = creating ? null : await requireModule(env.DB, id);
  const title = cleanStr(body.title, 120) || (current && current.title);
  if (!title) throw new HttpError(400, "Give the module a title.");
  const description = body.description !== undefined ? cleanStr(body.description, 400) : (current && current.description);
  const threshold = body.pass_threshold !== undefined ? Math.max(1, Math.min(100, Math.round(+body.pass_threshold || 0))) : (current ? current.pass_threshold : DEFAULT_PASS_THRESHOLD);
  if (body.pass_threshold !== undefined && !Number.isFinite(+body.pass_threshold)) throw new HttpError(400, "Pass threshold must be a number, like 80.");
  const quiz = body.quiz !== undefined ? normalizeQuiz(body.quiz) : (current ? parseQuiz(current.quiz_json) : []);
  if (creating && !quiz.length) throw new HttpError(400, "Add at least one quiz question.");
  const video = body.video !== undefined ? (body.video === null ? null : await videoFromBody(env, body, fetcher)) : null;
  let contentChanged = false;
  if (current) {
    if (body.quiz !== undefined && !quizEqual(quiz, parseQuiz(current.quiz_json))) contentChanged = true;
    if (video) {
      const sameAsset = video.video_kind === current.video_kind && video.asset_key === current.asset_key && video.youtube_id === current.youtube_id && video.video_id === current.video_id;
      if (!sameAsset) contentChanged = true;
    }
  }
  const slug = creating ? (cleanStr(body.slug, 40) || title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "module") : current.slug;
  if (creating) {
    const v = video || { video_kind: "asset", asset_key: null, youtube_id: null, youtube_title: null, youtube_channel: null, start_s: null, end_s: null, video_id: null, video_title: title };
    const sort = Number.isFinite(+body.sort_order) ? +body.sort_order : 100;
    let res;
    try {
      res = await env.DB.prepare(
        `INSERT INTO safety_modules (slug, title, description, sort_order, active, builtin, video_kind, asset_key, youtube_id, youtube_title, youtube_channel, start_s, end_s, video_id, video_title, pass_threshold, quiz_json, content_version, updated_by_name)
         VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      ).bind(slug, title, description, sort, v.video_kind, v.asset_key, v.youtube_id, v.youtube_title, v.youtube_channel, v.start_s, v.end_s, v.video_id, v.video_title, threshold, JSON.stringify(quiz), user.name).run();
    } catch {
      throw new HttpError(409, "A module with that name already exists.");
    }
    await writeAudit(env.DB, { actor: user, action: "safety_module_created", detail: title });
    return { ...(await adminModule(env, res.meta.last_row_id)), needs_reassign: false };
  }
  const sets = ["title = ?", "description = ?", "pass_threshold = ?", "quiz_json = ?", "updated_at = datetime('now')", "updated_by_name = ?"];
  const vals = [title, description, threshold, JSON.stringify(quiz), user.name];
  if (body.active !== undefined) { sets.push("active = ?"); vals.push(body.active ? 1 : 0); }
  if (body.sort_order !== undefined) { sets.push("sort_order = ?"); vals.push(+body.sort_order || 0); }
  if (video) {
    const keep = videosFromRow(current);
    const next = keep.length > 1 ? [storedToPublic(toStoredVideo(video), null), ...keep.slice(1)] : [storedToPublic(toStoredVideo(video), null)];
    applyVideoListSets(sets, vals, current, next.filter(Boolean));
  }
  if (contentChanged) { sets.push("content_version = content_version + 1"); }
  vals.push(current.id);
  await env.DB.prepare(`UPDATE safety_modules SET ${sets.join(", ")} WHERE id = ?`).bind(...vals).run();
  await writeAudit(env.DB, { actor: user, action: "safety_module_updated", detail: `${title}${contentChanged ? " (content changed)" : ""}` });
  return { ...(await adminModule(env, current.id)), needs_reassign: contentChanged };
}

async function adminModule(env, id) {
  const list = await listModulesAdmin(env);
  const m = list.modules.find((x) => x.id === id);
  if (!m) throw new HttpError(404, "That safety module isn't here.");
  return { module: m, groups: list.groups, roles: list.roles };
}


function applyVideoListSets(sets, vals, row, list) {
  const first = videoFieldsFromPublic(list[0] || null);
  sets.push("video_kind = ?", "asset_key = ?", "youtube_id = ?", "youtube_title = ?", "youtube_channel = ?", "start_s = ?", "end_s = ?", "video_id = ?", "video_title = ?", "videos_json = ?");
  const json = listMatchesDefaults(row.slug, list) || list.length === 0 ? null : JSON.stringify(list.map(toStoredVideo));
  vals.push(first.video_kind || "youtube", first.asset_key, first.youtube_id, first.youtube_title, first.youtube_channel, first.start_s, first.end_s, first.video_id, first.video_title, json);
}

export async function replaceModuleVideo(env, user, id, body, fetcher = fetch) {
  requireAdmin(user);
  await ensureSafetySeeded(env.DB);
  const m = await requireModule(env.DB, id);
  const slot = Math.max(0, Number.isInteger(+body.slot) ? +body.slot : 0);
  let list = videosFromRow(m).slice();
  if (body.restore_default) {
    const defs = defaultSafetyVideos(m.slug);
    if (!defs[slot] && !defs.length) throw new HttpError(400, "This module doesn't have a default video to restore.");
    if (!defs[slot]) throw new HttpError(400, "That video slot doesn't have a default.");
    if (slot >= list.length) list = defs.slice();
    else list[slot] = defs[slot];
    if (listMatchesDefaults(m.slug, list)) list = defs.slice();
  } else if (body.video === null) {
    if (slot >= list.length) throw new HttpError(400, "That video isn't on this module.");
    list.splice(slot, 1);
  } else {
    const video = await videoFromBody(env, { video: body.video }, fetcher);
    if (!video) throw new HttpError(400, "Send a YouTube link or an uploaded clip.");
    const pub = storedToPublic(toStoredVideo(video), defaultSafetyVideos(m.slug)[slot] || null);
    if (slot < list.length) list[slot] = pub;
    else if (slot === list.length || (slot === 0 && !list.length)) list.push(pub);
    else throw new HttpError(400, "That video slot isn't on this module.");
  }
  const sets = ["updated_at = datetime('now')", "updated_by_name = ?"];
  const vals = [user.name];
  applyVideoListSets(sets, vals, m, list);
  sets.push("content_version = content_version + 1");
  vals.push(m.id);
  await env.DB.prepare(`UPDATE safety_modules SET ${sets.join(", ")} WHERE id = ?`).bind(...vals).run();
  await writeAudit(env.DB, { actor: user, action: "safety_video_replaced", detail: `${m.title} (slot ${slot})` });
  return { ...(await adminModule(env, m.id)), needs_reassign: true };
}

export async function resetModuleVideo(env, user, id) {
  requireAdmin(user);
  const m = await requireModule(env.DB, id);
  const defs = defaultSafetyVideos(m.slug);
  if (!defs.length) throw new HttpError(400, "This module doesn't have a default video to restore.");
  const current = videosFromRow(m);
  const contentChanged = !listMatchesDefaults(m.slug, current);
  const first = defs[0];
  await env.DB.prepare(
    `UPDATE safety_modules SET video_kind = 'youtube', asset_key = NULL, youtube_id = ?, youtube_title = ?, youtube_channel = ?,
       start_s = NULL, end_s = NULL, video_id = NULL, video_title = ?, videos_json = NULL, updated_at = datetime('now'), updated_by_name = ?
       ${contentChanged ? ", content_version = content_version + 1" : ""} WHERE id = ?`
  ).bind(first.youtube_id, first.title, first.channel, first.title, user.name, m.id).run();
  return { ...(await adminModule(env, m.id)), needs_reassign: contentChanged };
}

export async function removeModule(env, user, id) {
  requireAdmin(user);
  const m = await requireModule(env.DB, id);
  if (m.builtin) {
    await env.DB.prepare("UPDATE safety_modules SET active = 0, updated_at = datetime('now'), updated_by_name = ? WHERE id = ?").bind(user.name, m.id).run();
    return { ok: true, archived: true };
  }
  await env.DB.prepare("DELETE FROM safety_modules WHERE id = ?").bind(m.id).run();
  return { ok: true, deleted: true };
}

export async function saveTargets(env, user, moduleId, body) {
  requireAdmin(user);
  const m = await requireModule(env.DB, moduleId);
  const list = Array.isArray(body.targets) ? body.targets : [];
  const clean = [];
  for (const t of list) {
    const type = t.type === "role" || t.type === "position" || t.type === "group" ? t.type : null;
    const value = cleanStr(t.value, 60);
    if (!type || !value) throw new HttpError(400, "Each rule needs a type (group, role, or position) and a value.");
    if (type === "group" && !GROUPS.includes(value)) throw new HttpError(400, "Choose bartender, cook, server, or brewer.");
    if (type === "role" && !["employee", "admin"].includes(value)) throw new HttpError(400, "Role must be employee or admin.");
    clean.push({ type, value });
  }
  await env.DB.prepare("DELETE FROM safety_module_targets WHERE module_id = ?").bind(m.id).run();
  if (clean.length) {
    await env.DB.batch(clean.map((t) => env.DB.prepare("INSERT OR IGNORE INTO safety_module_targets (module_id, target_type, target_value) VALUES (?, ?, ?)").bind(m.id, t.type, t.value)));
  }
  // Apply the new map to everyone (adds missing assignments only).
  const sync = await syncSafetyForAll(env, { reason: "mapping_change", actor: user, notify: true });
  return { ...(await adminModule(env, m.id)), sync };
}

async function usersMatchingScope(env, moduleId, body) {
  const scope = body.scope || "assigned";
  if (scope === "selected") {
    const ids = Array.isArray(body.user_ids) ? body.user_ids.map(Number).filter((n) => n > 0) : [];
    if (!ids.length) throw new HttpError(400, "Pick at least one person.");
    return ids;
  }
  if (scope === "position" || scope === "group" || scope === "role") {
    const type = scope === "position" ? "position" : scope;
    const value = cleanStr(body.target_value || body.value, 60);
    if (!value) throw new HttpError(400, "Choose who should be reassigned.");
    if (type === "group") {
      return (await env.DB.prepare("SELECT user_id AS id FROM user_groups WHERE group_name = ?").bind(value).all()).results.map((r) => r.id);
    }
    if (type === "role") {
      return (await env.DB.prepare("SELECT id FROM users WHERE role = ? AND disabled = 0").bind(value).all()).results.map((r) => r.id);
    }
    return (await env.DB.prepare("SELECT user_id AS id FROM employee_profiles WHERE lower(trim(position)) = lower(trim(?))").bind(value).all()).results.map((r) => r.id);
  }
  // "assigned" — everyone currently assigned to this module
  return (await env.DB.prepare("SELECT user_id AS id FROM safety_assignments WHERE module_id = ?").bind(moduleId).all()).results.map((r) => r.id);
}

export async function reassignModule(env, user, moduleId, body) {
  requireAdmin(user);
  const m = await requireModule(env.DB, moduleId);
  const ids = await usersMatchingScope(env, m.id, body);
  let n = 0;
  for (const uid of ids) {
    const existing = await assignmentOf(env.DB, uid, m.id);
    if (existing) {
      await env.DB.prepare(
        `UPDATE safety_assignments SET status = 'assigned', assigned_at = datetime('now'), assigned_reason = 'reassign',
           assigned_by_name = ?, content_version = ?, passed_at = NULL, passed_score = NULL, passed_attempt_id = ?
         WHERE user_id = ? AND module_id = ?`
      ).bind(user.name, m.content_version, null, uid, m.id).run();
    } else {
      await env.DB.prepare(
        `INSERT INTO safety_assignments (user_id, module_id, assigned_reason, assigned_by_name, content_version, status)
         VALUES (?, ?, 'reassign', ?, ?, 'assigned')`
      ).bind(uid, m.id, user.name, m.content_version).run();
    }
    n += 1;
  }
  if (n && pushConfig(env).enabled) {
    try {
      await pushToUsers(env, ids, { title: "Safety training updated", body: `Please retake ${m.title}.`, url: "/safety-training.html" }, { kind: "safety" });
    } catch (e) { console.error("safety reassign push failed", e && e.message); }
  }
  await writeAudit(env.DB, { actor: user, action: "safety_reassigned", detail: `${m.title} reassigned to ${n} ${n === 1 ? "person" : "people"}` });
  return { ok: true, count: n };
}

export async function dashboard(env, user) {
  requireAdmin(user);
  await ensureSafetySeeded(env.DB);
  await syncSafetyForAll(env, { reason: "sync", notify: false });
  const people = (await env.DB.prepare(
    `SELECT u.id, u.name, u.email, u.role, p.position,
            (SELECT group_concat(g.group_name) FROM user_groups g WHERE g.user_id = u.id) AS groups
       FROM users u LEFT JOIN employee_profiles p ON p.user_id = u.id
      WHERE u.disabled = 0 ORDER BY u.name COLLATE NOCASE`
  ).all()).results;
  const modules = (await env.DB.prepare("SELECT id, slug, title, content_version, active FROM safety_modules ORDER BY sort_order, title").all()).results;
  const asg = (await env.DB.prepare("SELECT * FROM safety_assignments").all()).results;
  const attempts = (await env.DB.prepare(
    `SELECT user_id, module_id, content_version, score, passed, watched_at, finished_at, signed_at, signature_name, id
       FROM safety_attempts ORDER BY id DESC`
  ).all()).results;
  const lastBy = new Map();
  for (const a of attempts) {
    const k = `${a.user_id}:${a.module_id}`;
    if (!lastBy.has(k)) lastBy.set(k, a);
  }
  const asgBy = new Map(asg.map((r) => [`${r.user_id}:${r.module_id}`, r]));
  const rows = [];
  for (const p of people) {
    for (const m of modules.filter((x) => x.active || asgBy.has(`${p.id}:${x.id}`))) {
      const a = asgBy.get(`${p.id}:${m.id}`);
      if (!a) continue;
      const last = lastBy.get(`${p.id}:${m.id}`);
      const current = a.status === "passed"; // still counts until the owner reassigns the new version
      rows.push({
        user_id: p.id, name: p.name, email: p.email, role: p.role, position: p.position || "",
        groups: p.groups ? p.groups.split(",") : [],
        module_id: m.id, module: m.title, slug: m.slug,
        assigned: true, assigned_at: a.assigned_at, assigned_reason: a.assigned_reason,
        watched: !!(last && last.watched_at),
        score: current ? a.passed_score : (last && last.finished_at ? last.score : null),
        passed: current,
        signed: !!(last && last.signed_at),
        signed_at: last && last.signed_at ? last.signed_at : null,
        signature_name: last && last.signature_name,
        date: current ? a.passed_at : (last && last.signed_at) || (last && last.finished_at) || a.assigned_at,
        needs_retake: a.status !== "passed" && !!(last && last.passed),
        last_attempt_at: last && (last.signed_at || last.finished_at)
      });
    }
  }
  const pending = rows.filter((r) => !r.passed).length;
  const passed = rows.filter((r) => r.passed).length;
  return { people: people.map((p) => ({ id: p.id, name: p.name, role: p.role, position: p.position || "", groups: p.groups ? p.groups.split(",") : [] })), modules, rows, totals: { assigned: rows.length, passed, pending } };
}

export function dashboardCsv(data) {
  const esc = (v) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ["Name", "Email", "Role", "Position", "Groups", "Module", "Assigned", "Assigned at", "Watched", "Score", "Passed", "Signed", "Signed at", "Signature", "Needs retake"];
  const lines = [header.join(",")];
  for (const r of data.rows) {
    lines.push([
      r.name, r.email, r.role, r.position, (r.groups || []).join(" "), r.module,
      "yes", r.assigned_at, r.watched ? "yes" : "no",
      r.score == null ? "" : r.score, r.passed ? "yes" : "no",
      r.signed ? "yes" : "no", r.signed_at || "", r.signature_name || "",
      r.needs_retake ? "yes" : "no"
    ].map(esc).join(","));
  }
  return lines.join("\n") + "\n";
}

export function registerSafetyRoutes(route) {
  route("GET", "/api/safety/me", "any", async ({ env, user }) => json(await mySafety(env, user)));
  route("GET", "/api/safety/modules/:id", "any", async ({ env, user, params }) => json(await openModule(env, user, params.id)));
  route("POST", "/api/safety/modules/:id/watched", "any", async ({ env, user, params, request }) => json(await markWatched(env, user, params.id, request)));
  route("POST", "/api/safety/modules/:id/quiz", "any", async ({ env, user, params, request }) => json(await submitQuiz(env, user, params.id, await readJson(request))));
  route("POST", "/api/safety/attempts/:id/sign", "any", async ({ env, user, params, request }) => json(await signAttempt(env, user, +params.id, await readJson(request), request)));
  route("GET", "/api/safety/modules/:id/video", "any", async ({ env, user, params, request }) => streamModuleVideo(env, user, params.id, request));
  route("HEAD", "/api/safety/modules/:id/video", "any", async ({ env, user, params, request }) => streamModuleVideo(env, user, params.id, request));

  route("GET", "/api/safety/admin/modules", "admin", async ({ env }) => json(await listModulesAdmin(env)));
  route("POST", "/api/safety/admin/modules", "admin", async ({ env, user, request }) => json(await saveModule(env, user, null, await readJson(request)), 201));
  route("PUT", "/api/safety/admin/modules/:id", "admin", async ({ env, user, params, request }) => json(await saveModule(env, user, +params.id, await readJson(request))));
  route("POST", "/api/safety/admin/modules/:id/reset-video", "admin", async ({ env, user, params }) => json(await resetModuleVideo(env, user, +params.id)));
  route("POST", "/api/safety/admin/modules/:id/video", "admin", async ({ env, user, params, request }) => json(await replaceModuleVideo(env, user, +params.id, await readJson(request))));
  route("DELETE", "/api/safety/admin/modules/:id", "admin", async ({ env, user, params }) => json(await removeModule(env, user, +params.id)));
  route("PUT", "/api/safety/admin/modules/:id/targets", "admin", async ({ env, user, params, request }) => json(await saveTargets(env, user, +params.id, await readJson(request))));
  route("POST", "/api/safety/admin/modules/:id/reassign", "admin", async ({ env, user, params, request }) => json(await reassignModule(env, user, +params.id, await readJson(request))));
  route("GET", "/api/safety/admin/dashboard", "admin", async ({ env, user }) => json(await dashboard(env, user)));
  route("GET", "/api/safety/admin/export.csv", "admin", async ({ env, user }) => {
    const data = await dashboard(env, user);
    return new Response(dashboardCsv(data), {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": "attachment; filename=\"gravcap-safety-training.csv\"" }
    });
  });
  route("POST", "/api/safety/admin/sync", "admin", async ({ env, user }) => json(await syncSafetyForAll(env, { reason: "manual_sync", actor: user, notify: false })));
}
