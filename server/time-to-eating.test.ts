import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { openLiveOrFixtureStore } from "./store.ts";
import { timeToEatingReport } from "./time-to-eating.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-time-to-eating-"));
const store = openLiveOrFixtureStore(undefined, join(temporaryDirectory, "fixture.sqlite"));
after(() => {
  store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

test("the time to eating report counts the recipes each chip lists, and none of the fixtures' hands-on timers exceed their hands-on minutes", () => {
  assert.deepEqual(timeToEatingReport(store).split("\n"), [
    "20 min: 2",
    "30 min: 2",
    "45 min: 3",
    "60 min: 4",
    "Any: 4",
    "hands-on timers exceed hands-on minutes: 0 of 4",
  ]);
});

test("a recipe whose hands-on timers, at their upper ends, add up to more than its hands-on minutes is counted", () => {
  const pork = store.recipe("fixture-ginger-pork-bowl") ?? assert.fail("no pork bowl");
  const withHandsOnMinutes = (handsOnMinutes: number) => ({
    ...store,
    recipes: () => [{ ...pork, additions: { ...pork.additions, handsOnMinutes } }],
  });
  assert.equal(
    timeToEatingReport(withHandsOnMinutes(5)).split("\n").at(-1),
    "hands-on timers exceed hands-on minutes: 0 of 1",
  );
  assert.equal(
    timeToEatingReport(withHandsOnMinutes(4)).split("\n").at(-1),
    "hands-on timers exceed hands-on minutes: 1 of 1",
  );
});
