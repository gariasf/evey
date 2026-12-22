import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, dayOf } from "./days.ts";

test("a day is the clock's local date, and adding days crosses months and years", () => {
  assert.equal(dayOf(new Date("2026-12-06T12:00:00Z")), "2026-12-06");
  assert.equal(addDays("2026-12-06", 4), "2026-12-10");
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
  assert.equal(addDays("2027-02-27", 2), "2027-03-01");
});
