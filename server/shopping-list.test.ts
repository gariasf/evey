import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { type ShoppingLine, shoppingList } from "./shopping-list.ts";
import { openLiveOrFixtureStore, type Store } from "./store.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-shopping-list-"));
after(() => rmSync(temporaryDirectory, { recursive: true }));

const saturday = "2026-12-05";
const saturdayMorning = new Date(`${saturday}T10:00:00`);

let storeCount = 0;
function fixtureStorePath() {
  storeCount++;
  return join(temporaryDirectory, `${storeCount}.sqlite`);
}

function fixtureStore() {
  return openLiveOrFixtureStore(undefined, fixtureStorePath());
}

function markOptional(store: Store, recipeId: string, ...lineIds: string[]) {
  const recipe = store.recipe(recipeId) ?? assert.fail(recipeId);
  const ingredients = recipe.source.ingredients.map((line) =>
    lineIds.includes(line.id) ? { ...line, optional: true } : line,
  );
  const marked = { ...recipe, source: { ...recipe.source, ingredients } };
  assert.deepEqual(store.importRecipe(marked), []);
}

const lineText = ({ ingredient, amounts }: ShoppingLine) =>
  amounts ? `${ingredient.name}: ${amounts}` : ingredient.name;

function amountsOf(store: Store, ingredientKey: string) {
  return shoppingList(store, saturdayMorning)
    .flatMap(({ toBuy, onHand }) => [...toBuy, ...onHand])
    .filter(({ ingredient }) => ingredient.key === ingredientKey)
    .map(({ amounts }) => amounts);
}

function listed(store: Store) {
  return shoppingList(store, saturdayMorning).map(({ shop, toBuy, onHand }) => ({
    shop: shop.name,
    toBuy: toBuy.map(lineText),
    onHand: onHand.map(lineText),
  }));
}

test("each planned ingredient is listed once, under its shop and in name order, with its amounts summed across the recipes at their multipliers", () => {
  const store = fixtureStore();
  store.planRecipe("fixture-chicken-cabbage-pancake", saturdayMorning, 2);
  store.planRecipe("fixture-chicken-vegetable-curry", saturdayMorning, 1);
  assert.deepEqual(listed(store), [
    {
      shop: "supermarket",
      toBuy: [
        "bay leaf: 2 leaf",
        "butter: 10 g",
        "chicken stock granules: 1 tsp",
        "dark chocolate, 70% cocoa: 10 g",
        "egg: 4",
        "frozen peas: 80 g",
        "garam masala: ½ tsp",
        "honey: 1 tsp",
        "ketchup: 1 tbsp",
        "neutral oil: 3 tbsp",
        "plain flour: 200 g",
        "Worcestershire sauce: 1 tsp",
      ],
      onHand: [],
    },
    {
      shop: "market",
      toBuy: [
        "cabbage: 400 g",
        "carrot: 1",
        "chestnut mushrooms: 150 g",
        "chicken thigh: 600 g",
        "garlic: 2 clove",
        "ginger: 1 knob",
        "onion: 2",
        "potato: 2",
      ],
      onHand: [],
    },
    {
      shop: "asian-grocer",
      toBuy: [
        "curry roux: 4 cube",
        "fukujinzuke, pickled vegetable relish: 2 tbsp",
        "mayonnaise",
        "okonomi sauce: 4 tbsp",
        "soy sauce: 1 tsp",
      ],
      onHand: [],
    },
  ]);
  store.close();
});

test("an ingredient measured in two units across the plan shows both, joined by +", () => {
  const store = fixtureStore();
  store.planRecipe("fixture-ginger-pork-bowl", saturdayMorning, 3);
  store.planRecipe("fixture-chicken-vegetable-curry", saturdayMorning, 1);
  assert.deepEqual(amountsOf(store, "soy-sauce"), ["6 tbsp + 1 tsp"]);
  assert.deepEqual(amountsOf(store, "ginger"), ["4 knob"]);
  store.close();
});

test("a fixed line counts once per recipe, whatever the multiplier", () => {
  const store = fixtureStore();
  store.planRecipe("fixture-plain-rice", saturdayMorning, 3);
  assert.deepEqual(amountsOf(store, "kombu"), ["1 piece"]);
  store.close();
});

test("a unit with a bought-grams factor is summed in grams", () => {
  const store = fixtureStore();
  store.planRecipe("fixture-plain-rice", saturdayMorning, 3);
  assert.deepEqual(amountsOf(store, "rice"), ["745 g"], "747 g to the nearest 5");
  store.close();
});

test("an ingredient whose lines give no quantity is listed with no amount", () => {
  const store = fixtureStore();
  store.planRecipe("fixture-ginger-pork-bowl", saturdayMorning, 2);
  assert.deepEqual(amountsOf(store, "salt"), [undefined]);
  store.close();
});

