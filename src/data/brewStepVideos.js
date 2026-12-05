// Shared YouTube clips for brewing recipe step types. One clip per type, used by every brewing recipe
// and by the public /brew-videos page. Timestamps are official YouTube chapter boundaries (or the
// whole video when a short clip has no chapters). Owner can change the link and start/end later.

export const STEP_TYPES = [
  { id: "clean", label: "Cleaning & sanitizing", description: "Clean vessels, hoses, and fittings after the last use, then sanitize the cold side just before it sees wort or beer. Watch for residue, worn gaskets, and anything left in valves. Leave the equipment ready and logged so the next brew starts clean." },
  { id: "mill", label: "Milling", description: "Crush the grain so the insides open up while the husks stay mostly intact. Check a small sample as you go. A good crush helps the mash convert evenly and keeps the grain bed from sticking later." },
  { id: "mash_in", label: "Mash in", description: "Mix the crushed grain with the heated strike water, stirring or recirculating so there are no dry clumps. Confirm the mash comes together evenly before the rest begins. Watch the mixing so dough balls don't hide dry grain." },
  { id: "mash", label: "Mash / rest", description: "Hold the mash so enzymes can turn starch into sugars. Recheck that it is even, and test a sample near the end of the rest to see if conversion is complete. If it isn't, give it more rest and test again before you move on." },
  { id: "vorlauf", label: "Vorlauf / lauter", description: "Recirculate wort back over the grain bed until it runs clear and free of husk bits. This settles the bed so the runnings that go to the kettle are cleaner. Watch the clarity before you start collecting in earnest." },
  { id: "sparge", label: "Sparge", description: "Rinse the grain bed with hot water and run the wort off to the kettle at a steady pace, keeping the bed covered. Stop if the runnings get too thin or start to taste harsh. Log what you collected before the boil." },
  { id: "boil", label: "Boil", description: "Bring the wort to a rolling boil and keep it there, watching for boil-over as it starts. This sterilizes the wort and sets up hop additions and kettle finings. When the boil is done, shut off the heat and confirm everything looks as expected before whirlpooling." },
  { id: "hops", label: "Hop additions", description: "Add hops at the scheduled points during the boil so bitterness, flavor, and aroma land as planned. Log the variety and lot as you go. Keep each addition ready so you don't miss a mark." },
  { id: "whirlpool", label: "Whirlpool", description: "After the boil, spin the wort so trub collects in the center, then let it settle before knockout. This is also when whirlpool hops can go in. Don't start transferring until the cone has formed and settled." },
  { id: "chill", label: "Chill / knockout", description: "Send the hot wort through the heat exchanger into a sanitized fermenter, leaving trub behind. Confirm the path is still sanitary and cooling is running before you open the kettle. Once the fermenter is full, take a sample and log it for the next brew." },
  { id: "pitch", label: "Pitch yeast", description: "Oxygenate the wort, then add a healthy pitch of yeast and seal the fermenter. Set the temperature control and confirm the blow-off or relief is in place. Log the yeast strain and generation." },
  { id: "ferment", label: "Fermentation", description: "Hold the beer while the yeast works, checking activity and aroma along the way. Toward the end, a diacetyl rest and two stable readings tell you it's finished. Don't cool or transfer until a lead brewer has signed off on the taste." },
  { id: "dry_hop", label: "Dry hop", description: "Add hops to the fermenter through a sanitized port, keeping oxygen out. After contact, dump hop material and yeast from the cone before cooling so it doesn't carry into the brite. Purge with CO2 as you work." },
  { id: "crash", label: "Cold crash", description: "Cool the beer slowly, then hold it cold so yeast and haze drop out. Taste and check clarity before you move it. Don't rush the cool-down faster than the tank and glycol can handle safely." },
  { id: "transfer", label: "Transfer / racking", description: "Move the beer, cider, or wine into a clean, sanitized, CO2-purged tank, slowly and without splashing, to keep oxygen out. Stop before yeast and sediment reach the line. This is also when you rack off lees to leave the solids behind." },
  { id: "package", label: "Carbonation & packaging", description: "Carbonate to the target, then fill clean, sanitized, purged kegs under counter-pressure. Label each keg, move them to the cold room, and update inventory. Do a final taste and quality check before anything leaves the cellar." },
  { id: "must_prep", label: "Juice & must prep", description: "Receive the juice or concentrate into a sanitized tank, then check it and adjust sugar and acid as needed. Add sulfite and pectic enzyme, and give them time to work before you pitch yeast. Log supplier lots and what you added." },
  { id: "sweeten", label: "Stabilizing & sweetening", description: "Once fermentation is done, protect the product from restarting, then settle or fine it until it's clear. If you sweeten or blend, do it only after it's stable, tasting as you go. Keep oxygen out and log what you added." }
];

export const STEP_TYPE_IDS = new Set(STEP_TYPES.map((t) => t.id));

