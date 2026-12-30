import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { RecipeDocument, Rule } from "./recipe.ts";
import { openLiveOrFixtureStore, openStore } from "./store.ts";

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
  const store = openLiveOrFixtureStore(undefined, join(temporaryDirectory, "fixture.sqlite"));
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
  const firstStart = openLiveOrFixtureStore(undefined, fixtureStorePath);
  firstStart.importRecipe(changed);
  firstStart.close();

  const secondStart = openLiveOrFixtureStore(undefined, fixtureStorePath);
  assert.deepEqual(secondStart.recipe(recipe.id), recipe);
  secondStart.close();
});

function storeKnowingBreadAndButter(name: string) {
  const store = openStore(join(temporaryDirectory, `${name}.sqlite`));
  store.putIngredient({ key: "bread", name: "bread" });
  store.putIngredient({ key: "butter", name: "butter" });
  return store;
}

function toastRecipe(): RecipeDocument {
  return {
    schemaVersion: 2,
    id: "fixture-toast",
    source: {
      name: { romaji: "Batā tōsuto", english: "Butter toast" },
      reference: {
        author: "Fixture Cook",
        series: "Fixture Kitchen",
        day: 9,
        link: "https://example.com/9",
      },
      ingredients: [
        { id: "bread", ingredientKey: "bread", quantity: 2, unit: "slice" },
        { id: "butter", ingredientKey: "butter", quantity: 10, unit: "g" },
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
  const store = storeKnowingBreadAndButter("replace");
  assert.deepEqual(store.importRecipe(toastRecipe()), []);
  const correction = toastRecipe();
  correction.source.steps[1].text = "Spread thinly with the butter";
  delete correction.additions.tip;
  assert.deepEqual(store.importRecipe(correction), []);
  assert.deepEqual(store.recipe(correction.id), correction);
  store.close();
});

const invalidDocuments: [string, Rule, (document: RecipeDocument) => void][] = [
  [
    "two roots",
    "one root",
    ({ source }) => {
      source.steps.push({ id: "plate", text: "Warm the plates", inputs: [], equipment: ["oven"] });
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
      source.ingredients[1].ingredientKey = "margarine";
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
    "a step output used twice",
    "each step output used once",
    ({ source }) => {
      source.steps.push({ id: "plate", text: "Plate it", inputs: ["toast"] });
      source.displayOrder.push("plate");
    },
  ],
  [
    "an input that names nothing",
    "known inputs",
    ({ source }) => source.steps[1].inputs.push("jam"),
  ],
  [
    "a display order that misses a step",
    "display order lists each step once",
    ({ source }) => source.displayOrder.pop(),
  ],
  [
    "a step with neither inputs nor equipment",
    "a step with no inputs names equipment",
    ({ source }) => {
      source.steps[0].inputs = [];
      source.steps[1].inputs.push("bread");
      delete source.steps[0].equipment;
    },
  ],
  [
    "a step that has no inputs field",
    "document shape",
    ({ source }) => Reflect.deleteProperty(source.steps[1], "inputs"),
  ],
  [
    "no author to credit",
    "document shape",
    ({ source }) => Reflect.deleteProperty(source.reference, "author"),
  ],
  [
    "an empty author",
    "document shape",
    ({ source }) => Object.assign(source.reference, { author: " " }),
  ],
  [
    "an empty link",
    "document shape",
    ({ source }) => Object.assign(source.reference, { link: "" }),
  ],
  [
    "a day and no series",
    "document shape",
    ({ source }) => Reflect.deleteProperty(source.reference, "series"),
  ],
  [
    "a day that isn't a number",
    "document shape",
    ({ source }) => Object.assign(source.reference, { day: "9" }),
  ],
  [
    "an unknown schema version",
    "known schema version",
    (document) => {
      Object.assign(document, { schemaVersion: 3 });
    },
  ],
];

for (const [breakage, rule, breakDocument] of invalidDocuments) {
  test(`a document with ${breakage} is rejected by "${rule}" and not stored`, () => {
    const store = storeKnowingBreadAndButter("invalid");
    const document = toastRecipe();
    breakDocument(document);
    assert.ok(store.importRecipe(document).includes(rule));
    assert.equal(store.recipe(document.id), undefined);
    store.close();
  });
}

test("with the live store's path set, the server opens that file and imports nothing", () => {
  const liveStorePath = join(temporaryDirectory, "live.sqlite");
  const liveIngredient = { key: "live-only", name: "live only" };
  const liveStore = openStore(liveStorePath);
  liveStore.putIngredient(liveIngredient);
  liveStore.close();

  const store = openLiveOrFixtureStore(liveStorePath, join(temporaryDirectory, "unused.sqlite"));
  assert.deepEqual(store.ingredient(liveIngredient.key), liveIngredient);
  for (const recipe of fixtureRecipes) assert.equal(store.recipe(recipe.id), undefined);
  assert.equal(store.ingredient(fixtureIngredients[0].key), undefined);
  assert.equal(existsSync(join(temporaryDirectory, "unused.sqlite")), false);
  store.close();
});

test("a live store path with no file behind it stops the server instead of starting empty", () => {
  assert.throws(() => openLiveOrFixtureStore(join(temporaryDirectory, "mistyped.sqlite")));
  assert.equal(existsSync(join(temporaryDirectory, "mistyped.sqlite")), false);
});

test("the input log keeps each input's kind and time, in the order they were made", () => {
  const store = openStore(join(temporaryDirectory, "inputs.sqlite"));
  const first = new Date("2026-12-01T08:00:00Z");
  const second = new Date("2026-12-02T09:30:00Z");
  store.logInput("plan set", first);
  store.logInput("plan set", second);
  assert.deepEqual(store.inputsSince(first), [
    { kind: "plan set", at: first },
    { kind: "plan set", at: second },
  ]);
  assert.deepEqual(store.inputsSince(new Date("2026-12-02T00:00:00Z")), [
    { kind: "plan set", at: second },
  ]);
  store.close();
});

test("planning a recipe logs one recipe planned, and planning an unknown recipe logs nothing", () => {
  const store = storeKnowingBreadAndButter("plan-input");
  store.importRecipe(toastRecipe());
  const at = new Date("2026-12-03T18:00:00Z");
  assert.equal(store.planRecipe("fixture-toast", at), true);
  assert.equal(store.planRecipe("no-such-recipe", at), false);
  assert.deepEqual(store.inputsSince(new Date(0)), [{ kind: "recipe planned", at }]);
  store.close();
});

test("a store that holds version 1 documents opens with each at version 2, its video as its link and the rest unchanged, and opens again the same", () => {
  const seeded = storeKnowingBreadAndButter("version-1");
  seeded.importRecipe(toastRecipe());
  seeded.close();
  const storePath = join(temporaryDirectory, "version-1.sqlite");
  const { link, ...reference } = toastRecipe().source.reference;
  const versionOne = {
    ...toastRecipe(),
    schemaVersion: 1,
    source: { ...toastRecipe().source, reference: { ...reference, video: link } },
  };
  execFileSync("sqlite3", [
    storePath,
    `UPDATE recipes SET document = '${JSON.stringify(versionOne)}';`,
  ]);
  for (const opening of ["first", "second"]) {
    const store = openStore(storePath);
    assert.deepEqual(store.recipes(), [toastRecipe()], opening);
    store.close();
  }
});

test("a store whose recipes hold a dish category and a session ordering opens without them and with the rest unchanged, and opens again as it was left", () => {
  const storePath = join(temporaryDirectory, "dropped-additions.sqlite");
  openLiveOrFixtureStore(undefined, storePath).close();
  execFileSync("sqlite3", [
    storePath,
    `UPDATE recipes SET document = json_set(document, '$.additions.category', 'side');
    UPDATE recipes SET document = json_set(document, '$.additions.sessionOrdering', 'Start it first.')
      WHERE json_extract(document, '$.id') <> 'fixture-miso-soup';`,
  ]);
  const byId = (first: RecipeDocument, second: RecipeDocument) => first.id.localeCompare(second.id);
  const firstOpening = openStore(storePath);
  assert.deepEqual(firstOpening.recipes().sort(byId), fixtureRecipes.toSorted(byId));
  const [recipe] = firstOpening.recipes();
  const changed = { ...recipe, additions: { ...recipe.additions, tip: "Changed since." } };
  assert.deepEqual(firstOpening.importRecipe(changed), []);
  const left = firstOpening.recipes();
  firstOpening.close();
  const secondOpening = openStore(storePath);
  assert.deepEqual(secondOpening.recipes(), left);
  secondOpening.close();
});

test("a store that holds M1's single plan opens with that recipe as the plan's one entry, at its multiplier, and it leaves 7 days after the plan is first read", () => {
  const seeded = storeKnowingBreadAndButter("m1-plan");
  seeded.importRecipe(toastRecipe());
  seeded.close();
  const storePath = join(temporaryDirectory, "m1-plan.sqlite");
  execFileSync("sqlite3", [
    storePath,
    `DROP TABLE plan;
    CREATE TABLE plan (id INTEGER PRIMARY KEY, recipe_id TEXT NOT NULL, multiplier INTEGER NOT NULL DEFAULT 1);
    INSERT INTO plan (id, recipe_id, multiplier) VALUES (1, 'fixture-toast', 3);
    DELETE FROM defaults WHERE name = 'plan age days';
    ALTER TABLE opened DROP COLUMN recipe_id;`,
  ]);
  const store = openStore(storePath);
  const firstReadMs = Date.parse("2026-12-06T18:30:00Z");
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  const plannedAfter = (elapsedMs: number) =>
    store
      .plan(new Date(firstReadMs + elapsedMs))
      .map(({ recipe, multiplier }) => [recipe.id, multiplier]);
  assert.deepEqual(plannedAfter(0), [["fixture-toast", 3]]);
  assert.deepEqual(plannedAfter(weekMs - 1), [["fixture-toast", 3]]);
  assert.deepEqual(plannedAfter(weekMs), []);
  store.close();
});

for (const screen of ["put away", "leftover detail"]) {
  test(`a store that kept leftovers and was left on ${screen} opens with nothing to undo from before it, and its leftover rows are still there`, () => {
    const storePath = join(temporaryDirectory, `kept-leftovers-${screen}.sqlite`);
    openStore(storePath).close();
    execFileSync("sqlite3", [
      storePath,
      `CREATE TABLE leftovers (id INTEGER PRIMARY KEY, recipe_id TEXT NOT NULL, cooked_on TEXT NOT NULL, eat_by TEXT NOT NULL, ended_on TEXT, end_reason TEXT, frozen_on TEXT, dish TEXT);
      INSERT INTO leftovers (id, recipe_id, cooked_on, eat_by) VALUES (1, 'fixture-toast', '2026-12-06', '2026-12-09');
      ALTER TABLE opened ADD COLUMN leftover_id INTEGER;
      INSERT INTO opened (id, screen, leftover_id) VALUES (1, '${screen}', 1);
      INSERT INTO trail (entry) VALUES
        ('{"undoes":"step done","recipeId":"fixture-toast","stepsDone":[],"roundsDone":0,"timers":[]}'),
        ('{"undoes":"session end","recipeId":"fixture-toast","stepsDone":["toast"],"roundsDone":0,"timers":[],"multiplier":1,"leftoverId":1}'),
        ('{"undoes":"froze all","leftoverId":1}'),
        ('{"undoes":"step done","recipeId":"fixture-toast","stepsDone":["toast"],"roundsDone":0,"timers":[]}');`,
    ]);
    const store = openStore(storePath);
    assert.equal(store.opened(), undefined);
    const laterEntry = store.popTrail();
    assert.ok(laterEntry?.undoes === "step done");
    assert.deepEqual(laterEntry.stepsDone, ["toast"]);
    assert.equal(store.popTrail(), undefined);
    store.close();
    const leftoverRows = execFileSync("sqlite3", [storePath, "SELECT * FROM leftovers"], {
      encoding: "utf8",
    });
    assert.equal(leftoverRows, "1|fixture-toast|2026-12-06|2026-12-09||||\n");
  });
}

test("a store brought up from M1 has one shop per shop code in use, named and ordered by the code, and - has become no shop", () => {
  const storePath = join(temporaryDirectory, "m1-shops.sqlite");
  const seeded = openStore(storePath);
  const shopCodeByKey = { tofu: "S", water: "-", "soy-sauce": "J", salt: "S", "spring-onion": "F" };
  for (const [key, shop] of Object.entries(shopCodeByKey)) {
    seeded.putIngredient({ key, name: key, owner: { shop, staple: false } });
  }
  seeded.putIngredient({ key: "ice", name: "ice" });
  seeded.close();
  execFileSync("sqlite3", [storePath, "DROP TABLE shops"]);

  const store = openStore(storePath);
  assert.deepEqual(store.shops(), [
    { id: "F", name: "F" },
    { id: "J", name: "J" },
    { id: "S", name: "S" },
  ]);
  assert.deepEqual(store.ingredient("water")?.owner, { staple: false });
  assert.equal(store.ingredient("tofu")?.owner?.shop, "S");
  store.close();
});
