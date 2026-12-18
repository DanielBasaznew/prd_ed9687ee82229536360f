// Weekly packing report (FR-13, WF-5, O-3, S-3).
import { act } from "./gateway.js";

const KINDS = ["skip", "pause", "cancel", "swap"];

export function composeSummary(week, changes) {
  const count = (k) => changes.filter((c) => c.kind === k).length;
  const head = `Packing report ${week}: ${KINDS.map((k) => `${count(k)} ${k}${count(k) === 1 ? "" : "s"}`).join(", ")}.`;
  const lines = changes.filter((c) => KINDS.includes(c.kind)).map((c) => `${c.kind} ${c.ticket_id}${c.detail ? ` (${c.detail})` : ""}`);
  const addr = count("address");
  let text = head + (addr ? ` ${addr} address change${addr === 1 ? "" : "s"}.` : "") + (lines.length ? ` Details: ${lines.join("; ")}` : " No changes recorded.");
  if (text.length > 1990) text = text.slice(0, 1987) + "...";
  return text;
}

export async function handlePackingReport(store, { payload }) {
  const week = payload?.week;
  if (typeof week !== "string" || !/^\d{4}-W\d{2}$/.test(week)) {
    return { status: "rejected", summary: "schedule.packing_report needs payload.week as YYYY-Www (FR-13)." };
  }
  const filed = store.getReport(week);
  if (filed) return { status: "handled", summary: `Packing report for ${week} was already filed; nothing repeated (FR-13, AC-13).` };
  const summary = composeSummary(week, store.getChanges(week));
  await act(store, "kitchen_file_packing_report", { week, summary }, ["packing_report", week]);
  store.putReport(week, summary);
  return { status: "handled", summary: `Filed packing report for ${week} once (FR-13, WF-5, O-3, AC-13): ${summary}`.slice(0, 2000) };
}
