import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createRenderer } from "./renderer.ts";
import { stepSizesReport } from "./step-sizes.ts";
import { openLiveOrFixtureStore } from "./store.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-step-sizes-"));
const store = openLiveOrFixtureStore(undefined, join(temporaryDirectory, "fixture.sqlite"));
const renderer = createRenderer();
after(async () => {
  await renderer.close();
  store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

test("the step sizes report prints the worst step and how many steps settled at each size", async () => {
  assert.deepEqual((await stepSizesReport(store, renderer)).split("\n"), [
    "fixture-chicken-vegetable-curry  brown   20 px",
    "fixture-chicken-vegetable-curry  season  26 px",
    "worst: fixture-chicken-vegetable-curry brown 20 px",
    "39 px: 17",
    "26 px: 1",
    "20 px: 1",
  ]);
});

test("a step that doesn't fit at the smallest type is reported, and the steps after it are still measured", async () => {
  const pancake = store.recipe("fixture-chicken-cabbage-pancake");
  assert.ok(pancake);
  const [batter, ...laterSteps] = pancake.source.steps;
  const overflowing = {
    ...pancake,
    id: "fixture-overflowing-step",
    source: {
      ...pancake.source,
      steps: [
        { ...batter, text: "Whisk the flour, egg and water into a smooth batter ".repeat(30) },
        ...laterSteps,
      ],
    },
  };
  assert.deepEqual(store.importRecipe(overflowing), []);
  const lines = (await stepSizesReport(store, renderer)).split("\n");
  assert.ok(lines.includes("fixture-overflowing-step         batter  under 18 px"));
  assert.deepEqual(lines.slice(-5), [
    "worst: fixture-overflowing-step batter under 18 px",
    "39 px: 21",
    "26 px: 1",
    "20 px: 1",
    "under 18 px: 1",
  ]);
});