/** Default clip for each type. youtube_id / title / channel were checked with YouTube oEmbed. */
export const DEFAULT_CLIPS = {
  clean: { youtube_id: "kwr5-54Fjco", title: "How to CIP a Brewery Fermenter | Brewery Fundamentals 1.1", channel: "Adam Makes Beer", start: 70, end: 748 },
  mill: { youtube_id: "_3NasZ3AOqQ", title: "Make Better Beer at Home: Why Every Homebrewer Needs a Grain Mill", channel: "Clawhammer Supply", start: 0, end: null },
  mash_in: { youtube_id: "h5J8S5nBdUc", title: "All-Grain Homebrewing with John Palmer (author of \"How to Brew\")", channel: "NorthernBrewerTV", start: 210, end: 394 },
  mash: { youtube_id: "AcRXjdlcvKY", title: "All-Grain Brewing 101: The Basics", channel: "BrewingTV", start: 176, end: 328 },
  vorlauf: { youtube_id: "h5J8S5nBdUc", title: "All-Grain Homebrewing with John Palmer (author of \"How to Brew\")", channel: "NorthernBrewerTV", start: 394, end: 493 },
  sparge: { youtube_id: "AcRXjdlcvKY", title: "All-Grain Brewing 101: The Basics", channel: "BrewingTV", start: 328, end: 390 },
  boil: { youtube_id: "AcRXjdlcvKY", title: "All-Grain Brewing 101: The Basics", channel: "BrewingTV", start: 390, end: 483 },
  hops: { youtube_id: "h5J8S5nBdUc", title: "All-Grain Homebrewing with John Palmer (author of \"How to Brew\")", channel: "NorthernBrewerTV", start: 783, end: 1074 },
  whirlpool: { youtube_id: "jiII_gPVrsY", title: "Whirlpool Hopping Techniques - Adding Hops After The Boil!", channel: "Brew Dudes", start: 150, end: 267 },
  chill: { youtube_id: "h5J8S5nBdUc", title: "All-Grain Homebrewing with John Palmer (author of \"How to Brew\")", channel: "NorthernBrewerTV", start: 1219, end: 1432 },
  pitch: { youtube_id: "BUDbZJOif5I", title: "Juicy NEIPA - Homebrew Beer Recipe", channel: "Clawhammer Supply", start: 290, end: 395 },
  ferment: { youtube_id: "efQv-EKgbwI", title: "Triple IPA Homebrew Challenge | PRO VS. SLACKERS", channel: "Clawhammer Supply", start: 576, end: 671 },
  dry_hop: { youtube_id: "o-_vsZ46JtE", title: "NYC Brew Day | Session NEIPA Recipe", channel: "Clawhammer Supply", start: 664, end: 801 },
  crash: { youtube_id: "lVtMVIb8DoE", title: "Cold Crashing Beer!", channel: "Clawhammer Supply", start: 0, end: null },
  transfer: { youtube_id: "YEMxBPxb1vE", title: "How to Keg & Force Carbonate Homebrew", channel: "NorthernBrewerTV", start: 274, end: 308 },
  package: { youtube_id: "YEMxBPxb1vE", title: "How to Keg & Force Carbonate Homebrew", channel: "NorthernBrewerTV", start: 133, end: 417 },
  must_prep: { youtube_id: "4tDP1ubIci8", title: "How to Make Hard Cider at Home with Fresh or Store-Bought Cider", channel: "BrewingTV", start: 79, end: 198 },
  sweeten: { youtube_id: "oheANJ9xyK0", title: "How to Make Hard Cider in Three Easy Steps", channel: "NorthernBrewerTV", start: 355, end: 456 }
};

const STAGE_TYPE = {
  "pre-brew cleaning": "clean",
  milling: "mill",
  mash: "mash",
  "lauter & sparge": "sparge",
  "boil & hops": "boil",
  whirlpool: "whirlpool",
  "knockout & chilling": "chill",
  "oxygenation & pitching": "pitch",
  fermentation: "ferment",
  "dry hop": "dry_hop",
  crash: "crash",
  transfer: "transfer",
  carbonation: "package",
  kegging: "package",
  "post-brew cip": "clean",
  "juice & must prep": "must_prep",
  "racking & clarifying": "transfer",
  stabilizing: "sweeten",
  "sweetening & blending": "sweeten",
  packaging: "package",
  other: "clean"
};

/** Map a recipe step (stage + title) to a shared clip type. Every step gets a type that has a video. */
export function stepTypeOf(step) {
  const stage = String(step?.stage || "").toLowerCase();
  const title = String(step?.title || "").toLowerCase();
  if (/mash in|dough in/.test(title)) return "mash_in";
  if (/vorlauf|recirculate/.test(title)) return "vorlauf";
  if (/run off and sparge|^sparge\b|\bsparge$/.test(title)) return "sparge";
  if (/heat strike and sparge water/.test(title)) return "mash";
  if (/whirlpool hops/.test(title)) return "whirlpool";
  if (/\b(bittering hops|flavor hops|late hops)\b/.test(title)) return "hops";
  if (/add dextrose/.test(title)) return "boil";
  if (/dry hop/.test(title) || stage === "dry hop") return "dry_hop";
  return STAGE_TYPE[stage] || "clean";
}

export function defaultClip(type) {
  const d = DEFAULT_CLIPS[type];
  if (!d) return null;
  return clipView(type, d, true);
}

export function clipView(type, row, isDefault) {
  if (!row || !row.youtube_id) return null;
  const start = row.start ?? row.start_s ?? null;
  const end = row.end ?? row.end_s ?? null;
  return {
    kind: "youtube",
    youtube_id: row.youtube_id,
    url: `https://www.youtube.com/watch?v=${row.youtube_id}`,
    title: row.title || "",
    channel: row.channel || "",
    start: start === undefined || start === null ? null : +start,
    end: end === undefined || end === null ? null : +end,
    step_type: type,
    is_default: !!isDefault
  };
}

export function isDefaultClip(type, row) {
  const d = DEFAULT_CLIPS[type];
  if (!d || !row) return false;
  return row.youtube_id === d.youtube_id && (row.start ?? row.start_s ?? 0) === (d.start ?? 0) && (row.end ?? row.end_s ?? null) === (d.end ?? null);
}
