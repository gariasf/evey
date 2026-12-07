import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { addDays, dayOf, homeLine } from "./leftovers.ts";
import { openLiveOrFixtureStore, type Store } from "./store.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-leftovers-"));
after(() => rmSync(temporaryDirectory, { recursive: true }));

const sunday = new Date("2026-12-06T12:00:00Z");
const daysAfterSunday = (days: number) => new Date(sunday.getTime() + days * 24 * 60 * 60 * 1000);

let storeCount = 0;
function fixtureStore() {
  storeCount++;
  return openLiveOrFixtureStore(undefined, join(temporaryDirectory, `${storeCount}.sqlite`));
}

function cook(store: Store, recipeId: string, at: Date) {
  assert.equal(store.setPlan(recipeId, at), true);
  store.saveSession({ recipeId, stepsDone: [] });
  return store.endSession(at);
}

test("a day is the clock's local date, and adding days crosses months and years", () => {
  assert.equal(dayOf(sunday), "2026-12-06");
  assert.equal(addDays("2026-12-06", 4), "2026-12-10");
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
  assert.equal(addDays("2027-02-27", 2), "2027-03-01");
});

test("ending a session makes one leftover eaten by the day cooked plus the keep time", () => {
  const store = fixtureStore();
  const leftover = cook(store, "fixture-chicken-vegetable-curry", sunday);
  assert.deepEqual(store.leftovers(), [leftover]);
  assert.equal(leftover?.dish, "Chikin yasai karē");
  assert.equal(leftover?.cookedOn, "2026-12-06");
  assert.equal(leftover?.eatBy, "2026-12-10");
  assert.equal(store.session(), undefined);
  assert.equal(store.plan(), undefined);
  store.close();
});

test("a recipe with no keep time is eaten by the day cooked plus the store's 3 days", () => {
  const store = fixtureStore();
  const leftover = cook(store, "fixture-chicken-cabbage-pancake", sunday);
  assert.equal(leftover?.eatBy, "2026-12-09");
  store.close();
});

test("ending with no session makes no leftover", () => {
  const store = fixtureStore();
  assert.equal(store.endSession(sunday), undefined);
  assert.deepEqual(store.leftovers(), []);
  store.close();
});

test("ADR 0007's Thursday: a curry cooked Sunday with a 4-day keep time says eat today", () => {
  const store = fixtureStore();
  const leftover = cook(store, "fixture-chicken-vegetable-curry", sunday);
  assert.ok(leftover);
  assert.equal(homeLine(leftover, dayOf(daysAfterSunday(3))), "cooked Sun · eat by Thu");
  assert.equal(
    homeLine(leftover, dayOf(daysAfterSunday(4))),
    "cooked Sun · eat by Thu · eat today",
  );
  store.close();
});

test("a leftover is kept on its eat-by date and gone the day after, kept as aged out", () => {
  const store = fixtureStore();
  const leftover = cook(store, "fixture-plain-rice", sunday);
  assert.ok(leftover);
  store.ageOutLeftovers(dayOf(daysAfterSunday(1)));
  assert.deepEqual(store.leftovers(), [leftover]);
  store.ageOutLeftovers(dayOf(daysAfterSunday(2)));
  assert.deepEqual(store.leftovers(), []);
  assert.deepEqual(store.endedLeftovers(), [
    { ...leftover, ended: { on: "2026-12-08", reason: "aged out" } },
  ]);
  store.close();
});

test("aging out late still dates the end the day after the eat-by date", () => {
  const store = fixtureStore();
  const leftover = cook(store, "fixture-plain-rice", sunday);
  store.ageOutLeftovers(dayOf(daysAfterSunday(30)));
  assert.deepEqual(store.endedLeftovers(), [
    { ...leftover, ended: { on: "2026-12-08", reason: "aged out" } },
  ]);
  store.close();
});

test("open leftovers come soonest eat-by first", () => {
  const store = fixtureStore();
  const curry = cook(store, "fixture-chicken-vegetable-curry", sunday);
  const rice = cook(store, "fixture-plain-rice", sunday);
  const pancake = cook(store, "fixture-chicken-cabbage-pancake", sunday);
  assert.deepEqual(store.leftovers(), [rice, pancake, curry]);
  store.close();
});

test("the fallback keep time is a default in the store", () => {
  const store = fixtureStore();
  assert.equal(store.fallbackKeepDays(), 3);
  store.close();
});
