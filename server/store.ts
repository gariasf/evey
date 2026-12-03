import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { brokenRules, type Ingredient, type RecipeDocument } from "./recipe.ts";

const fixtureDirectory = new URL("../fixtures/store/", import.meta.url);
const defaultFixtureStorePath = fileURLToPath(
  new URL("../data/fixture-store.sqlite", import.meta.url),
);

export type Store = ReturnType<typeof openStore>;

export function openStore(path: string) {
  const database = new DatabaseSync(path);
  database.exec(`
    CREATE TABLE IF NOT EXISTS ingredients (key TEXT PRIMARY KEY, ingredient TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS recipes (id TEXT PRIMARY KEY, document TEXT NOT NULL);
  `);
  const insertIngredient = database.prepare(
    "INSERT OR REPLACE INTO ingredients (key, ingredient) VALUES (?, ?)",
  );
  const selectIngredient = database.prepare("SELECT ingredient FROM ingredients WHERE key = ?");
  const insertRecipe = database.prepare(
    "INSERT OR REPLACE INTO recipes (id, document) VALUES (?, ?)",
  );
  const selectRecipe = database.prepare("SELECT document FROM recipes WHERE id = ?");

  return {
    putIngredient(ingredient: Ingredient) {
      insertIngredient.run(ingredient.key, JSON.stringify(ingredient));
    },
    ingredient(key: string): Ingredient | undefined {
      const row = selectIngredient.get(key);
      return row && JSON.parse(row.ingredient as string);
    },
    importRecipe(document: RecipeDocument): string[] {
      const broken = brokenRules(document, (key) => selectIngredient.get(key) !== undefined);
      if (broken.length === 0) insertRecipe.run(document.id, JSON.stringify(document));
      return broken;
    },
    recipe(id: string): RecipeDocument | undefined {
      const row = selectRecipe.get(id);
      return row && JSON.parse(row.document as string);
    },
    close() {
      database.close();
    },
  };
}

function readFixture(path: string) {
  return JSON.parse(readFileSync(new URL(path, fixtureDirectory), "utf8"));
}

export function openServerStore(
  liveStorePath: string | undefined,
  fixtureStorePath = defaultFixtureStorePath,
): Store {
  if (liveStorePath) return openStore(liveStorePath);
  mkdirSync(dirname(fixtureStorePath), { recursive: true });
  const store = openStore(fixtureStorePath);
  for (const ingredient of readFixture("ingredients.json")) store.putIngredient(ingredient);
  for (const file of readdirSync(new URL("recipes/", fixtureDirectory))) {
    const brokenRules = store.importRecipe(readFixture(`recipes/${file}`));
    if (brokenRules.length > 0) throw new Error(`${file} breaks ${brokenRules.join(", ")}`);
  }
  return store;
}
