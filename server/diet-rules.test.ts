import assert from "node:assert/strict";
import { test } from "node:test";
import { dietBreaches, startingExcludedFoods } from "./diet-rules.ts";
import type { RecipeDocument } from "./recipe.ts";

function foodsFoundIn(text: string, excludedFoods: readonly string[]) {
  const source = { ingredients: [], steps: [{ id: "only", text, inputs: [] }] };
  const document = { source } as unknown as RecipeDocument;
  return dietBreaches(document, [...excludedFoods], () => undefined).map(({ where }) => where);
}

for (const [text, foods] of [
  ["Stir in the oyster sauce", ["oyster"]],
  ["Fry the oyster mushrooms, then the oysters", ["oyster"]],
  ["Shred the crab sticks", ["crab", "crabstick"]],
  ["Fry the crab-cakes", ["crab", "crabcake"]],
  ["Sear the scallops", ["scallop"]],
  ["Thaw the mixed seafood", ["seafood"]],
  ["Pour in the shell-fish stock", ["shellfish"]],
  ["Add the PRAWNS and mussels", ["mussel", "prawn"]],
  ["Slice the king oyster mushrooms", []],
  ["Tear the oyster-mushrooms", []],
  ["Add the vegetarian oyster sauce", []],
  ["Core the crab apples", []],
  ["Layer the scalloped potatoes", []],
  ["Clamp the lid down", []],
] as const) {
  test(`"${text}" names ${foods.join(" and ") || "no starting excluded food"}`, () => {
    assert.deepEqual(
      foodsFoundIn(text, startingExcludedFoods),
      foods.map((food) => `${food} in step only`),
    );
  });
}

for (const [food, text, isNamed] of [
  ["peanuts", "Stir in the peanut butter", true],
  ["prawns", "Peel the raw prawn", true],
  ["cherry", "Stone the cherries", true],
  ["potato", "Boil the potatoes", true],
  ["cookies", "Crush a cookie", true],
  ["octopus", "Slice the octopuses", true],
  ["blue cheese", "Crumble in the blue-cheese", true],
  ["blue-cheese", "Crumble in the blue cheeses", true],
  ["cream", "Keep creaming the butter", false],
  ["squash", "Add the squashed garlic", false],
  ["ham", "Shape the hamburgers", false],
  ["constructor", "Fry the egg", false],
] as const) {
  test(`excluding "${food}" ${isNamed ? "finds it" : "finds nothing"} in "${text}"`, () => {
    assert.equal(foodsFoundIn(text, [food]).length > 0, isNamed);
  });
}
