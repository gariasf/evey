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

function recipesByDay(liveStorePath: string) {
  const store = openStore(liveStorePath);
  const recipes = store.recipes();
  store.close();
  return new Map(recipes.map((recipe) => [recipe.source.reference.day, recipe]));
}

function tofuRiceBowl(id: string): RecipeDocument {
  return {
    schemaVersion: 1,
    id,
    source: {
      name: { romaji: "Tōfu don", english: "Fixture tofu rice bowl" },
      reference: {
        author: "Shota Horii",
        series: "100 Tesco Japanese Recipe",
        day: 7,
        video: "https://www.tiktok.com/@aisletotokyo/video/7000000000000000007",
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
        { id: "s0", text: "Cube and salt", inputs: ["i0", "i1"], timer: { minutes: 15 } },
        { id: "s1", text: "Cook covered", inputs: ["i3", "i4"], timer: { minutes: 20 } },
        { id: "s2", text: "Fry until golden; add the soy sauce", inputs: ["s0", "i2"] },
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
  const [counts, ...rejections] = runImport(liveStorePath).trimEnd().split("\n");
  assert.equal(counts, "2 imported, 1 rejected");
  assert.equal(rejections.length, 1);
  assert.match(rejections[0], /^\S+ \(day 8\): each ingredient line used once$/);

  const recipes = recipesByDay(liveStorePath);
  assert.deepEqual([...recipes.keys()].sort(), [7, 9]);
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
      owner: { shelfName: "Fixture shelf: water", shop: "-", staple: true },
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
  assert.equal(runImport(liveStorePath).split("\n")[0], "2 imported, 1 rejected");
  assert.deepEqual(recipesByDay(liveStorePath), firstRun);
});

test("without the live store's path the import refuses and writes nothing", () => {
  assert.throws(() => runImport(undefined), /EVEY_LIVE_STORE_PATH/);
});
