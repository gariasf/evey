import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { RecipeDocument, Step, Timer } from "./recipe.ts";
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
    "fixture-chicken-vegetable-curry  brown   19 px",
    "fixture-chicken-vegetable-curry  season  30 px",
    "worst: fixture-chicken-vegetable-curry brown 19 px",
    "39 px: 21",
    "30 px: 1",
    "19 px: 1",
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
    "30 px: 1",
    "19 px: 1",
    "under 18 px: 1",
  ]);
});

// The steps follow one another.
async function unfitAmong(
  steps: Omit<Step, "inputs">[],
  batchRating: RecipeDocument["additions"]["batchRating"] = "batch hero",
) {
  const rice = store.recipe("fixture-plain-rice");
  assert.ok(rice);
  const source = {
    ...rice.source,
    ingredients: [],
    steps: steps.map((step, index) => ({
      ...step,
      inputs: steps
        .slice(0, index)
        .slice(-1)
        .map(({ id }) => id),
    })),
    displayOrder: steps.map(({ id }) => id),
  };
  const additions = { ...rice.additions, batchRating };
  return unfitSteps({ ...rice, source, additions }, store.ingredient, renderer);
}

test("a step that fits until its minutes or its done-cue show is unfit", async () => {
  const long = { id: "long", text: "stir ".repeat(270) };
  assert.deepEqual(await unfitAmong([long]), []);
  assert.deepEqual(await unfitAmong([{ ...long, timer: { minutes: 5 } }]), ["long"]);
  assert.deepEqual(await unfitAmong([{ ...long, doneCue: "until thick" }]), ["long"]);
});

test("a step is unfit when a batch session has no room for it between the heading of any wait its recipe has and the line done last, unless the recipe stays out of batch sessions", async () => {
  const stirTimes = (count: number) => ({ id: "stir", text: "stir ".repeat(count) });
  const waitUntil = (id: string, timer: Timer, doneCue: string) => ({
    id,
    text: id,
    timer,
    doneCue,
  });
  assert.deepEqual(await unfitAmong([stirTimes(300)]), ["stir"]);
  assert.deepEqual(await unfitAmong([stirTimes(300)], "cook fresh"), []);
  const soakUntil = (doneCue: string) => waitUntil("soak", { minutes: 30 }, doneCue);
  const twoLineCue = "until the grains are white all the way through and break when pressed";
  assert.deepEqual(await unfitAmong([soakUntil("until white"), stirTimes(225)]), []);
  assert.deepEqual(await unfitAmong([soakUntil(twoLineCue), stirTimes(225)]), ["stir"]);
  // The second heading takes two lines, though its done-cue has fewer letters.
  const waits = [
    waitUntil("rest", { minutes: 5 }, "until it is still, silky, light, limp, tidy, filled, lit"),
    waitUntil(
      "simmer",
      { minutes: 90, upToMinutes: 110 },
      "until warm brown gooey mushrooms swim among foam",
    ),
  ];
  assert.deepEqual(await unfitAmong([...waits, stirTimes(225)]), ["stir"]);
});
