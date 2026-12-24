import assert from "node:assert/strict";
import { test } from "node:test";
import { dietBreaches, startingExcludedFoods } from "./diet-rules.ts";
import type { RecipeDocument } from "./recipe.ts";

function foodsFoundIn(text: string) {
  const source = { ingredients: [], steps: [{ id: "only", text, inputs: [] }] };
  const document = { source } as unknown as RecipeDocument;
  return dietBreaches(document, startingExcludedFoods, () => undefined).map(({ where }) => where);
}

for (const [text, foods] of [
  ["Stir in the oyster sauce", ["oyster"]],
  ["Slice the king oyster mushrooms", []],
  ["Fry the oyster mushrooms, then the oysters", ["oyster"]],
  ["Core the crab apples", []],
  ["Shred the crab sticks", ["crab"]],
  ["Layer the scalloped potatoes", []],
  ["Sear the scallops", ["scallop"]],
  ["Add the prawns and mussels", ["mussel", "prawn"]],
  ["Clamp the lid down", []],
] as const) {
  test(`"${text}" names ${foods.join(" and ") || "no excluded food"}`, () => {
    assert.deepEqual(
      foodsFoundIn(text),
      foods.map((food) => `${food} in step only`),
    );
  });
}
