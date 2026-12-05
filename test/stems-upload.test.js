// Stems zip upload: title pairing, picking the backing track out of a real Suno zip, and the zip reader itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { normTitle, pairStems, parseZip, extractEntry, pickBacking, analyzeStemsZip } from "../public/js/stems.js";
import { mp3FrameStats } from "../public/js/mp3-frames.js";

const DIR = "/workspace/gravcap-music-uploads/stems-dec2";
const haveZips = fs.existsSync(DIR) && fs.readdirSync(DIR).some((f) => / Stems\.zip$/.test(f));

test("normTitle ignores 'Stems', repeat-download numbers, case and punctuation", () => {
  assert.equal(normTitle("Roll On, Michigan Stems.zip"), "roll on michigan");
  assert.equal(normTitle("Roll On, Michigan.mp3"), "roll on michigan");
  assert.equal(normTitle("Neon in the Window Stems (1).zip"), "neon in the window");
  assert.equal(normTitle("Set Another Chair (Gravel Capital) Stems.zip"), "set another chair gravel capital");
  assert.equal(normTitle("Wind Off the Water (Instrumental).mp3"), "wind off the water");
});

test("pairStems: exact, ignoring the (Gravel Capital) tag, similar spelling, then length; one zip per song", () => {
  const songs = [
    { key: "new:0", name: "Until the Ice Lets Go.mp3", duration_ms: 431592, source: "new" },
    { key: "new:1", name: "Set Another Chair.mp3", duration_ms: 302400, source: "new" },
    { key: "cat:a", name: "Until the Ice Lets Go", duration_ms: 431592, source: "catalog" },
    { key: "cat:b", name: "Washington Street Riddim", duration_ms: 393120, source: "catalog" },
    { key: "cat:c", name: "Neon in the Window", duration_ms: 433584, source: "catalog" },
    { key: "cat:d", name: "Mystery Song", duration_ms: 250000, source: "catalog" }
  ];
  const zips = [
    { name: "Until the Ice Lets Go Stems.zip", duration_ms: 431592 },
    { name: "Set Another Chair (Gravel Capital) Stems.zip", duration_ms: 302400 },
    { name: "Washington St Riddim Stems.zip", duration_ms: 393120 },
    { name: "zzz Stems.zip", duration_ms: 250100 },
    { name: "Totally Unknown Stems.zip", duration_ms: 100000 }
  ];
  const r = pairStems(zips, songs);
  assert.deepEqual([r[0].key, r[0].how, r[0].sure], ["new:0", "name", true]);   // the song in this upload wins over the catalog copy
  assert.deepEqual([r[1].key, r[1].how, r[1].sure], ["new:1", "name", true]);
  assert.deepEqual([r[2].key, r[2].how, r[2].sure], ["cat:b", "similar", false]);
  assert.deepEqual([r[3].key, r[3].how, r[3].sure], ["cat:d", "length", false]);
  assert.deepEqual([r[4].key, r[4].how], ["", "none"]);
  assert.equal(r[4].candidates.length, songs.length);
});

test("pairStems never gives one song to two zips", () => {
  const songs = [{ key: "cat:a", name: "Neon in the Window", duration_ms: 1, source: "catalog" }];
  const r = pairStems([{ name: "Neon in the Window Stems.zip" }, { name: "Neon in the Window Stems (1).zip" }], songs);
  assert.equal(r.filter((x) => x.key).length, 1);
});

test("pickBacking: the file without silence runs wins; two near-continuous files need a human check", () => {
  const f = (low, run, kbps) => ({ stats: { low_frac: low, max_low_run_s: run, avg_kbps: kbps } });
  assert.deepEqual(pickBacking([f(0.09, 20, 166), f(0, 0, 193)]), { index: 1, sure: true });
  assert.deepEqual(pickBacking([f(0, 0, 193), f(0.09, 20, 166)]), { index: 0, sure: true });
  assert.deepEqual(pickBacking([f(0, 0, 176), f(0.001, 0.2, 188)]), { index: 1, sure: false });
  assert.equal(pickBacking([f(0, 0, 190)]).sure, false);
  assert.equal(pickBacking([]).index, -1);
});

test("zip reader rejects things that aren't zips", () => {
  assert.throws(() => parseZip(new Uint8Array(100)), /zip/i);
});

test("real Suno stems zips: the backing track is file 1, matched to the song length", { skip: !haveZips && "stems zips not on this box" }, async () => {
  // File 1 is the backing track in every Suno zip checked by ear-proxy (bass energy under 120 Hz is 14-17 dB higher
  // in file 1 for The Lights Are Up in Town, When the Taproom Fills, Lake Keeps Time, Carolers, Barn, Wind Off the Water,
  // A Little Louder Tonight, Set Another Chair and This December Night).
  const zips = fs.readdirSync(DIR).filter((n) => / Stems\.zip$/.test(n)).sort();
  assert.ok(zips.length >= 10);
  let unsure = 0;
  for (const name of zips) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(DIR, name)));
    const r = await analyzeStemsZip(bytes, name);
    assert.equal(r.files.length, 2, name);
    assert.match(r.files[r.backing].name, /^1 /, `${name}: picked ${r.files[r.backing].name}`);
    assert.equal(r.files[0].duration_ms, r.files[1].duration_ms, `${name}: both stems are the song's length`);
    assert.equal(r.duration_ms, r.files[r.backing].duration_ms);
    assert.ok(r.data[r.backing].length === r.files[r.backing].bytes);
    if (!r.sure) unsure++;
  }
  assert.ok(unsure <= 2, `only a couple of zips should need a human check, got ${unsure}`);
});

test("real zip: Saturday Night in Oxford's odd 1949 s header doesn't fool the length", { skip: !haveZips && "stems zips not on this box" }, async () => {
  const dl = "/home/box/Downloads/Saturday Night in Oxford Stems.zip";
  if (!fs.existsSync(dl)) return;
  const bytes = new Uint8Array(fs.readFileSync(dl));
  const entries = parseZip(bytes);
  const odd = entries.find((e) => e.name.startsWith("0 "));
  const stats = mp3FrameStats(await extractEntry(bytes, odd));
  assert.ok(Math.abs(stats.duration_ms - 435072) < 100, `frame length ${stats.duration_ms}`);
});
