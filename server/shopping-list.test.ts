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

const lineText = ({ shelfName, amounts }: ShoppingLine) =>
  amounts ? `${shelfName}: ${amounts}` : shelfName;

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

test("each planned ingredient is listed once, under its shop and by shelf name, with its amounts summed across the recipes at their multipliers", () => {
  const store = fixtureStore();
  store.planRecipe("fixture-chicken-cabbage-pancake", saturdayMorning, 2);
  store.planRecipe("fixture-chicken-vegetable-curry", saturdayMorning, 1);
  assert.deepEqual(listed(store), [
    {
      shop: "supermarket",
      toBuy: [
        "Butter, salted: 10 g",
        "Cooking chocolate: 10 g",
        "Dried bay leaves: 2 leaf",
        "Eggs, free range: 4",
        "Garam masala: ½ tsp",
        "Garden peas: 80 g",
        "Plain flour: 200 g",
        "Runny honey: 1 tsp",
        "Stock granules: 1 tsp",
        "Sunflower oil: 3 tbsp",
        "Tomato ketchup: 1 tbsp",
        "Worcestershire sauce: 1 tsp",
      ],
      onHand: [],
    },
    {
      shop: "market",
      toBuy: [
        "Brown onions: 2",
        "Carrots, loose: 1",
        "Chestnut mushrooms: 150 g",
        "Garlic bulbs: 2 clove",
        "Pointed cabbage: 400 g",
        "Root ginger: 1 knob",
        "Thigh fillets: 600 g",
        "Waxy potatoes: 2",
      ],
      onHand: [],
    },
    {
      shop: "asian-grocer",
      toBuy: [
        "Curry blocks: 4 cube",
        "Curry relish: 2 tbsp",
        "Pancake sauce: 4 tbsp",
        "Soy sauce: 1 tsp",
        "Squeeze mayo",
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
    { shop: "supermarket", toBuy: ["Fine sea salt", "Sunflower oil: 1 tsp"], onHand: [] },
    { shop: "market", toBuy: ["Shoulder, sliced: 250 g"], onHand: ["Root ginger: 1 knob"] },
    { shop: "asian-grocer", toBuy: ["Rice seasoning: 2 tbsp"], onHand: ["Soy sauce: 2 tbsp"] },
  ]);
  store.close();
});

test("a flagged-out staple is to buy, with an amount only when a planned recipe needs it", () => {
  const store = fixtureStore();
  store.putOnHand("soy-sauce", saturdayMorning);
  store.takeOut("soy-sauce", saturdayMorning);
  assert.deepEqual(listed(store), [{ shop: "asian-grocer", toBuy: ["Soy sauce"], onHand: [] }]);
  store.planRecipe("fixture-ginger-pork-bowl", saturdayMorning, 1);
  assert.deepEqual(listed(store).at(-1), {
    shop: "asian-grocer",
    toBuy: ["Rice seasoning: 2 tbsp", "Soy sauce: 2 tbsp"],
    onHand: [],
  });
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
    owner: { shelfName: "Microwave rice", shop: "supermarket", staple: false },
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
