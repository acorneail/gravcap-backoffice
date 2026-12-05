import { test } from "node:test";
import assert from "node:assert/strict";
import { isMp3, readMp3Tags, normalizeGenre, estimateDurationMs } from "../src/id3.js";
import { audioChoiceEqual, streamUrlsMatch, setSelectValue, vocalsSwapAction } from "../public/js/tv-music-util.js";
import { canonMusic, canonSpeed, canonVocals, parseMusicSetting, storeMusicSetting, trackSpeed, trackMatches, musicFilterLabel, includeTrack, trackStreamPath, stemChunkId, hasInstrumental, stemMatchTitle, pickStemZipInstrumental, canonCrossfadeEnabled, canonCrossfadeSeconds, parseCrossfadeSetting, storeCrossfadeSetting, effectiveCrossfadeSeconds, shouldStartCrossfade, skipCrossfadeSeconds } from "../src/tv-music.js";
import { normalizePayload, normalizeSceneName } from "../src/tv-scenes.js";

function id3v2({ title, artist, genre, len }) {
  function frame(id, text) {
    const body = Buffer.concat([Buffer.from([3]), Buffer.from(text, "utf8"), Buffer.from([0])]);
    const h = Buffer.alloc(10);
    h.write(id, 0);
    h.writeUInt32BE(body.length, 4);
    return Buffer.concat([h, body]);
  }
  const frames = [];
  if (title) frames.push(frame("TIT2", title));
  if (artist) frames.push(frame("TPE1", artist));
  if (genre) frames.push(frame("TCON", genre));
  if (len) frames.push(frame("TLEN", String(len)));
  const body = Buffer.concat(frames);
  const head = Buffer.alloc(10);
  head.write("ID3");
  head[3] = 3; // v2.3
  const size = body.length;
  head[6] = (size >> 21) & 0x7f;
  head[7] = (size >> 14) & 0x7f;
  head[8] = (size >> 7) & 0x7f;
  head[9] = size & 0x7f;
  return Buffer.concat([head, body]);
}

// One silent MPEG-1 Layer III frame at 44100 Hz, 32 kbps, padded enough to look like an MP3.
function silentFrame() {
  // header: 11 bits sync, MPEG1, layer3, no crc, 32kbps, 44100, no pad, stereo
  const hdr = [0xff, 0xfb, 0x10, 0xc4];
  const size = 144; // 32k * 1152 / 8 / 44100 ≈ 104, use 144 with padding zeros
  const buf = Buffer.alloc(size);
  Buffer.from(hdr).copy(buf);
  return buf;
}

test("isMp3 recognizes ID3 and frame sync", () => {
  const tagged = Buffer.concat([id3v2({ title: "Tap Room Nights" }), silentFrame()]);
  assert.equal(isMp3(tagged), true);
  assert.equal(isMp3(silentFrame()), true);
  assert.equal(isMp3(Buffer.from("hello")), false);
});

test("readMp3Tags uses ID3 title, artist, genre and TLEN", () => {
  const buf = Buffer.concat([id3v2({ title: "Hop Yard", artist: "Suno", genre: "Rock", len: 123000 }), silentFrame()]);
  const t = readMp3Tags(buf, "ignored.mp3");
  assert.equal(t.title, "Hop Yard");
  assert.equal(t.artist, "Suno");
  assert.equal(t.genre, "Rock");
  assert.equal(t.duration_ms, 123000);
});

test("readMp3Tags falls back to the file name and strips numeric genre", () => {
  const buf = Buffer.concat([id3v2({ genre: "(17)Rock" }), silentFrame()]);
  const t = readMp3Tags(buf, "bar-anthem.mp3");
  assert.equal(t.title, "bar anthem");
  assert.equal(t.genre, "Rock");
});

test("normalizeGenre and canonMusic", () => {
  assert.equal(normalizeGenre("  Indie  Rock  "), "Indie Rock");
  assert.equal(normalizeGenre("(13)"), "Pop");
  assert.equal(canonMusic(""), "off");
  assert.equal(canonMusic("OFF"), "off");
  assert.equal(canonMusic("All"), "all");
  assert.equal(canonMusic("  jazz  "), "jazz");
});

