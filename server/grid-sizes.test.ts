import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { gridSizesReport } from "./grid-sizes.ts";
import { createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore, type Store } from "./store.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-grid-sizes-"));
const store = openLiveOrFixtureStore(undefined, join(temporaryDirectory, "fixture.sqlite"));
const renderer = createRenderer();
after(async () => {
  await renderer.close();
  store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

test("the grid sizes report prints each recipe's id and session start grid size, then how many fit at 3.1 mm or larger", async () => {
  const [count, ...rows] = (await gridSizesReport(store, renderer)).split("\n").reverse();
  const sizePxById = Object.fromEntries(
    rows.map((row) => {
      const [, id, sizePx] = row.match(/^(\S+) +(\d+) px +\d\.\d mm$/) ?? [];
      assert.ok(id, `"${row}" is a recipe id and a size`);
      return [id, Number(sizePx)];
    }),
  );
  assert.deepEqual(Object.keys(sizePxById).sort(), [
    "fixture-chicken-cabbage-pancake",
    "fixture-chicken-vegetable-curry",
    "fixture-cucumber-pickle",
    "fixture-ginger-pork-bowl",
    "fixture-miso-soup",
    "fixture-plain-rice",
  ]);
  assert.ok(sizePxById["fixture-chicken-vegetable-curry"] < 15, "the curry opens on its list");
  assert.ok(sizePxById["fixture-plain-rice"] >= 15, "the rice opens on its grid");
  assert.equal(count, "×1: 5 of 6 fit at 3.1 mm (15 px) or larger; of the 1 on the list, 0 clip");
});

function pancakeGridPx(report: string) {
  return Number(report.match(/^fixture-chicken-cabbage-pancake +(\d+) px/m)?.[1]);
}

test("at ×6 the report measures session start with its scaled amounts: a pancake with a wide ingredient has a smaller grid than at ×1, and no fixture list clips", async () => {
  const pancake = store.recipe("fixture-chicken-cabbage-pancake");
  assert.ok(pancake);
  const ingredients = pancake.source.ingredients.map((line) =>
    line.id === "chicken" ? { ...line, quantity: 9 } : line,
  );
  const widePancake = { ...pancake, source: { ...pancake.source, ingredients } };
  const wideStore: Store = {
    ...store,
    recipes: () => [widePancake],
    ingredient: (key) =>
      key === "chicken-thigh"
        ? { key, name: "chicken thigh, skinned and boned" }
        : store.ingredient(key),
  };
  assert.ok(
    pancakeGridPx(await gridSizesReport(wideStore, renderer, 6)) <
      pancakeGridPx(await gridSizesReport(wideStore, renderer)),
  );
  const report = await gridSizesReport(store, renderer, 6);
  assert.match(report.split("\n").at(-1) ?? "", /^×6: .*; of the 1 on the list, 0 clip$/);
});

test("a list too long for session start at the smallest size is counted as clipping", async () => {
  const curry = store.recipe("fixture-chicken-vegetable-curry");
  assert.ok(curry);
  const { ingredients } = curry.source;
  const longCurry = {
    ...curry,
    source: { ...curry.source, ingredients: [...ingredients, ...ingredients] },
  };
  const report = await gridSizesReport({ ...store, recipes: () => [longCurry] }, renderer);
  assert.equal(
    report.split("\n").at(-1),
    "×1: 0 of 1 fit at 3.1 mm (15 px) or larger; of the 1 on the list, 1 clip",
  );
});
