// Default Safety Training modules, quizzes, and auto-assignment map.
// Each module starts with a checked YouTube training video (same pattern as prep).
// Quizzes are general knowledge any good video on the topic should cover. This is not a certification.

const q = (id, prompt, choices, answer) => ({ id, prompt, choices, answer });

export const SAFETY_SEED_KEY = "safety_training_seed_v1";

export const DEFAULT_SAFETY_MODULES = [
  {
    slug: "food",
    title: "Food Safety",
    description: "Handwashing, the 41–135°F danger zone, cook temperatures, cross-contamination, cooling and reheating. A starter overview, not a food-handler certification.",
    sort_order: 1,
    youtube_id: "71bKF2lE37E",
    youtube_title: "Food Handler Safety Training full length video",
    youtube_channel: "Southern Nevada Health District",
    video_title: "Food Handler Safety Training full length video",
    pass_threshold: 80,
    targets: [
      { type: "group", value: "cook" },
      { type: "position", value: "Cook" },
      { type: "position", value: "Line Cook" },
      { type: "position", value: "Prep Cook" },
      { type: "position", value: "Kitchen" }
    ],
    quiz: [
      q("f2", "How long should you wash your hands with warm water and soap?", [
        "5 seconds",
        "10 seconds",
        "At least 20 seconds",
        "2 minutes"
      ], 2),
      q("f3", "Which statement about gloves is true?", [
        "Gloves replace handwashing for the rest of the shift",
        "Gloves are not a substitute for washing; change them between tasks and wash first",
        "You can rinse gloves and put them back on",
        "Only managers need to wash after taking gloves off"
      ], 1),
      q("fx", "To prevent cross-contamination, you should:", [
        "Use the same cutting board for raw chicken and salad as long as you flip it over",
        "Keep raw meat, poultry, and seafood separate from ready-to-eat food, and wash boards and knives in between",
        "Rinse a raw-meat board with cold water and go back to prepping garnish",
        "Store raw chicken on the top shelf above produce"
      ], 1),
      q("f4", "What is the temperature danger zone described in this training?", [
        "32°F to 40°F",
        "41°F to 135°F",
        "135°F to 165°F",
        "0°F to 32°F"
      ], 1),
      q("f5", "Ground beef patties must reach which internal temperature?", [
        "135°F",
        "145°F",
        "155°F for 17 seconds",
        "165°F, instant"
      ], 2),
      q("f6", "Chicken and other poultry must reach which internal temperature?", [
        "145°F",
        "155°F for 17 seconds",
        "165°F, instant",
        "135°F and held"
      ], 2),
      q("f7", "When cooling a big batch, food must go from 135°F to 70°F, then to 41°F, in what time?", [
        "Overnight in a covered stockpot in the walk-in",
        "Within 2 hours to 70°F, then within 4 more hours to 41°F (6 hours total)",
        "Within 6 hours straight to 41°F, any way you like",
        "Within 30 minutes, or it must be thrown out"
      ], 1),
      q("f8", "Leftover cooked food that will be hot-held again must be reheated to:", [
        "135°F",
        "145°F",
        "155°F",
        "165°F for 15 seconds"
      ], 3)
    ]
  },
  {
    slug: "brew",
    title: "Brew Safety",
    description: "Two videos, in order: carbon dioxide hazards, then confined-space dangers. A starter overview, not a certification.",
    sort_order: 2,
    youtube_id: "iyrgFZ2z6wY",
    youtube_title: "Safety Guidelines for Working with Carbon Dioxide",
    youtube_channel: "Messer Americas",
    video_title: "Safety Guidelines for Working with Carbon Dioxide",
    prior_youtube_ids: ["GX1wsNcUq6E"],
    videos: [
      { youtube_id: "iyrgFZ2z6wY", youtube_title: "Safety Guidelines for Working with Carbon Dioxide", youtube_channel: "Messer Americas" },
      { youtube_id: "BeaX0IRjyd8", youtube_title: "No Escape: Dangers of Confined Spaces", youtube_channel: "USCSB" }
    ],
    pass_threshold: 80,
    targets: [
      { type: "group", value: "brewer" },
      { type: "position", value: "Brewer" },
      { type: "position", value: "Brewmaster" },
      { type: "position", value: "Cellarman" },
      { type: "position", value: "Cellar" }
    ],
    quiz: [
      q("b1", "Which statement about carbon dioxide (CO2) is true?", [
        "CO2 is lighter than air and always rises out of a tank",
        "You can smell CO2 easily, so odor is a reliable warning",
        "CO2 is heavier than air, can collect in tanks and low areas, and you cannot see or smell it",
        "CO2 is only a hazard outdoors"
      ], 2),
      q("b2", "When working around liquid CO2 or other very cold CO2 equipment, you should:", [
        "Touch pipes and valves with bare hands to check if they are cold",
        "Wear the protective clothing you were trained to use, and do not touch cold surfaces with bare skin",
        "Warm a frozen valve with an open flame",
        "Skip gloves if you work quickly"
      ], 1),
      q("b3", "If you feel dizzy or short of breath in the cellar or near a tank, you should:", [
        "Sit down in the tank room until it passes",
        "Leave immediately, get to fresh air, and tell someone",
        "Keep working and mention it at the end of the shift",
        "Drink water and stay where you are"
      ], 1),
      q("b4", "When may you enter a tank or other confined space?", [
        "Whenever the tank looks empty",
        "If a coworker is nearby, even without a procedure",
        "Only with the brewery's confined-space procedure, training, and a trained watch or rescue plan",
        "After waiting five minutes for the air to clear"
      ], 2),
      q("b5", "If a coworker collapses inside a tank or other confined space, you should:", [
        "Rush in immediately to pull them out",
        "Not enter untrained — get help and follow the brewery's rescue procedure, because unplanned rescues often create more victims",
        "Hold your breath and go in for a few seconds",
        "Wait an hour, then go in"
      ], 1),
      q("b6", "Why do breweries use ventilation and gas monitors around tanks and cellars?", [
        "Only to improve the beer's flavor",
        "CO2 and other asphyxiating gases can collect without any warning smell, so you need ventilation and monitors, not your nose",
        "Monitors are only required outdoors",
        "Ventilation is only for keeping the room warm"
      ], 1),
      q("b7", "Oxygen deficiency from a gas like CO2 or nitrogen can happen:", [
        "Only deep inside a sealed tank, never near an opening",
        "Near openings and in low or poorly ventilated areas, not only deep inside a space",
        "Only on the roof of the brewery",
        "Only if you can see a visible cloud"
      ], 1),
      q("b8", "These videos are:", [
        "A full OSHA or brewery certification that replaces GravCap procedures",
        "A starter overview — you still follow GravCap procedures and the training your brewery requires",
        "Optional entertainment, not related to your job",
        "Only for managers, not for brewers on the floor"
      ], 1)
    ]
  },
  {
    slug: "bar",
    title: "Bar Safety",
    description: "A full responsible beverage service class: the three-point plan, checking IDs, and not serving minors or intoxicated guests. A starter overview, not a TIPS, TAM, or ServSafe Alcohol certification.",
    sort_order: 3,
    youtube_id: "JUKB08jvbF8",
    youtube_title: "Responsible Beverage Service Training",
    youtube_channel: "City of New Ulm, MN",
    video_title: "Responsible Beverage Service Training",
    prior_youtube_ids: ["90X2lD3NP-o"],
    pass_threshold: 80,
    targets: [
      { type: "group", value: "bartender" },
      { type: "group", value: "server" },
      { type: "position", value: "Bartender" },
      { type: "position", value: "Server" },
      { type: "position", value: "Barback" }
    ],
    quiz: [
      q("a1", "The class's three-point plan for responsible service is:", [
        "Serve quickly, upsell, and close the tab",
        "Do not overserve, do not serve an intoxicated guest, and do not serve anyone underage",
        "Check IDs only after 10 p.m., and only for spirits",
        "Let a manager handle every drink order"
      ], 1),
      q("a2", "The training says you should protect:", [
        "Only the guest's tab",
        "Your customers, your business, and yourself",
        "Only the business, because staff are never liable",
        "Only guests who are driving"
      ], 1),
      q("a3", "When you check an ID, you should:", [
        "Glance at the photo for half a second and hand it back",
        "Take the time to check the date of birth, the photo, and the card's security features, and make sure it matches the person in front of you",
        "Accept a photo of an ID on a phone",
        "Only look at the name"
      ], 1),
      q("a4", "\"They looked old enough\" or \"I've seen them in here before\" is:", [
        "A good enough reason to skip checking an ID",
        "Not a valid reason to skip an ID check",
        "Fine for beer, but not for spirits",
        "Fine if a friend vouches for them"
      ], 1),
      q("a5", "If a sale is made illegally, responsibility can fall on:", [
        "Only the business, never the individual seller",
        "The guest only",
        "The individual seller as well as the business, including possible civil and criminal issues",
        "Only the distributor"
      ], 2),
      q("a6", "If you are not sure a guest is 21, you should:", [
        "Serve them if they say they forgot their ID in the car",
        "Check a valid photo ID before serving any alcohol",
        "Ask a friend of theirs to vouch for their age",
        "Serve beer but not spirits"
      ], 1),
      q("a7", "You should not serve a guest who:", [
        "Orders food with their drink",
        "Appears intoxicated",
        "Asks for water",
        "Wants to close their tab"
      ], 1),
      q("a8", "This class is:", [
        "A Michigan TAM, TIPS, or ServSafe Alcohol certification",
        "A starter overview of responsible service, not a state certification — you still follow GravCap procedures and Michigan law",
        "Optional and unrelated to serving alcohol",
        "Only for door staff, not bartenders or servers"
      ], 1)
    ]
  }
];

export const DEFAULT_PASS_THRESHOLD = 80;

function asYoutube(v) {
  if (!v || !v.youtube_id) return null;
  return { kind: "youtube", youtube_id: v.youtube_id, url: `https://www.youtube.com/watch?v=${v.youtube_id}`, title: v.youtube_title || v.title, channel: v.youtube_channel || v.channel, start: null, end: null, is_default: true };
}

export function defaultSafetyVideos(slug) {
  const m = DEFAULT_SAFETY_MODULES.find((x) => x.slug === slug);
  if (!m) return [];
  const list = Array.isArray(m.videos) && m.videos.length
    ? m.videos
    : (m.youtube_id ? [{ youtube_id: m.youtube_id, youtube_title: m.youtube_title, youtube_channel: m.youtube_channel }] : []);
  return list.map(asYoutube).filter(Boolean);
}

export function defaultSafetyVideo(slug) {
  return defaultSafetyVideos(slug)[0] || null;
}
