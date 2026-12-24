import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { RecipeDocument } from "./recipe.ts";
import { openStore } from "./store.ts";

const checkoutPath = fileURLToPath(new URL("../fixtures/jbk/", import.meta.url));
const importScript = fileURLToPath(new URL("import-jbk.ts", import.meta.url));

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-import-"));
after(() => rmSync(temporaryDirectory, { recursive: true }));

function runImport(liveStorePath: string | undefined) {
  return execFileSync(process.execPath, [importScript, checkoutPath], {
    env: { ...process.env, EVEY_LIVE_STORE_PATH: liveStorePath },
    encoding: "utf8",
    stdio: "pipe",
  });
}

const passiveMinuteFlag = "passive minutes disagree with timers";

function recipesByDay(liveStorePath: string) {
  const store = openStore(liveStorePath);
  const recipes = store.recipes();
  store.close();
  return new Map(recipes.map((recipe) => [recipe.source.reference.day, recipe]));
}

function tofuRiceBowl(id: string): RecipeDocument {
  return {
    schemaVersion: 2,
    id,
    source: {
      name: { romaji: "Tōfu don", english: "Fixture tofu rice bowl" },
      reference: {
        author: "Shota Horii",
        series: "100 Tesco Japanese Recipe",
        day: 7,
        link: "https://www.tiktok.com/@aisletotokyo/video/7000000000000000007",
      },
      ingredients: [
        { id: "i0", ingredientKey: "tofu", quantity: 300, unit: "g", note: "pressed" },
        { id: "i1", ingredientKey: "salt", note: "a pinch" },
        { id: "i2", ingredientKey: "soy-sauce", quantity: 2, unit: "tbsp" },
        { id: "i3", ingredientKey: "rice", quantity: 150, unit: "mlraw" },
        { id: "i4", ingredientKey: "water", quantity: 200, unit: "ml" },
        { id: "i5", ingredientKey: "spring-onion" },
      ],
      steps: [
        {
          id: "s0",
          text: "Cube and salt",
          inputs: ["i0", "i1"],
          timer: { minutes: 15, attention: "walk-away" },
        },
        {
          id: "s1",
          text: "Cook covered",
          inputs: ["i3", "i4"],
          timer: { minutes: 20, attention: "walk-away" },
        },
        {
          id: "s2",
          text: "Fry until golden; add the soy sauce",
          inputs: ["s0", "i2"],
          equipment: ["frying-pan"],
          roundCapacity: 1,
        },
        { id: "s3", text: "Spoon over the rice; scatter the onion", inputs: ["s1", "s2", "i5"] },
      ],
      displayOrder: ["s0", "s1", "s2", "s3"],
    },
    additions: {
      category: "rice",
      batchRating: "batch hero",
      keepTime: { days: 2, note: "Tofu 4 days; rice 2 days" },
      servings: 2,
      handsOnMinutes: 20,
      airFryerNote: "Fixture air-fryer note.",
      traditionalVersion: "Fixture traditional version.",
      tip: "Fixture tip.",
      utensils: ["Fixture grater", "Fixture lid"],
      adaptation: "Fixture prawns left out; tofu carries it. Keeps the no-shellfish rule.",
    },
  };
}

test("a fixture JBK checkout imports into ADR 0006 documents, reporting ids and rules only", () => {
  const liveStorePath = join(temporaryDirectory, "first.sqlite");
  const [counts, ...reportLines] = runImport(liveStorePath).trimEnd().split("\n");
  assert.equal(counts, "5 imported, 1 rejected");
  const rejections = reportLines.filter((line) => !line.endsWith(passiveMinuteFlag));
  assert.equal(rejections.length, 1);
  assert.match(rejections[0], /^\S+ \(day 8\): each ingredient line used once$/);

  const recipes = recipesByDay(liveStorePath);
  assert.deepEqual(
    [...recipes.keys()].sort((first = 0, second = 0) => first - second),
    [7, 9, 10, 11, 12],
  );
  const bowl = recipes.get(7);
  assert.deepEqual(bowl, tofuRiceBowl(bowl?.id ?? ""));
  assert.deepEqual(recipes.get(9)?.additions, {
    category: "side",
    batchRating: "cook fresh",
    keepTime: { note: "Eat fresh" },
    handsOnMinutes: 5,
    utensils: [],
  });
  assert.notEqual(recipes.get(9)?.id, bowl?.id);
});

