// Packing cutoffs (BR-1, FR-15, NFR-4): read from kitchen_get_cutoffs, evaluated in the kitchen's time zone.
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
export const dayIndex = (s) => DAYS.indexOf(String(s ?? "").trim().toLowerCase().slice(0, 3));
const DAY_WORD = /\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*/i;
const TIME = /(\d{1,2}):(\d{2})/;

function fromValue(value, boxDay) {
  const parts = value && typeof value === "object" ? Object.values(value).filter((v) => typeof v === "string") : [String(value)];
  let day = -1, time = null;
  for (const p of parts) {
    const d = p.match(DAY_WORD);
    if (day < 0 && d && dayIndex(d[1]) !== boxDay) day = dayIndex(d[1]);
    else if (day < 0 && d && parts.length === 1) day = dayIndex(d[1]);
    const t = p.match(TIME);
    if (!time && t) time = [Number(t[1]), Number(t[2])];
  }
  return day >= 0 && time ? { box: boxDay, day, time } : null;
}

/** Tolerant reader of the cutoff table: { box weekday -> {day, time:[h,m]} } plus the time zone. */
export function parseCutoffs(raw) {
  const root = raw?.cutoffs ?? raw?.days ?? raw ?? {};
  const rows = [];
  if (Array.isArray(root)) {
    for (const it of root) {
      const keyField = ["delivery_day", "delivery", "box", "box_day", "name", "day"].find((f) => dayIndex(it?.[f]) >= 0);
      if (!keyField) continue;
      const { [keyField]: boxName, ...rest } = it;
      rows.push(fromValue(rest, dayIndex(boxName)));
    }
  } else if (root && typeof root === "object") {
    for (const [k, v] of Object.entries(root)) {
      const box = dayIndex(k);
      if (box >= 0 && v != null && typeof v !== "boolean") rows.push(fromValue(v, box));
    }
  }
  const byBox = {};
  for (const r of rows) if (r) byBox[r.box] = r;
  const tz = raw?.timezone ?? raw?.tz ?? raw?.time_zone ?? "Europe/Dublin";
  return { byBox, tz: String(tz) };
}

/** Wall-clock parts of an instant in a time zone (DST-aware). */
export function localParts(iso, tz) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, Number(x.value)]));
  return { y: p.year, m: p.month, d: p.day, h: p.hour, min: p.minute, s: p.second };
}

const DAY_MS = 86400000;
const wall = (y, m, d, h = 0, min = 0, s = 0) => Date.UTC(y, m - 1, d, h, min, s);

export function isoWeek(ms) {
  const d = new Date(ms);
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow);
  const year = t.getUTCFullYear();
  const week = Math.ceil(((t - Date.UTC(year, 0, 1)) / DAY_MS + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

export function addWeeks(week, n) {
  const [y, w] = week.split("-W").map(Number);
  const jan4 = Date.UTC(y, 0, 4);
  const monday = jan4 - (((new Date(jan4).getUTCDay() + 6) % 7) * DAY_MS) + (w - 1) * 7 * DAY_MS;
  return isoWeek(monday + n * 7 * DAY_MS);
}

/**
 * Which box a change made at virtual_now reaches. A cutoff that has been reached (18:00 sharp included)
 * no longer counts: the change applies to the following week's box.
 */
export function targetBox(virtualNow, cutoffs, boxDay) {
  const rule = cutoffs.byBox[boxDay];
  const now = localParts(virtualNow, cutoffs.tz);
  if (!rule || !now) return null;
  const today = wall(now.y, now.m, now.d);
  const nowMs = wall(now.y, now.m, now.d, now.h, now.min, now.s);
  const dow = (ms) => new Date(ms).getUTCDay();
  let cutMs = null;
  for (let k = 0; k < 15 && cutMs === null; k++) {
    const day = today + k * DAY_MS;
    const at = day + (rule.time[0] * 60 + rule.time[1]) * 60000;
    if (dow(day) === rule.day && at > nowMs) cutMs = at;
  }
  let delivery = Math.floor(cutMs / DAY_MS) * DAY_MS + DAY_MS;
  while (dow(delivery) !== boxDay) delivery += DAY_MS;
  let upcoming = today;
  while (dow(upcoming) !== boxDay) upcoming += DAY_MS;
  return {
    week: isoWeek(delivery),
    deliveryDate: new Date(delivery).toISOString().slice(0, 10),
    cutoffAt: new Date(cutMs).toISOString().slice(0, 16).replace("T", " "),
    movedToNextWeek: delivery > upcoming,
  };
}
