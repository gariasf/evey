import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { openLiveOrFixtureStore } from "./store.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-pantry-"));
after(() => rmSync(temporaryDirectory, { recursive: true }));

const saturday = "2026-12-05";
const saturdayMorning = new Date(`${saturday}T10:00:00`);

let storeCount = 0;
function fixtureStore() {
  storeCount++;
  return openLiveOrFixtureStore(undefined, join(temporaryDirectory, `${storeCount}.sqlite`));
}

test("in a new store nothing is on hand except an ingredient with no shop", () => {
  const store = fixtureStore();
  assert.equal(store.onHand("soy-sauce", saturday), false, "a staple");
  assert.equal(store.onHand("cabbage", saturday), false, "a fresh ingredient");
  assert.equal(store.onHand("water", saturday), true, "no shop");
  assert.deepEqual(store.flaggedOut(), []);
  store.close();
});

test("a fresh ingredient put on hand on a Saturday is on hand through Thursday and gone on Friday", () => {
  const store = fixtureStore();
  store.putOnHand("cabbage", saturdayMorning);
  assert.equal(store.onHand("cabbage", "2026-12-04"), false, "the day before");
  assert.equal(store.onHand("cabbage", saturday), true);
  assert.equal(store.onHand("cabbage", "2026-12-10"), true, "Thursday");
  assert.equal(store.onHand("cabbage", "2026-12-11"), false, "Friday");
  store.close();
});

test("a fresh ingredient with a shelf life of its own of 14 days is on hand through the fourteenth day", () => {
  const store = fixtureStore();
  store.putOnHand("egg", saturdayMorning);
  assert.equal(store.onHand("egg", "2026-12-19"), true);
  assert.equal(store.onHand("egg", "2026-12-20"), false);
  store.close();
});

test("the fresh shelf life is a default in the store", () => {
  const storePath = join(temporaryDirectory, "shelf-life.sqlite");
  const store = openLiveOrFixtureStore(undefined, storePath);
  execFileSync("sqlite3", [
    storePath,
    "UPDATE defaults SET value = 2 WHERE name = 'fresh shelf life days' AND value = 5",
  ]);
  store.putOnHand("cabbage", saturdayMorning);
  assert.equal(store.onHand("cabbage", "2026-12-07"), true);
  assert.equal(store.onHand("cabbage", "2026-12-08"), false);
  store.close();
});

test("a staple put on hand is still on hand a year later", () => {
  const store = fixtureStore();
  store.putOnHand("soy-sauce", saturdayMorning);
  assert.equal(store.onHand("soy-sauce", "2027-12-05"), true);
  assert.deepEqual(store.flaggedOut(), []);
  store.close();
});

test("a staple taken out is flagged out, and stays so until it is put on hand again", () => {
  const store = fixtureStore();
  store.putOnHand("soy-sauce", saturdayMorning);
  store.takeOut("soy-sauce", saturdayMorning);
  assert.equal(store.onHand("soy-sauce", saturday), false);
  assert.deepEqual(store.flaggedOut(), ["soy-sauce"]);
  assert.equal(store.onHand("soy-sauce", "2027-12-05"), false);
  assert.deepEqual(store.flaggedOut(), ["soy-sauce"]);
  store.putOnHand("soy-sauce", new Date("2027-12-05T10:00:00"));
  assert.equal(store.onHand("soy-sauce", "2027-12-05"), true);
  assert.deepEqual(store.flaggedOut(), []);
  store.close();
});

test("a fresh ingredient taken out is not on hand, and nothing is flagged", () => {
  const store = fixtureStore();
  store.putOnHand("cabbage", saturdayMorning);
  store.takeOut("cabbage", saturdayMorning);
  assert.equal(store.onHand("cabbage", saturday), false);
  assert.deepEqual(store.flaggedOut(), []);
  store.close();
});

test("a staple with no shop taken out stays on hand, and nothing is flagged", () => {
  const store = fixtureStore();
  store.putIngredient({ key: "tap-water", name: "tap water", owner: { staple: true } });
  store.takeOut("tap-water", saturdayMorning);
  assert.equal(store.onHand("tap-water", saturday), true);
  assert.deepEqual(store.flaggedOut(), []);
  store.close();
});

test("a flagged-out staple turned into a fresh ingredient is no longer flagged", () => {
  const store = fixtureStore();
  const soySauce = store.ingredient("soy-sauce") ?? assert.fail("no soy sauce");
  store.takeOut("soy-sauce", saturdayMorning);
  assert.deepEqual(store.flaggedOut(), ["soy-sauce"]);
  store.putIngredient({ ...soySauce, owner: { ...soySauce.owner, staple: false } });
  assert.equal(store.onHand("soy-sauce", saturday), false);
  assert.deepEqual(store.flaggedOut(), []);
  store.close();
});
