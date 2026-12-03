import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { RecipeDocument } from "./recipe.ts";
import { openServerStore, openStore } from "./store.ts";

const fixtureDirectory = new URL("../fixtures/store/", import.meta.url);
const recipeDirectory = new URL("recipes/", fixtureDirectory);
const fixtureRecipes = readdirSync(recipeDirectory).map((file) =>
  JSON.parse(readFileSync(new URL(file, recipeDirectory), "utf8")),
);
const fixtureIngredients = JSON.parse(
  readFileSync(new URL("ingredients.json", fixtureDirectory), "utf8"),
);

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-store-"));
after(() => rmSync(temporaryDirectory, { recursive: true }));

test("without the live store's path, the fixture store holds every fixture as written", () => {
  const store = openServerStore(undefined, join(temporaryDirectory, "fixture.sqlite"));
  for (const recipe of fixtureRecipes) assert.deepEqual(store.recipe(recipe.id), recipe);
  for (const ingredient of fixtureIngredients) {
    assert.deepEqual(store.ingredient(ingredient.key), ingredient);
  }
  store.close();
});

test("every start of the fixture store re-imports the fixture recipes", () => {
  const fixtureStorePath = join(temporaryDirectory, "restarted.sqlite");
  const [recipe] = fixtureRecipes;
  const changed = structuredClone(recipe);
  changed.source.name.english = "Changed since the last start";
  const firstStart = openServerStore(undefined, fixtureStorePath);
  firstStart.importRecipe(changed);
  firstStart.close();

  const secondStart = openServerStore(undefined, fixtureStorePath);
  assert.deepEqual(secondStart.recipe(recipe.id), recipe);
  secondStart.close();
});

function emptyStore(name: string) {
  const store = openStore(join(temporaryDirectory, `${name}.sqlite`));
  store.putIngredient({ key: "bread", name: "bread" });
  store.putIngredient({ key: "butter", name: "butter" });
  return store;
}

function toast(): RecipeDocument {
  return {
    schemaVersion: 1,
    id: "fixture-toast",
    source: {
      name: { romaji: "Batā tōsuto", english: "Butter toast" },
      reference: {
        author: "Fixture Cook",
        series: "Fixture Kitchen",
        day: 9,
        video: "https://example.com/9",
      },
      ingredients: [
        { id: "bread", ingredient: "bread", quantity: 2, unit: "slice" },
        { id: "butter", ingredient: "butter", quantity: 10, unit: "g" },
      ],
      steps: [
        { id: "toast", text: "Toast the bread", inputs: ["bread"], equipment: ["oven"] },
        { id: "spread", text: "Spread with the butter", inputs: ["toast", "butter"] },
      ],
      displayOrder: ["toast", "spread"],
    },
    additions: { tip: "Butter while hot." },
  };
}

test("importing a document whose id exists replaces it whole", () => {
  const store = emptyStore("replace");
  assert.deepEqual(store.importRecipe(toast()), []);
  const correction = toast();
  correction.source.steps[1].text = "Spread thinly with the butter";
  delete correction.additions.tip;
  assert.deepEqual(store.importRecipe(correction), []);
  assert.deepEqual(store.recipe(correction.id), correction);
  store.close();
});

const invalidDocuments: [string, string, (document: RecipeDocument) => void][] = [
  [
    "two roots",
    "one root",
    ({ source }) => {
      source.steps.push({ id: "plate", text: "Warm a plate", inputs: [] });
      source.displayOrder.push("plate");
    },
  ],
  ["a cycle", "no cycles", ({ source }) => source.steps[0].inputs.push("spread")],
  [
    "a reference to a later step",
    "no reference to a later step",
    ({ source }) => {
      source.displayOrder.reverse();
    },
  ],
  [
    "an ingredient line used twice",
    "each ingredient line used once",
    ({ source }) => {
      source.steps[1].inputs.push("bread");
    },
  ],
  [
    "an ingredient line not used",
    "each ingredient line used once",
    ({ source }) => {
      source.steps[1].inputs = ["toast"];
    },
  ],
  [
    "a duplicate id",
    "unique ids",
    ({ source }) => {
      source.ingredients[1].id = "toast";
      source.steps[1].inputs = ["toast"];
    },
  ],
  [
    "an unknown ingredient key",
    "known ingredient keys",
    ({ source }) => {
      source.ingredients[1].ingredient = "margarine";
    },
  ],
  [
    "an unknown equipment kind",
    "known equipment kinds",
    ({ source }) => {
      source.steps[0].equipment = ["hob"];
    },
  ],
  [
    "an unknown schema version",
    "known schema version",
    (document) => {
      Object.assign(document, { schemaVersion: 2 });
    },
  ],
];

for (const [breakage, rule, breakDocument] of invalidDocuments) {
  test(`a document with ${breakage} is rejected by "${rule}" and not stored`, () => {
    const store = emptyStore("invalid");
    const document = toast();
    breakDocument(document);
    assert.ok(store.importRecipe(document).includes(rule));
    assert.equal(store.recipe(document.id), undefined);
    store.close();
  });
}

test("with the live store's path set, the server opens that file and imports nothing", () => {
  const liveStorePath = join(temporaryDirectory, "live.sqlite");
  const liveIngredient = { key: "live-only", name: "live only" };
  const before = openStore(liveStorePath);
  before.putIngredient(liveIngredient);
  before.close();

  const store = openServerStore(liveStorePath, join(temporaryDirectory, "unused.sqlite"));
  assert.deepEqual(store.ingredient(liveIngredient.key), liveIngredient);
  for (const recipe of fixtureRecipes) assert.equal(store.recipe(recipe.id), undefined);
  assert.equal(store.ingredient(fixtureIngredients[0].key), undefined);
  assert.equal(existsSync(join(temporaryDirectory, "unused.sqlite")), false);
  store.close();
});
