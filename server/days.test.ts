import assert from "node:assert/strict";
import { test } from "node:test";
import { dayOf } from "./days.ts";

test("a day is the clock's local date", () => {
  assert.equal(dayOf(new Date("2026-12-06T12:00:00Z")), "2026-12-06");
});
