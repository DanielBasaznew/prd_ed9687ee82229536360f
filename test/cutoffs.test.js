import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCutoffs, targetBox, addWeeks, isoWeek } from "../src/cutoffs.js";
import { parsePauseLength, pauseUntil, parseAddress } from "../src/parse.js";

const table = { timezone: "Europe/Dublin", cutoffs: { tuesday: { day: "sunday", time: "18:00" }, thursday: { day: "tuesday", time: "18:00" }, saturday: { day: "thursday", time: "18:00" } } };
const c = parseCutoffs(table);
const TUE = 2, THU = 4, SAT = 6;
const at = (now, box) => targetBox(now, c, box);

const cases = [
  // [virtual_now (UTC), box day, week, movedToNextWeek]
  ["2026-12-18T10:00:00Z", TUE, "2026-W52", false],
  ["2026-12-20T17:59:00Z", TUE, "2026-W52", false],
  ["2026-12-20T18:00:00Z", TUE, "2026-W53", true], // exactly 18:00 falls to next week
  ["2026-12-20T18:01:00Z", TUE, "2026-W53", true],
  ["2026-12-22T10:00:00Z", TUE, "2026-W53", true],
  ["2026-12-22T17:59:00Z", THU, "2026-W52", false],
  ["2026-12-22T18:00:00Z", THU, "2026-W53", true],
  ["2026-12-24T17:59:00Z", SAT, "2026-W52", false],
  ["2026-12-24T18:00:00Z", SAT, "2026-W53", true],
  ["2026-12-24T18:00:00Z", THU, "2026-W53", true],
  // DST: Dublin is UTC+1 in summer, so 17:30 UTC is 18:30 local
  ["2026-06-21T16:59:00Z", TUE, "2026-W26", false],
  ["2026-06-21T17:00:00Z", TUE, "2026-W27", true],
  ["2026-06-21T17:30:00Z", TUE, "2026-W27", true],
];
for (const [now, box, week, moved] of cases) {
  test(`cutoff ${now} box ${box} -> ${week} moved=${moved}`, () => {
    const r = at(now, box);
    assert.equal(r.week, week);
    assert.equal(r.movedToNextWeek, moved);
  });
}

test("year end ISO weeks", () => {
  assert.equal(addWeeks("2026-W53", 1), "2027-W01");
  assert.equal(addWeeks("2026-W52", 2), "2027-W01");
  assert.equal(isoWeek(Date.UTC(2027, 0, 2)), "2026-W53");
});

test("cutoff table shapes are read, not hardcoded", () => {
  const arr = parseCutoffs({ timezone: "Europe/Dublin", cutoffs: [{ delivery_day: "Tue", cutoff_day: "Sat", cutoff_time: "12:00" }] });
  assert.deepEqual(arr.byBox[TUE], { box: TUE, day: 6, time: [12, 0] });
  const r = targetBox("2026-12-19T11:59:00Z", arr, TUE);
  assert.equal(r.movedToNextWeek, false);
  assert.equal(targetBox("2026-12-19T12:00:00Z", arr, TUE).movedToNextWeek, true);
  assert.equal(parseCutoffs({ tuesday: "Sunday 18:00" }).byBox[TUE].day, 0);
});

test("pause length phrasings", () => {
  assert.deepEqual(parsePauseLength("pause for 2 weeks"), { weeks: 2 });
  assert.deepEqual(parsePauseLength("a fortnight please"), { weeks: 2 });
  assert.deepEqual(parsePauseLength("away for one month"), { weeks: 4 });
  assert.equal(parsePauseLength("pause my boxes for a while"), null);
  assert.equal(pauseUntil({ weeks: 2 }, "2026-W52"), "2027-W01");
  assert.equal(pauseUntil({ untilWeek: "2027-W03" }, "2026-W52"), "2027-W03");
  assert.equal(pauseUntil({ untilWeek: "2026-W40" }, "2026-W52"), null);
});

test("address phrasings", () => {
  assert.equal(parseAddress({ text: "Please deliver to 12 Elm Road, Cork." }), "12 Elm Road, Cork");
  assert.equal(parseAddress({ text: "My new address is 5 Quay Street, Galway" }), "5 Quay Street, Galway");
  assert.equal(parseAddress({ text: "I've moved" }), null);
  assert.equal(parseAddress({ text: "x", raw: { new_address: "7 Hill Lane, Sligo" } }), "7 Hill Lane, Sligo");
});