test("scene payload always has TVs 1-6 with Main Bar screens", () => {
  assert.equal(normalizeSceneName("  Climb Ladder  "), "Climb Ladder");
  const p = normalizePayload({ 1: { screen: "shoot-karaoke-20", music: "Rock" }, 3: { screen: "nope" } });
  assert.equal(p[1].screen, "shoot-bar");
  assert.equal(p[1].music, "Rock");
  assert.equal(p[1].speed, "any");
  assert.equal(p[1].vocals, "on");
  assert.equal(p[2].screen, "trivia:bar:bar");
  assert.equal(p[2].music, "off");
  assert.equal(p[2].speed, "any");
  assert.equal(p[2].vocals, "on");
  assert.equal(p[3].screen, "trivia:bar:bar");
  assert.equal(p[4].music, "off");
  assert.ok(p[6]);
});

test("existing string music settings mean any speed", () => {
  assert.deepEqual(parseMusicSetting("Celtic"), { music: "Celtic", speed: "any", vocals: "on" });
  assert.deepEqual(parseMusicSetting("all"), { music: "all", speed: "any", vocals: "on" });
  assert.deepEqual(parseMusicSetting("off"), { music: "off", speed: "any", vocals: "on" });
  assert.equal(storeMusicSetting({ music: "Celtic", speed: "any" }), "Celtic");
  assert.deepEqual(storeMusicSetting({ music: "Celtic", speed: "Upbeat" }), { music: "Celtic", speed: "upbeat" });
  assert.equal(storeMusicSetting({ music: "all", speed: "slow" }).speed, "slow");
  assert.equal(storeMusicSetting({ music: "off", speed: "upbeat" }), "off");
});

test("canonSpeed, trackSpeed, and filter labels", () => {
  assert.equal(canonSpeed("Upbeat"), "upbeat");
  assert.equal(canonSpeed(""), "any");
  assert.equal(canonSpeed("fast"), "any");
  assert.equal(trackSpeed(""), "moderate");
  assert.equal(trackSpeed("slow"), "slow");
  assert.equal(musicFilterLabel({ music: "Celtic" }), "Celtic");
  assert.equal(musicFilterLabel({ music: "all", speed: "upbeat" }), "All songs · Upbeat");
  assert.equal(musicFilterLabel({ music: "off", speed: "slow" }), "Off");
});

test("trackMatches filters by genre and speed", () => {
  const celticUp = { genre: "Celtic", speed: "upbeat" };
  const celticMod = { genre: "Celtic", speed: "moderate" };
  const rockUp = { genre: "Rock", speed: "upbeat" };
  assert.equal(trackMatches(celticUp, "Celtic"), true);
  assert.equal(trackMatches(celticMod, "Celtic"), true);
  assert.equal(trackMatches(rockUp, "Celtic"), false);
  assert.equal(trackMatches(celticUp, { music: "Celtic", speed: "upbeat" }), true);
  assert.equal(trackMatches(celticMod, { music: "Celtic", speed: "upbeat" }), false);
  assert.equal(trackMatches(rockUp, { music: "all", speed: "upbeat" }), true);
  assert.equal(trackMatches(celticMod, { music: "all", speed: "upbeat" }), false);
  assert.equal(trackMatches(celticUp, "off"), false);
  const p = normalizePayload({ 4: { screen: "trivia:bar:bar", music: "Celtic", speed: "upbeat" } });
  assert.equal(p[4].music, "Celtic");
  assert.equal(p[4].speed, "upbeat");
  assert.equal(p[4].vocals, "on");
});

test("canonVocals and stored settings stay backward compatible", () => {
  assert.equal(canonVocals(""), "on");
  assert.equal(canonVocals("ON"), "on");
  assert.equal(canonVocals("off"), "off");
  assert.deepEqual(parseMusicSetting({ music: "Rock", speed: "slow", vocals: "Off" }), { music: "Rock", speed: "slow", vocals: "off" });
  assert.equal(storeMusicSetting({ music: "Celtic", speed: "any", vocals: "on" }), "Celtic");
  assert.deepEqual(storeMusicSetting({ music: "Celtic", speed: "upbeat", vocals: "on" }), { music: "Celtic", speed: "upbeat" });
  assert.deepEqual(storeMusicSetting({ music: "Celtic", speed: "upbeat", vocals: "off" }), { music: "Celtic", speed: "upbeat", vocals: "off" });
  assert.deepEqual(storeMusicSetting({ music: "all", speed: "any", vocals: "off" }), { music: "all", vocals: "off" });
  assert.equal(storeMusicSetting({ music: "off", vocals: "off" }), "off");
  assert.equal(musicFilterLabel({ music: "Celtic", speed: "upbeat" }), "Celtic · Upbeat");
  assert.equal(musicFilterLabel({ music: "Celtic", speed: "upbeat", vocals: "off" }), "Celtic · Upbeat · Vocals off");
  const p = normalizePayload({ 1: { screen: "shoot-bar", music: "Rock", speed: "slow", vocals: "off" } });
  assert.equal(p[1].vocals, "off");
  assert.equal(p[1].speed, "slow");
});

