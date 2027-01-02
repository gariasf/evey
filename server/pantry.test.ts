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
  assert.equal(store.onHand("soy-sauce"), false, "a staple");
  assert.equal(store.onHand("cabbage"), false, "a fresh ingredient");
  assert.equal(store.onHand("water"), true, "no shop");
  assert.deepEqual(store.flaggedOut(), []);
  store.close();
});

test("an ingredient put on hand, fresh or staple, is on hand and not flagged out", () => {
  const store = fixtureStore();
  for (const key of ["cabbage", "soy-sauce"]) {
    store.putOnHand(key, saturdayMorning);
    assert.equal(store.onHand(key), true, key);
  }
  assert.deepEqual(store.flaggedOut(), []);
  store.close();
});

test("a store from before fresh food stayed on hand opens with its old food on hand again, whatever shelf life it held", () => {
  const storePath = join(temporaryDirectory, "shelf-life.sqlite");
  openLiveOrFixtureStore(undefined, storePath).close();
  execFileSync("sqlite3", [
    storePath,
    `INSERT INTO defaults (name, value) VALUES ('fresh shelf life days', 5);
    UPDATE ingredients SET ingredient = json_set(ingredient, '$.owner.shelfLifeDays', 2) WHERE key = 'cabbage';
    INSERT INTO pantry (ingredient_key, put_on) VALUES ('cabbage', '2025-01-01'), ('carrot', '2025-01-01'), ('egg', NULL);`,
  ]);
  const store = openLiveOrFixtureStore(undefined, storePath);
  assert.deepEqual(
    ["cabbage", "carrot", "egg", "ginger"].map((key) => store.onHand(key)),
    [true, true, false, false],
  );
  assert.deepEqual(Object.keys(store.defaults()), ["plan age days"]);
  store.close();
});

test("a staple taken out is flagged out, and stays so until it is put on hand again", () => {
  const store = fixtureStore();
  store.putOnHand("soy-sauce", saturdayMorning);
  store.takeOut("soy-sauce", saturdayMorning);
  assert.equal(store.onHand("soy-sauce"), false);
  assert.deepEqual(store.flaggedOut(), ["soy-sauce"]);
  store.putOnHand("soy-sauce", new Date("2027-12-05T10:00:00"));
  assert.equal(store.onHand("soy-sauce"), true);
  assert.deepEqual(store.flaggedOut(), []);
  store.close();
});

test("a fresh ingredient taken out is not on hand, and nothing is flagged", () => {
  const store = fixtureStore();
  store.putOnHand("cabbage", saturdayMorning);
  store.takeOut("cabbage", saturdayMorning);
  assert.equal(store.onHand("cabbage"), false);
  assert.deepEqual(store.flaggedOut(), []);
  store.close();
});

test("a staple with no shop taken out stays on hand, and nothing is flagged", () => {
  const store = fixtureStore();
  store.putIngredient({ key: "tap-water", name: "tap water", owner: { staple: true } });
  store.takeOut("tap-water", saturdayMorning);
  assert.equal(store.onHand("tap-water"), true);
  assert.deepEqual(store.flaggedOut(), []);
  store.close();
});

test("a flagged-out staple turned into a fresh ingredient is no longer flagged", () => {
  const store = fixtureStore();
  const soySauce = store.ingredient("soy-sauce") ?? assert.fail("no soy sauce");
  store.takeOut("soy-sauce", saturdayMorning);
  assert.deepEqual(store.flaggedOut(), ["soy-sauce"]);
  store.putIngredient({ ...soySauce, owner: { ...soySauce.owner, staple: false } });
  assert.equal(store.onHand("soy-sauce"), false);
  assert.deepEqual(store.flaggedOut(), []);
  store.close();
});
