import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { projectDate, ruleWords, weekdaysOf, windowLabel } from "../public/js/community-events-rules.js";

test("date rules project the right 2027 dates", () => {
  assert.equal(projectDate({ type: "thanksgiving", offset: 2 }, 2027), "2027-11-27"); // Saturday after Thanksgiving (Nov 25)
  assert.equal(projectDate({ type: "thanksgiving", offset: 8 }, 2027), "2027-12-03");
  assert.equal(projectDate({ type: "nth", month: 11, weekday: 5, nth: 3 }, 2027), "2027-11-20"); // 3rd Saturday of Nov
  assert.equal(projectDate({ type: "nth", month: 6, weekday: 4, nth: 4 }, 2027), "2027-06-25"); // 4th Friday of June
  assert.equal(projectDate({ type: "nth", month: 5, weekday: 0, nth: -1 }, 2027), "2027-05-31"); // last Monday of May
  assert.equal(projectDate({ type: "nth", month: 2, weekday: 0, nth: 5 }, 2027), null); // no 5th Monday in Feb 2027
  assert.equal(projectDate(null, 2027), null);
  assert.equal(ruleWords({ type: "nth", month: 3, weekday: 5, nth: 3 }), "the 3rd Saturday of March");
});

test("window labels and weekdays", () => {
  assert.equal(windowLabel({ s: "10-24", e: "10-24" }), "~Oct 24");
  assert.equal(windowLabel({ s: "10-03", e: "10-05" }), "Oct 3–5");
  assert.equal(windowLabel({ s: "06-16", e: "08-18" }), "Jun 16 – Aug 18");
  assert.deepEqual(weekdaysOf({ 2024: ["2024-06-13", "2024-06-20"] }), [3]); // Thursdays
});

test("migration seeds recurring events only, each with 2+ years and a Facebook link", () => {
  const sql = readFileSync(new URL("../migrations/0046_community_events.sql", import.meta.url), "utf8");
  const inserts = sql.split("\n").filter((l) => l.startsWith("INSERT OR IGNORE INTO community_events"));
  assert.ok(inserts.length >= 15);
  for (const l of inserts) {
    const years = JSON.parse(l.match(/'(\[\d{4}(?:, \d{4})+\])'/)[1]);
    assert.ok(years.length >= 2, l.slice(0, 120));
    assert.match(l, /https:\/\/www\.facebook\.com\/events\/\d+\//);
  }
});

test("nav links to the Recurring Events calendar at the original URL", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.equal([...html.matchAll(/href="\/community-events\.html"/g)].length, 2);
  assert.equal([...html.matchAll(/>Recurring Events</g)].length, 2);
  const page = readFileSync(new URL("../public/community-events.html", import.meta.url), "utf8");
  assert.match(page, /Recurring Events · Gravcap Brewing/);
});

test("Easter and Thanksgiving-eve rules", () => {
  assert.equal(projectDate({ type: "easter", offset: 0 }, 2027), "2027-03-28");
  assert.equal(projectDate({ type: "easter", offset: 0 }, 2026), "2026-04-05");
  assert.equal(projectDate({ type: "thanksgiving", offset: -1 }, 2027), "2027-11-24");
  assert.equal(ruleWords({ type: "easter", offset: 0 }), "Easter Sunday");
});