test("Vocals off skips songs without a backing track and points at the instrumental URL", () => {
  const sung = { id: "aaaaaaaaaaaa", genre: "Rock", speed: "upbeat", has_instrumental: 0 };
  const both = { id: "bbbbbbbbbbbb", genre: "Rock", speed: "upbeat", has_instrumental: 1 };
  const other = { id: "cccccccccccc", genre: "Country", speed: "upbeat", has_instrumental: 1 };
  const offVocals = { music: "Rock", speed: "upbeat", vocals: "off" };
  const onVocals = { music: "Rock", speed: "upbeat", vocals: "on" };
  assert.equal(includeTrack(sung, onVocals), true);
  assert.equal(includeTrack(both, onVocals), true);
  assert.equal(includeTrack(sung, offVocals), false);
  assert.equal(includeTrack(both, offVocals), true);
  assert.equal(includeTrack(other, offVocals), false);
  assert.equal(hasInstrumental(both), true);
  assert.equal(hasInstrumental(sung), false);
  assert.equal(trackStreamPath(both, onVocals), "/api/public/music/bbbbbbbbbbbb");
  assert.equal(trackStreamPath(both, offVocals), "/api/public/music/bbbbbbbbbbbb/instrumental");
  assert.equal(stemChunkId("bbbbbbbbbbbb"), "bbbbbbbbbbbb:inst");
});

test("stemMatchTitle strips backing-track suffixes so zip files can match catalog titles", () => {
  assert.equal(stemMatchTitle("Until the Ice Lets Go (Instrumental).mp3"), "Until the Ice Lets Go");
  assert.equal(stemMatchTitle("Wind Off the Water - backing.mp3"), "Wind Off the Water");
  assert.equal(stemMatchTitle("Still Here at Closing_instrumental.mp3"), "Still Here at Closing");
  assert.equal(stemMatchTitle("Neon in the Window [Backing Track].mp3"), "Neon in the Window");
  assert.equal(stemMatchTitle("Saturday Night in Oxford.mp3"), "Saturday Night in Oxford");
  assert.equal(stemMatchTitle("/tmp/foo/The Lake Keeps Time - no vocals.MP3"), "The Lake Keeps Time");
});

test("crossfade settings default to on and 5 seconds, and clamp length to 3–8", () => {
  assert.deepEqual(parseCrossfadeSetting(undefined), { enabled: true, seconds: 5 });
  assert.deepEqual(parseCrossfadeSetting(null), { enabled: true, seconds: 5 });
  assert.deepEqual(parseCrossfadeSetting({ enabled: false }), { enabled: false, seconds: 5 });
  assert.deepEqual(parseCrossfadeSetting({ crossfade: "off", fade_seconds: 7 }), { enabled: false, seconds: 7 });
  assert.equal(canonCrossfadeEnabled("OFF"), false);
  assert.equal(canonCrossfadeEnabled("on"), true);
  assert.equal(canonCrossfadeSeconds(2), 3);
  assert.equal(canonCrossfadeSeconds(9), 8);
  assert.equal(canonCrossfadeSeconds("5"), 5);
  assert.equal(canonCrossfadeSeconds("nope"), 5);
  assert.deepEqual(storeCrossfadeSetting({ enabled: "on", seconds: 4.6 }), { enabled: true, seconds: 5 });
});

test("short tracks shrink or skip the crossfade; off uses a hard join", () => {
  assert.equal(effectiveCrossfadeSeconds(false, 5, 300), 0);
  assert.equal(effectiveCrossfadeSeconds(true, 5, 300), 5);
  assert.equal(effectiveCrossfadeSeconds(true, 5, 6), 3);
  assert.equal(effectiveCrossfadeSeconds(true, 5, 1.5), 0);
  assert.equal(shouldStartCrossfade(true, 5, 300, 5), true);
  assert.equal(shouldStartCrossfade(true, 5, 300, 20), false);
  assert.equal(shouldStartCrossfade(false, 5, 300, 1), false);
  assert.equal(shouldStartCrossfade(true, 5, 6, 3), true);
  assert.equal(skipCrossfadeSeconds(true, 5, 30), 5);
  assert.equal(skipCrossfadeSeconds(true, 5, 2), 2);
  assert.equal(skipCrossfadeSeconds(true, 5, 0.2), 0);
  assert.equal(skipCrossfadeSeconds(false, 5, 10), 0);
});

