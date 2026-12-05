// Trivia app origin used by the TV switcher and the fixed /tv/N pages.
// The old owner-only /tv-screens mirror page was removed; that URL now redirects to /tv-switcher.
export const DEFAULT_TRIVIA_URL = "https://gravcap-trivia.gravcapbrewing.workers.dev";
export const TV_SCREENS_RE = /^\/tv-screens\/?$/;

/** The trivia app's address: TRIVIA_URL when it's a plain https origin, otherwise the live app. */
export function triviaBase(env) {
  try {
    const u = new URL(env.TRIVIA_URL || DEFAULT_TRIVIA_URL);
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (!u.username && !u.password && (u.protocol === "https:" || (u.protocol === "http:" && local))) return u.origin;
  } catch { /* use the default */ }
  return DEFAULT_TRIVIA_URL;
}
