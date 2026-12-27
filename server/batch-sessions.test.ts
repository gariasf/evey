import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { batchSessionsReport } from "./batch-sessions.ts";
import type { RecipeDocument, Step } from "./recipe.ts";
import { openLiveOrFixtureStore } from "./store.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-batch-sessions-"));
const store = openLiveOrFixtureStore(undefined, join(temporaryDirectory, "fixture.sqlite"));
after(() => {
  store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

function recipe(
  id: string,
  sketches: Record<string, Partial<Step>>,
  additions: RecipeDocument["additions"] = {},
): RecipeDocument {
  const steps = Object.entries(sketches).map(([stepId, sketch]) => ({
    id: stepId,
    text: stepId,
    inputs: [],
    ...sketch,
  }));
  return {
    schemaVersion: 2,
    id,
    source: {
      name: { romaji: id, english: id },
      reference: { author: "Fixture Cook" },
      ingredients: [],
      steps,
      displayOrder: steps.map((step) => step.id),
    },
    additions,
  };
}

const walkAway = (minutes: number, upToMinutes?: number) =>
  ({ minutes, upToMinutes, attention: "walk-away" }) as const;
const handsOn = (minutes: number) => ({ minutes, attention: "hands-on" }) as const;
const linesFor = (...recipes: RecipeDocument[]) =>
  batchSessionsReport({ recipes: () => recipes }).split("\n");

test("the batch sessions report prints the same totals twice, and no recipe name or id", () => {
  const report = batchSessionsReport(store);
  assert.equal(batchSessionsReport(store), report);
  assert.match(report, /^1000 sessions of 3 to 5 dishes, from the 4 of 6 recipes that can join$/m);
  for (const { id, source } of store.recipes()) {
    for (const named of [id, source.name.english, source.name.romaji]) {
      assert.ok(!report.includes(named), named);
    }
  }
});

test("food counts as past its wait from the end of its range to its next step, whatever equipment that names", () => {
  const pasta = recipe("pasta", {
    boil: { equipment: ["pot"], timer: walkAway(40, 42) },
    drain: { inputs: ["boil"], timer: handsOn(5) },
  });
  const knead = (id: string) => recipe(id, { knead: { timer: handsOn(25) } });
  assert.deepEqual(linesFor(pasta, knead("bread"), knead("buns")).slice(1), [
    "minutes, median / p90      4 burners    1 burner",
    "over the lower bound       0.0 / 0.0    0.0 / 0.0",
    "food past its wait         8.0 / 8.0    8.0 / 8.0",
  ]);
});

test("a dish rated cook fresh or with a long wait is never drawn, and a last chill doesn't count in the session's length", () => {
  const dumplings = (id: string, lastStep: Record<string, Partial<Step>> = {}) =>
    recipe(id, {
      boil: { equipment: ["pot"], timer: walkAway(10) },
      drain: { inputs: ["boil"], timer: handsOn(5) },
      ...lastStep,
    });
  const chilled = dumplings("pork", { chill: { inputs: ["drain"], timer: walkAway(120) } });
  const omelette = recipe(
    "omelette",
    { whisk: { timer: handsOn(90) } },
    { batchRating: "cook fresh" },
  );
  const marinated = recipe("marinated", {
    marinate: { timer: walkAway(120) },
    slice: { inputs: ["marinate"], timer: handsOn(90) },
  });
  assert.deepEqual(
    linesFor(omelette, chilled, marinated, dumplings("cabbage"), dumplings("leek")),
    [
      "1000 sessions of 3 to 5 dishes, from the 3 of 5 recipes that can join",
      "minutes, median / p90      4 burners    1 burner",
      "over the lower bound       30.0 / 30.0  30.0 / 30.0",
      "food past its wait         0.0 / 0.0    0.0 / 0.0",
    ],
  );
});

test("a store with fewer than 3 recipes that can join has no sessions to report", () => {
  const rice = recipe("rice", { cook: { equipment: ["rice-cooker"], timer: walkAway(40) } });
  assert.deepEqual(linesFor(rice), ["1 of 1 recipes can join, too few for a session of 3 dishes"]);
});