test("competition migration: 2+ years each, unique ids, a venue and a Facebook link, no Ox Bar (Iowa)", () => {
  const sql = readFileSync(new URL("../migrations/0048_competition_events.sql", import.meta.url), "utf8");
  assert.match(sql, /VALUES \('competition', 'Competition'/);
  const inserts = sql.split("\n").filter((l) => l.startsWith("INSERT OR IGNORE INTO community_events "));
  assert.ok(inserts.length > 50);
  const ids = new Set();
  for (const l of inserts) {
    const id = l.match(/VALUES \('([^']+)'/)[1];
    assert.ok(!ids.has(id), `duplicate ${id}`); ids.add(id);
    assert.ok(JSON.parse(l.match(/'(\[\d{4}(?:, \d{4})+\])'/)[1]).length >= 2, id);
    assert.match(l, /https:\/\/www\.facebook\.com\/events\/\d+\//);
    assert.match(l, /'competition',/);
  }
  assert.doesNotMatch(inserts.join("\n"), /Ox Bar/i);
});

test("GravCap migration: category, 2+ years, added_at, upcoming keyed on URL, competitor bands", () => {
  const sql = readFileSync(new URL("../migrations/0050_recurring_events_gravcap.sql", import.meta.url), "utf8");
  assert.match(sql, /VALUES \('gravcap', 'GravCap'/);
  assert.match(sql, /ALTER TABLE community_events ADD COLUMN added_at/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS community_upcoming_events/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS community_competitor_bands/);
  const inserts = sql.split("\n").filter((l) => l.startsWith("INSERT OR IGNORE INTO community_events "));
  assert.ok(inserts.length >= 20);
  const ids = new Set();
  for (const l of inserts) {
    const id = l.match(/VALUES \('([^']+)'/)[1];
    assert.ok(!ids.has(id), `duplicate ${id}`); ids.add(id);
    assert.ok(JSON.parse(l.match(/'(\[\d{4}(?:, \d{4})+\])'/)[1]).length >= 2, id);
    assert.match(l, /https:\/\/www\.facebook\.com\/events\/\d+\//);
    assert.match(l, /'gravcap',/);
    assert.match(l, /'2026-12-02T19:00:00-05:00'/);
  }
  const ups = sql.split("\n").filter((l) => l.startsWith("INSERT INTO community_upcoming_events "));
  assert.ok(ups.length >= 20);
  const urls = new Set();
  for (const l of ups) {
    const url = l.match(/VALUES \('(https:\/\/www\.facebook\.com\/events\/[^']+)'/)[1];
    assert.ok(!urls.has(url), `duplicate upcoming ${url}`); urls.add(url);
    assert.match(l, /ON CONFLICT\(url\) DO UPDATE/);
  }
  assert.match(sql, /INSERT OR REPLACE INTO community_competitor_bands/);
});

test("performer migration: type column, named shows, no generic titles", () => {
  const sql = readFileSync(new URL("../migrations/0051_competitor_performers.sql", import.meta.url), "utf8");
  assert.match(sql, /ALTER TABLE community_competitor_bands ADD COLUMN performer_type/);
  assert.match(sql, /performer_type = 'Band'/);
  assert.match(sql, /performer_type = 'Solo\/Duo'/);
  assert.match(sql, /performer_type = 'DJ'/);
  assert.match(sql, /performer_type = 'Comedy'/);
  assert.match(sql, /performer_type = 'Trivia'/);
  assert.match(sql, /performer_type = 'Karaoke'/);
  assert.match(sql, /VALUES \('sporcle','Sporcle'/);
  assert.match(sql, /VALUES \('terri','Terri'/);
  assert.match(sql, /The Funny Spot/);
  assert.match(sql, /Sullivan''s Night of Comedy/);
  assert.match(sql, /Brewery Comedy Tour/);
  assert.doesNotMatch(sql, /Live Music Saturdays/);
});

test("band page migration: page_url column, confirmed Band links only", () => {
  const sql = readFileSync(new URL("../migrations/0052_band_page_urls.sql", import.meta.url), "utf8");
  assert.match(sql, /ALTER TABLE community_competitor_bands ADD COLUMN page_url/);
  const updates = sql.split("\n").filter((l) => l.startsWith("UPDATE community_competitor_bands SET page_url"));
  assert.equal(updates.length, 6);
  const ids = new Set();
  for (const l of updates) {
    const id = l.match(/WHERE id = '([^']+)'/)[1];
    assert.ok(!ids.has(id), `duplicate ${id}`); ids.add(id);
    assert.match(l, /https:\/\//);
  }
  assert.match(sql, /WHERE id = 'keynote-sisters'/);
  assert.match(sql, /facebook\.com\/keynotesisters/);
  assert.match(sql, /WHERE id = 'leaving-lifted'/);
  assert.match(sql, /leavinglifted\.com/);
  assert.match(sql, /WHERE id = 'one-ton-trolley'/);
  assert.match(sql, /onetontrolley\.com/);
  assert.match(sql, /WHERE id = 'good-morning-bedlam'/);
  assert.match(sql, /facebook\.com\/goodmorningbedlam/);
  assert.match(sql, /WHERE id = 'frenchtown-playboys'/);
  assert.match(sql, /thefrenchtownplayboys\.bandcamp\.com/);
  assert.match(sql, /WHERE id = 'weekend-comeback-unplugged'/);
  assert.match(sql, /facebook\.com\/WeekendComeback/);
  assert.doesNotMatch(sql, /celticcrossband\.com/);
  assert.doesNotMatch(sql, /escapingpavement\.com/);
  const js = readFileSync(new URL("../public/js/community-events.js", import.meta.url), "utf8");
  assert.match(js, /<th>Page<\/th>/);
  assert.match(js, /function pageCell/);
  assert.match(js, /target="_blank" rel="noopener noreferrer"/);
  const api = readFileSync(new URL("../src/community-events.js", import.meta.url), "utf8");
  assert.match(api, /page_url: r\.page_url/);
});

