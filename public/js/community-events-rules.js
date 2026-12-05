// Date rules for the Community Events calendar (pure functions, no DOM). Dates are UTC "YYYY-MM-DD" strings.
const iso = (d) => d.toISOString().slice(0, 10);
const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]; // 0 = Monday
const ORD = { 1: "1st", 2: "2nd", 3: "3rd", 4: "4th", 5: "5th", "-1": "last" };
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const mon0 = (d) => (d.getUTCDay() + 6) % 7;

export function thanksgiving(year) {
  const d = utc(year, 11, 1);
  d.setUTCDate(1 + ((3 - mon0(d) + 7) % 7) + 21);
  return d;
}
export function easter(year) { // Gregorian Easter Sunday
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(year, month, day);
}
export function nthWeekday(year, month, weekday, n) {
  if (n > 0) {
    const d = utc(year, month, 1);
    d.setUTCDate(1 + ((weekday - mon0(d) + 7) % 7) + 7 * (n - 1));
    return d;
  }
  const d = utc(year, month + 1, 0); // last day of month
  d.setUTCDate(d.getUTCDate() - ((mon0(d) - weekday + 7) % 7));
  return d;
}
/** The date a stored rule gives for a year, or null when the rule is missing or the date would spill out of its month. */
export function projectDate(rule, year) {
  if (!rule) return null;
  if (rule.type === "thanksgiving") { const d = thanksgiving(year); d.setUTCDate(d.getUTCDate() + rule.offset); return iso(d); }
  if (rule.type === "easter") { const d = easter(year); d.setUTCDate(d.getUTCDate() + rule.offset); return iso(d); }
  if (rule.type === "nth") { const d = nthWeekday(year, rule.month, rule.weekday, rule.nth); return d.getUTCMonth() + 1 === rule.month ? iso(d) : null; }
  return null;
}
export function ruleWords(rule) {
  if (!rule) return "";
  if (rule.type === "easter") return rule.offset === 0 ? "Easter Sunday" : `${Math.abs(rule.offset)} days ${rule.offset > 0 ? "after" : "before"} Easter`;
  if (rule.type === "thanksgiving") {
    if (rule.offset === -1) return "the Wednesday before Thanksgiving";
    if (rule.offset === 0) return "Thanksgiving Day";
    if (rule.offset === 2) return "the Saturday after Thanksgiving";
    if (rule.offset === 8) return "the Friday 8 days after Thanksgiving";
    return `${rule.offset} days after Thanksgiving`;
  }
  return `the ${ORD[rule.nth]} ${WEEKDAYS[rule.weekday]} of ${MONTHS_LONG[rule.month - 1]}`;
}
export function longDate(isoDate) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return utc(y, m, d).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" });
}
export const shortMd = (md) => `${MONTHS[+md.slice(0, 2) - 1]} ${+md.slice(3)}`;
export function windowLabel(w) {
  if (w.s === w.e) return `~${shortMd(w.s)}`;
  if (w.s.slice(0, 2) === w.e.slice(0, 2)) return `${shortMd(w.s)}–${+w.e.slice(3)}`;
  return `${shortMd(w.s)} – ${shortMd(w.e)}`;
}
/** Month numbers (1-12) a window touches. */
export function windowMonths(w) {
  const a = +w.s.slice(0, 2), b = +w.e.slice(0, 2), out = [];
  for (let m = a; m <= b; m++) out.push(m);
  return out;
}
export function weekdaysOf(dates) {
  const set = new Set();
  for (const list of Object.values(dates || {})) for (const s of list) { const [y, m, d] = s.split("-").map(Number); set.add(mon0(utc(y, m, d))); }
  return [...set].sort((a, b) => a - b);
}
