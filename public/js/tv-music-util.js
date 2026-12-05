// Shared helpers for the TV soundtrack and the switcher music controls.
export function parseStreamPath(url, base = "https://tv.local") {
  try {
    const u = new URL(String(url || ""), base);
    return u.pathname.replace(/\/+$/, "");
  } catch {
    return String(url || "");
  }
}

export function streamUrlsMatch(a, b, base = "https://tv.local") {
  if (!a || !b) return !a && !b;
  return parseStreamPath(a, base) === parseStreamPath(b, base);
}

export function audioChoiceEqual(current, next) {
  const cur = current || {};
  const nxt = next || {};
  const music = (v) => (v || "off");
  const speed = (v) => (v || "any");
  const vocals = (v) => (v === "off" ? "off" : "on");
  return music(cur.music) === music(nxt.music) && speed(cur.speed) === speed(nxt.speed) && vocals(cur.vocals) === vocals(nxt.vocals);
}

// Only assign a <select> value when it actually changed. Some WebKit/Safari
// builds fire a bubbling 'change' event when script sets .value, which would
// retrigger our save handler and freeze the page in a request loop.
export function setSelectValue(el, value) {
  if (!el) return false;
  const next = String(value);
  if (el.value === next) return false;
  el.value = next;
  return true;
}

// What the TV player should do when a new /api/public/tv-music poll arrives.
// A vocals on/off switch keeps the same song id but changes the stream URL.
// Always retarget the already-unlocked element; do not start a crossfade onto
// the standby element (its play() can be rejected by autoplay policy, and a
// later poll can pause both elements and leave the TV silent).
export function vocalsSwapAction({
  wantPlay = false,
  stopping = false,
  fading = false,
  curId = "",
  poolHasCurrent = false,
  urlChanged = false,
  destAlreadyHasNewUrl = false
} = {}) {
  if (!wantPlay) return stopping ? "hold-stop" : "stop";
  if (poolHasCurrent && urlChanged) {
    if (fading && destAlreadyHasNewUrl) return "let-fade-finish";
    return "retarget-same-element";
  }
  if (poolHasCurrent) return "keep";
  return "start-new";
}
