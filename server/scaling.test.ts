import assert from "node:assert/strict";
import { test } from "node:test";
import type { IngredientLine } from "./recipe.ts";
import { roundCount, scaledQuantity } from "./scaling.ts";

const line = (quantity: number | undefined, unit?: string, fixed?: boolean): IngredientLine => ({
  id: "line",
  ingredientKey: "ingredient",
  quantity,
  unit,
  fixed,
});

test("counts and spoons scale to halves and quarters", () => {
  assert.equal(scaledQuantity(line(0.75, "pc"), 2), "1½");
  assert.equal(scaledQuantity(line(0.25, "tsp"), 3), "¾");
  assert.equal(scaledQuantity(line(0.5, "tbsp"), 3), "1½");
  assert.equal(scaledQuantity(line(0.6, "tsp"), 2), "1¼");
  assert.equal(scaledQuantity(line(2, "clove"), 3), "6");
  assert.equal(scaledQuantity(line(0.1, "tsp"), 2), "¼");
});

test("grams and millilitres round to the nearest 5 above 50 and to the whole number below", () => {
  assert.equal(scaledQuantity(line(27, "g"), 3), "80");
  assert.equal(scaledQuantity(line(110, "ml"), 2), "220");
  assert.equal(scaledQuantity(line(21.5, "g"), 3), "65");
  assert.equal(scaledQuantity(line(12.4, "ml"), 2), "25");
  assert.equal(scaledQuantity(line(25, "g"), 2), "50");
  assert.equal(scaledQuantity(line(185, "mlraw"), 3), "555");
});

test("fixed lines and lines with no amount stay as written", () => {
  assert.equal(scaledQuantity(line(1, "piece", true), 4), "1");
  assert.equal(scaledQuantity(line(undefined), 4), undefined);
});

test("at ×1 every amount stays as written", () => {
  assert.equal(scaledQuantity(line(0.5, "tsp"), 1), "0.5");
  assert.equal(scaledQuantity(line(52, "g"), 1), "52");
});

test("a step runs in the multiplier over its round capacity rounds, rounded up", () => {
  assert.equal(roundCount({ roundCapacity: 1 }, 2), 2);
  assert.equal(roundCount({ roundCapacity: 2 }, 3), 2);
  assert.equal(roundCount({ roundCapacity: 2 }, 1), 1);
  assert.equal(roundCount({}, 6), 1);
});
