import { test } from "node:test";
import assert from "node:assert/strict";
import { parseScreen, liveUrl, thumbUrl, canonicalScreenId, SWITCH_SCREENS, SWITCH_GAMES } from "../src/tv-switcher.js";

const base = "https://trivia.example";

test("Quickfire Main Bar uses the room's primary TV URL (no format param)", () => {
  const p = parseScreen("trivia:bar:bar");
  assert.equal(p.name, "GravCap Quickfire");
  assert.equal(liveUrl(base, p), "https://trivia.example/tv?room=bar");
  assert.equal(thumbUrl(base, p), "https://trivia.example/tv?room=bar&spectate=1");
});

test("a different trivia game in the same room gets its own format param, with no room suffix on the name", () => {
  const p = parseScreen("trivia:bar:toplist");
  assert.equal(p.name, "Top of the Tap List");
  assert.equal(liveUrl(base, p), "https://trivia.example/tv?room=bar&format=toplist");
  assert.equal(thumbUrl(base, p), "https://trivia.example/tv?room=bar&format=toplist&spectate=1");
});

test("karaoke and party game URLs still parse (the games themselves still support those rooms)", () => {
  const p = parseScreen("trivia:karaoke-20:classic");
  assert.equal(liveUrl(base, p), "https://trivia.example/tv?room=karaoke-20&format=classic");
  const q = parseScreen("trivia:party-30:rapid");
  assert.equal(thumbUrl(base, q), "https://trivia.example/tv?room=party-30&format=rapid&spectate=1");
});

test("this Main Bar switcher lists games once, with no Karaoke or Party variants", () => {
  const ids = SWITCH_SCREENS.map((s) => s.id);
  assert.deepEqual(ids, ["kart-bar", "bowl-bar", "shoot-bar", "saloon-bar", "felt-bar", "cards-bar", "photos"]);
  assert.equal(SWITCH_GAMES.find((g) => g.id === "shoot-bar").name, "Fair Shot gallery");
  assert.ok(SWITCH_SCREENS.every((s) => !/karaoke|party|Main Bar|Karaoke|Party Room/i.test(s.name)));
});

test("saved Karaoke/Party assignments map to the Main Bar equivalent", () => {
  assert.equal(canonicalScreenId("kart-karaoke-20"), "kart-bar");
  assert.equal(canonicalScreenId("bowl-party-30"), "bowl-bar");
  assert.equal(canonicalScreenId("shoot-karaoke-20"), "shoot-bar");
  assert.equal(canonicalScreenId("trivia:karaoke-20:classic"), "trivia:bar:classic");
  assert.equal(canonicalScreenId("trivia:party-30:toplist"), "trivia:bar:toplist");
  assert.equal(canonicalScreenId("karaoke-20"), "trivia:bar:bar");
  assert.equal(canonicalScreenId("shoot-bar"), "shoot-bar");
  assert.equal(canonicalScreenId("trivia:bar:toplist"), "trivia:bar:toplist");
  assert.equal(canonicalScreenId("photos"), "photos");
});

test("kart, bowling and Fair Shot URLs stay on the game path (no room suffix in the name)", () => {
  const k = parseScreen("kart-bar");
  assert.equal(k.name, "Grand Prix race");
  assert.equal(liveUrl(base, k), "https://trivia.example/kart/tv?room=bar");
  const b = parseScreen("bowl-bar");
  assert.equal(b.name, "GravCap Lanes bowling");
  assert.equal(liveUrl(base, b), "https://trivia.example/bowl/tv?room=bar");
  const sh = parseScreen("shoot-bar");
  assert.equal(sh.name, "Fair Shot gallery");
  assert.equal(liveUrl(base, sh), "https://trivia.example/shoot/tv?room=bar");
  assert.equal(thumbUrl(base, sh), "https://trivia.example/shoot/tv?room=bar&spectate=1");
  const sa = parseScreen("saloon-bar");
  assert.equal(sa.name, "GravCap Saloon blackjack");
  assert.equal(liveUrl(base, sa), "https://trivia.example/saloon/tv?room=bar");
  assert.equal(canonicalScreenId("saloon-party-30"), "saloon-bar");
  const fe = parseScreen("felt-bar");
  assert.equal(fe.name, "GravCap 8-Ball (The Felt)");
  assert.equal(liveUrl(base, fe), "https://trivia.example/felt/tv?room=bar");
  assert.equal(thumbUrl(base, fe), "https://trivia.example/felt/tv?room=bar&spectate=1");
  assert.equal(canonicalScreenId("felt-karaoke-20"), "felt-bar");
});

test("Card Night is on the Main Bar list as a house event; booked karaoke/party rooms keep their room", () => {
  const bar = parseScreen("cards-bar");
  assert.equal(bar.name, "Card Night");
  assert.equal(bar.cards, true);
  assert.equal(bar.room, "bar");
  assert.equal(canonicalScreenId("cards-bar"), "cards-bar");
  assert.equal(liveUrl(base, bar), "https://trivia.example/cards/tv?room=bar");
  assert.equal(thumbUrl(base, bar), "https://trivia.example/cards/tv?room=bar&spectate=1");
  assert.ok(SWITCH_SCREENS.some((s) => s.id === "cards-bar"));
  const p = parseScreen("cards-party-30");
  assert.equal(p.name, "Card Night");
  assert.equal(p.room, "party-30");
  assert.equal(canonicalScreenId("cards-party-30"), "cards-party-30");
  assert.equal(liveUrl(base, p), "https://trivia.example/cards/tv?room=party-30");
  assert.equal(thumbUrl(base, p), "https://trivia.example/cards/tv?room=party-30&spectate=1");
  assert.equal(canonicalScreenId("cards-karaoke-20"), "cards-karaoke-20");
  assert.equal(parseScreen("cards-somewhere"), null);
});
