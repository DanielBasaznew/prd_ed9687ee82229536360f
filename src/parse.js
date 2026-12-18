// Reads details out of customer text (data only). Anything not clearly stated returns null so the desk escalates.
import { normalise } from "./classify.js";
import { addWeeks, isoWeek } from "./cutoffs.js";

const NUMBER_WORDS = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };

/** Pause length in whole weeks, or an explicit ISO week ("until 2027-W03"). null when unparseable. */
export function parsePauseLength(raw) {
  const n = normalise(raw);
  const iso = String(raw ?? "").match(/\b(20\d{2})\s*-?\s*W(\d{1,2})\b/i);
  if (iso) return { untilWeek: `${iso[1]}-W${iso[2].padStart(2, "0")}` };
  if (/\bfortnight\b/.test(n)) return { weeks: 2 };
  const m = n.match(/\b(\d{1,2}|a|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(week|weeks|wk|wks|month|months)\b/);
  if (m) {
    const k = /^\d/.test(m[1]) ? Number(m[1]) : NUMBER_WORDS[m[1]];
    const weeks = /^m/.test(m[2]) ? k * 4 : k;
    return weeks > 0 && weeks <= 52 ? { weeks } : null;
  }
  return null;
}

export function pauseUntil(length, startWeek) {
  if (!length) return null;
  if (length.untilWeek) {
    return length.untilWeek > startWeek && /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/.test(length.untilWeek) ? length.untilWeek : null;
  }
  return addWeeks(startWeek, length.weeks);
}

/** New delivery address: structured ticket data first, else the text after "to" / ":" . */
export function parseAddress(ticket) {
  const r = ticket.raw ?? {};
  const structured = r.new_address ?? r.address;
  if (typeof structured === "string" && structured.trim().length >= 6) return structured.trim();
  const text = String(ticket.text ?? "").replace(/\s+/g, " ");
  const m = text.match(/(?:new address|address)\s*(?:is|:|-|to)\s*:?\s*([^.!?]*\d[^.!?]*)/i)
    ?? text.match(/\b(?:deliver(?:ed)?|send|ship)\s+(?:it |them |my box |the box |everything )?to\s+([^.!?]*\d[^.!?]*)/i)
    ?? text.match(/\b(?:moved|moving)\s+to\s+([^.!?]*\d[^.!?]*)/i)
    ?? text.match(/\b(?:change|update)\b[^.!?:]*?\bto\s*:?\s*([^.!?]*\d[^.!?]*)/i);
  const a = m?.[1]?.trim().replace(/\s+(please|thanks|thank you)$/i, "");
  return a && a.length >= 6 ? a : null;
}

const asList = (v) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,;]/) : null);
const stem = (w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
export const allergenSet = (v) => {
  const l = asList(v);
  return l ? new Set(l.map((x) => normalise(typeof x === "object" && x ? x.name ?? x.id : x)).filter(Boolean).map((x) => x.split(" ").map(stem).join(" "))) : null;
};

const mealName = (m) => (typeof m === "string" ? m : m?.name ?? m?.title ?? m?.id ?? null);

/** All meal records visible in the subscription / order data. */
export function mealCatalog(...sources) {
  const out = [];
  for (const s of sources) {
    for (const key of ["meals", "menu", "available_meals", "items", "lines", "line_items", "next_box", "box"]) {
      const v = s?.[key];
      for (const m of Array.isArray(v) ? v : []) if (mealName(m)) out.push(typeof m === "string" ? { name: m } : m);
    }
  }
  return out;
}

export const nameOf = mealName;
export const matchesText = (meal, text) => {
  const n = normalise(mealName(meal));
  return n.length >= 3 && (` ${text} `).includes(` ${n} `);
};

/** The meal a customer wants in a swap: what follows for/to/with/into, else the one before "instead of". */
export function swapTarget(text, catalog) {
  const n = normalise(text);
  const before = n.match(/(.+?)\s+instead of\b/)?.[1];
  const segs = before ? [before.replace(/^.*\b(?:want|have|get|like|prefer)\s+/, "")] : n.split(/\b(?:for|to|with|into)\b/).slice(1).reverse();
  for (const seg of segs) {
    if (!seg) continue;
    const hits = catalog.filter((m) => matchesText(m, seg));
    const names = new Set(hits.map((m) => normalise(mealName(m))));
    if (names.size === 1) return hits[0];
    if (names.size > 1) return "ambiguous";
  }
  return null;
}

export { isoWeek };