test("frying, searing, simmering and preheating steps get equipment, attention and rounds", () => {
  const liveStorePath = join(temporaryDirectory, "inference.sqlite");
  runImport(liveStorePath);
  const recipes = recipesByDay(liveStorePath);
  const inferred = (day: number) =>
    recipes
      .get(day)
      ?.source.steps.map((step) => [step.equipment, step.timer?.attention, step.roundCapacity]);
  assert.deepEqual(inferred(10), [
    [["fryer"], "walk-away", undefined],
    [undefined, undefined, undefined],
    [["fryer"], "hands-on", 2],
  ]);
  assert.deepEqual(inferred(11), [
    [["frying-pan"], "hands-on", 1],
    [["frying-pan"], "walk-away", undefined],
    [["frying-pan"], undefined, undefined],
  ]);
  assert.deepEqual(inferred(12), [
    [["pot"], "walk-away", undefined],
    [["small-pot"], "walk-away", undefined],
    [undefined, undefined, undefined],
  ]);
});

test("a recipe whose passive minutes disagree with its walk-away timers is flagged by id", () => {
  const liveStorePath = join(temporaryDirectory, "flags.sqlite");
  const flags = runImport(liveStorePath)
    .split("\n")
    .filter((line) => line.endsWith(passiveMinuteFlag));
  assert.deepEqual(flags, [
    `${recipesByDay(liveStorePath).get(7)?.id} (day 7): ${passiveMinuteFlag}`,
  ]);
});

test("every dictionary ingredient arrives with its owner half, and rice with its conversion", () => {
  const liveStorePath = join(temporaryDirectory, "ingredients.sqlite");
  runImport(liveStorePath);
  const store = openStore(liveStorePath);
  const expected = [
    {
      key: "tofu",
      name: "Firm tofu",
      owner: { shelfName: "Fixture shelf: tofu", shop: "S", staple: false },
    },
    {
      key: "salt",
      name: "Salt",
      owner: { shelfName: "Fixture shelf: salt", shop: "S", staple: true },
    },
    {
      key: "soy-sauce",
      name: "Soy sauce",
      owner: { shelfName: "Fixture shelf: soy sauce", shop: "J", staple: true },
    },
    {
      key: "rice",
      name: "Japanese short-grain rice",
      units: {
        g: { label: "g cooked", boughtGrams: 1 / 2.2 },
        mlraw: { label: "ml raw", boughtGrams: 0.83 },
      },
      owner: { shelfName: "Fixture shelf: rice", shop: "J", staple: true },
    },
    {
      key: "water",
      name: "Water",
      owner: { shelfName: "Fixture shelf: water", staple: true },
    },
    {
      key: "spring-onion",
      name: "Spring onion",
      owner: { shelfName: "Fixture shelf: spring onion", shop: "F", staple: false },
    },
  ];
  for (const ingredient of expected) assert.deepEqual(store.ingredient(ingredient.key), ingredient);
  store.close();
});

test("re-running the import replaces recipes by source reference and keeps their ids", () => {
  const liveStorePath = join(temporaryDirectory, "rerun.sqlite");
  runImport(liveStorePath);
  const firstRun = recipesByDay(liveStorePath);
  assert.equal(runImport(liveStorePath).split("\n")[0], "5 imported, 1 rejected");
  assert.deepEqual(recipesByDay(liveStorePath), firstRun);
});

test("re-running the import keeps what the owner changed on an ingredient", () => {
  const liveStorePath = join(temporaryDirectory, "owner-half.sqlite");
  runImport(liveStorePath);
  const owner = { shelfName: "Fixture block", staple: true, shelfLifeDays: 14 };
  const edited = openStore(liveStorePath);
  edited.editIngredient("tofu", owner, new Date("2026-12-06T12:00:00Z"));
  edited.close();
  runImport(liveStorePath);
  const store = openStore(liveStorePath);
  assert.deepEqual(store.ingredient("tofu"), { key: "tofu", name: "Firm tofu", owner });
  store.close();
});

test("without the live store's path the import refuses and writes nothing", () => {
  assert.throws(() => runImport(undefined), /EVEY_LIVE_STORE_PATH/);
});