test("an ingredient the pantry holds is in its shop's on-hand lines, and the rest are to buy", () => {
  const store = fixtureStore();
  store.planRecipe("fixture-ginger-pork-bowl", saturdayMorning, 1);
  store.putOnHand("soy-sauce", saturdayMorning);
  store.putOnHand("ginger", saturdayMorning);
  assert.deepEqual(listed(store), [
    { shop: "supermarket", toBuy: ["neutral oil: 1 tsp", "salt"], onHand: [] },
    { shop: "market", toBuy: ["pork shoulder: 250 g"], onHand: ["ginger: 1 knob"] },
    { shop: "asian-grocer", toBuy: ["mirin: 2 tbsp"], onHand: ["soy sauce: 2 tbsp"] },
  ]);
  store.close();
});

test("a flagged-out staple is to buy, with an amount only when a planned recipe needs it", () => {
  const store = fixtureStore();
  store.putOnHand("soy-sauce", saturdayMorning);
  store.takeOut("soy-sauce", saturdayMorning);
  assert.deepEqual(listed(store), [{ shop: "asian-grocer", toBuy: ["soy sauce"], onHand: [] }]);
  store.planRecipe("fixture-ginger-pork-bowl", saturdayMorning, 1);
  assert.deepEqual(listed(store).at(-1), {
    shop: "asian-grocer",
    toBuy: ["mirin: 2 tbsp", "soy sauce: 2 tbsp"],
    onHand: [],
  });
  store.close();
});

test("an ingredient is optional while no planned recipe needs it and it isn't flagged out", () => {
  const store = fixtureStore();
  markOptional(store, "fixture-cucumber-pickle", "cucumber", "salt");
  markOptional(store, "fixture-chicken-cabbage-pancake", "mayonnaise");
  const optionalKeys = () =>
    shoppingList(store, saturdayMorning)
      .flatMap(({ toBuy, onHand }) => [...toBuy, ...onHand])
      .filter(({ optional }) => optional)
      .map(({ ingredient }) => ingredient.key)
      .sort();
  store.planRecipe("fixture-cucumber-pickle", saturdayMorning, 1);
  store.planRecipe("fixture-chicken-cabbage-pancake", saturdayMorning, 1);
  assert.deepEqual(optionalKeys(), ["cucumber", "mayonnaise", "salt"]);
  store.planRecipe("fixture-ginger-pork-bowl", saturdayMorning, 1);
  assert.deepEqual(optionalKeys(), ["cucumber", "mayonnaise"], "the pork bowl needs salt");
  store.takeOut("mayonnaise", saturdayMorning);
  assert.deepEqual(optionalKeys(), ["cucumber"], "mayonnaise is flagged out");
  store.close();
});

test("a quantity with no unit is summed with the ingredient's pieces", () => {
  const store = fixtureStore();
  const pancake = store.recipe("fixture-chicken-cabbage-pancake") ?? assert.fail("no pancake");
  const withUnitlessEggs = structuredClone(pancake);
  withUnitlessEggs.id = "fixture-pancake-with-unitless-eggs";
  for (const line of withUnitlessEggs.source.ingredients) {
    if (line.ingredientKey === "egg") line.unit = undefined;
  }
  assert.deepEqual(store.importRecipe(withUnitlessEggs), []);
  store.planRecipe(pancake.id, saturdayMorning, 1);
  store.planRecipe(withUnitlessEggs.id, saturdayMorning, 1);
  assert.deepEqual(amountsOf(store, "egg"), ["4"]);
  store.close();
});

test("an ingredient with no shop and a sub-recipe line's dish are never listed", () => {
  const store = fixtureStore();
  store.putIngredient({
    key: "cooked-rice",
    name: "cooked rice",
    owner: { shop: "supermarket", staple: false },
  });
  store.planRecipe("fixture-ginger-pork-bowl", saturdayMorning, 1);
  store.planRecipe("fixture-plain-rice", saturdayMorning, 1);
  assert.deepEqual(amountsOf(store, "water"), []);
  assert.deepEqual(amountsOf(store, "cooked-rice"), []);
  store.close();
});

test("shops come in the owner's order", () => {
  const storePath = fixtureStorePath();
  const store = openLiveOrFixtureStore(undefined, storePath);
  store.planRecipe("fixture-ginger-pork-bowl", saturdayMorning, 1);
  execFileSync("sqlite3", [
    storePath,
    `UPDATE shops SET position = 1 WHERE id = 'market';
    UPDATE shops SET position = 2 WHERE id = 'asian-grocer';
    UPDATE shops SET position = 3 WHERE id = 'supermarket';`,
  ]);
  assert.deepEqual(
    listed(store).map(({ shop }) => shop),
    ["market", "asian-grocer", "supermarket"],
  );
  store.close();
});

test("an empty plan with nothing flagged out gives an empty list", () => {
  const store = fixtureStore();
  assert.deepEqual(listed(store), []);
  store.close();
});
