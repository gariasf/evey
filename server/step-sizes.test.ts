import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Step } from "./recipe.ts";
import { createRenderer } from "./renderer.ts";
import { stepSizesReport, unfitSteps } from "./step-sizes.ts";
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
    "39 px: 21",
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
    "39 px: 25",
    "26 px: 1",
    "20 px: 1",
    "under 18 px: 1",
  ]);
});

async function unfitAmong(steps: Omit<Step, "inputs">[]) {
  const rice = store.recipe("fixture-plain-rice");
  assert.ok(rice);
  const source = {
    ...rice.source,
    ingredients: [],
    steps: steps.map((step) => ({ ...step, inputs: [] })),
    displayOrder: steps.map(({ id }) => id),
  };
  const lookups = { ingredientByKey: store.ingredient, vocabulary: [] };
  return unfitSteps({ ...rice, source }, lookups, renderer);
}
const walkAway = { minutes: 5, attention: "walk-away" } as const;

test("a step that fits until an earlier step's timer is done is unfit", async () => {
  const long = { id: "long", text: "stir ".repeat(290) };
  assert.deepEqual(await unfitAmong([{ id: "rest", text: "Rest" }, long]), []);
  assert.deepEqual(await unfitAmong([{ id: "rest", text: "Rest", timer: walkAway }, long]), [
    "long",
  ]);
});

test("a step that fits until its own timer from an earlier round is done is unfit", async () => {
  const long = { id: "long", text: "stir ".repeat(200), timer: walkAway };
  assert.deepEqual(await unfitAmong([long]), []);
  assert.deepEqual(await unfitAmong([{ ...long, roundCapacity: 1 }]), ["long"]);
});