test("audioChoiceEqual ignores a no-op vocals change so a re-fired select change cannot loop", () => {
  const t = { music: "Celtic", speed: "any", vocals: "off" };
  assert.equal(audioChoiceEqual(t, { music: "Celtic", speed: "any", vocals: "off" }), true);
  assert.equal(audioChoiceEqual(t, { music: "Celtic", speed: "any", vocals: "on" }), false);
  assert.equal(audioChoiceEqual(t, { music: "Celtic", speed: "any" }), false, "missing vocals means on");
  assert.equal(audioChoiceEqual({ music: "off", speed: "any", vocals: "on" }, { music: "off", speed: "any", vocals: "on" }), true);
});

test("streamUrlsMatch treats vocal and instrumental paths as different, even with a host", () => {
  const sung = "https://gravcap-backoffice.gravcapbrewing.workers.dev/api/public/music/852ab9cd90e3";
  const inst = "/api/public/music/852ab9cd90e3/instrumental";
  assert.equal(streamUrlsMatch(sung, "/api/public/music/852ab9cd90e3"), true);
  assert.equal(streamUrlsMatch(sung, inst), false);
  assert.equal(streamUrlsMatch(sung + "/", "/api/public/music/852ab9cd90e3"), true);
  assert.equal(streamUrlsMatch("", inst), false);
});

test("setSelectValue only assigns when the option actually changed", () => {
  const writes = [];
  const el = {
    value: "on",
    set value(v) { writes.push(v); this._v = v; },
    get value() { return this._v ?? "on"; }
  };
  assert.equal(setSelectValue(el, "on"), false);
  assert.deepEqual(writes, []);
  assert.equal(setSelectValue(el, "off"), true);
  assert.deepEqual(writes, ["off"]);
  assert.equal(setSelectValue(null, "off"), false);
});

test("pickStemZipInstrumental uses Suno stem 1, not the isolated vocal at 0", () => {
  assert.equal(
    pickStemZipInstrumental(["0 Lead Vocal.mp3", "1 Lead Vocal.mp3"]),
    "1 Lead Vocal.mp3"
  );
  assert.equal(
    pickStemZipInstrumental(["folder/0 Lead Vocal.mp3", "folder/1 Lead Vocal.mp3"]),
    "folder/1 Lead Vocal.mp3"
  );
  assert.equal(
    pickStemZipInstrumental(["0 Lead Vocal.mp3", "1 Instrumental.mp3"]),
    "1 Instrumental.mp3"
  );
  assert.equal(
    pickStemZipInstrumental(["When the Taproom Fills (Instrumental).mp3", "Lead Vocal.mp3"]),
    "When the Taproom Fills (Instrumental).mp3"
  );
  assert.equal(pickStemZipInstrumental(["0 Lead Vocal.mp3"]), null);
  assert.equal(pickStemZipInstrumental(["1 Lead Vocal.mp3"]), "1 Lead Vocal.mp3");
  assert.equal(pickStemZipInstrumental([]), null);
});

test("vocals on/off retargets the current unlocked element and does not interrupt a fade already going to the new URL", () => {
  const swap = { wantPlay: true, curId: "song1", poolHasCurrent: true, urlChanged: true };
  assert.equal(vocalsSwapAction({ ...swap, fading: false, destAlreadyHasNewUrl: false }), "retarget-same-element");
  assert.equal(vocalsSwapAction({ ...swap, fading: true, destAlreadyHasNewUrl: false }), "retarget-same-element");
  assert.equal(vocalsSwapAction({ ...swap, fading: true, destAlreadyHasNewUrl: true }), "let-fade-finish");
  assert.equal(vocalsSwapAction({ wantPlay: true, curId: "song1", poolHasCurrent: true, urlChanged: false }), "keep");
  assert.equal(vocalsSwapAction({ wantPlay: true, curId: "song1", poolHasCurrent: false, urlChanged: false }), "start-new");
  assert.equal(vocalsSwapAction({ wantPlay: false, stopping: false }), "stop");
  assert.equal(vocalsSwapAction({ wantPlay: false, stopping: true }), "hold-stop");
});
