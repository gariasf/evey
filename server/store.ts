import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { brokenRules, type Ingredient, type RecipeDocument, type Rule } from "./recipe.ts";

const fixtureDirectory = new URL("../fixtures/store/", import.meta.url);
const defaultFixtureStorePath = fileURLToPath(
  new URL("../data/fixture-store.sqlite", import.meta.url),
);

const lockWaitMs = 5_000;

export type Store = ReturnType<typeof openStore>;
export type Session = { recipeId: string; stepsDone: string[] };
export type Shown = { recipeId?: string; stepId?: string };
export const inputKinds = ["plan set"] as const;
export type InputKind = (typeof inputKinds)[number];
export type Input = { kind: InputKind; at: Date };
export type Plan = { recipe: RecipeDocument; multiplier: number };
export const multipliers = [1, 2, 3, 4, 5, 6];

export function openStore(path: string) {
  const database = new DatabaseSync(path, { timeout: lockWaitMs });
  database.exec(`
    CREATE TABLE IF NOT EXISTS ingredients (key TEXT PRIMARY KEY, ingredient TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS recipes (id TEXT PRIMARY KEY, document TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS terminal (id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL, last_sequence INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS plan (id INTEGER PRIMARY KEY, recipe_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS session (id INTEGER PRIMARY KEY, recipe_id TEXT NOT NULL, steps_done TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS frames (id TEXT PRIMARY KEY, shown TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS inputs (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, at TEXT NOT NULL);
  `);
  const terminalColumns = database.prepare("SELECT name FROM pragma_table_info('terminal')").all();
  if (!terminalColumns.some((column) => column.name === "last_sequence")) {
    database.exec("ALTER TABLE terminal ADD COLUMN last_sequence INTEGER NOT NULL DEFAULT 0");
  }
  const planColumns = database.prepare("SELECT name FROM pragma_table_info('plan')").all();
  if (!planColumns.some((column) => column.name === "multiplier")) {
    database.exec("ALTER TABLE plan ADD COLUMN multiplier INTEGER NOT NULL DEFAULT 1");
  }
  const insertIngredient = database.prepare(
    "INSERT OR REPLACE INTO ingredients (key, ingredient) VALUES (?, ?)",
  );
  const selectIngredient = database.prepare("SELECT ingredient FROM ingredients WHERE key = ?");
  const insertRecipe = database.prepare(
    "INSERT OR REPLACE INTO recipes (id, document) VALUES (?, ?)",
  );
  const selectRecipe = database.prepare("SELECT document FROM recipes WHERE id = ?");
  const selectRecipes = database.prepare("SELECT document FROM recipes");
  const replacePlan = database.prepare(
    "INSERT OR REPLACE INTO plan (id, recipe_id, multiplier) VALUES (1, ?, ?)",
  );
  const selectPlan = database.prepare(
    "SELECT document, multiplier FROM plan JOIN recipes ON recipes.id = plan.recipe_id",
  );
  const replaceSession = database.prepare(
    "INSERT OR REPLACE INTO session (id, recipe_id, steps_done) VALUES (1, ?, ?)",
  );
  const selectSession = database.prepare("SELECT recipe_id, steps_done FROM session");
  const deleteSession = database.prepare("DELETE FROM session");
  const replaceTerminal = database.prepare(
    "INSERT OR REPLACE INTO terminal (id, token_hash, last_sequence) VALUES (1, ?, 0)",
  );
  const selectTokenHash = database.prepare("SELECT 1 FROM terminal WHERE token_hash = ?");
  const replaceFrame = database.prepare("INSERT OR REPLACE INTO frames (id, shown) VALUES (?, ?)");
  const selectFrame = database.prepare("SELECT shown FROM frames WHERE id = ?");
  const selectLastSequence = database.prepare(
    "SELECT last_sequence FROM terminal WHERE token_hash = ?",
  );
  const updateLastSequence = database.prepare(
    "UPDATE terminal SET last_sequence = ? WHERE token_hash = ?",
  );
  const insertInput = database.prepare("INSERT INTO inputs (kind, at) VALUES (?, ?)");
  const selectInputsSince = database.prepare(
    "SELECT kind, at FROM inputs WHERE at >= ? ORDER BY at, id",
  );

  function inTransaction<Result>(work: () => Result): Result {
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      database.exec("COMMIT");
      return result;
    } catch (error) {
      if (database.isTransaction) database.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    putIngredient(ingredient: Ingredient) {
      insertIngredient.run(ingredient.key, JSON.stringify(ingredient));
    },
    ingredient(key: string): Ingredient | undefined {
      const row = selectIngredient.get(key);
      return row && JSON.parse(row.ingredient as string);
    },
    importRecipe(document: RecipeDocument): Rule[] {
      const broken = brokenRules(document, (key) => selectIngredient.get(key) !== undefined);
      if (broken.length === 0) insertRecipe.run(document.id, JSON.stringify(document));
      return broken;
    },
    recipe(id: string): RecipeDocument | undefined {
      const row = selectRecipe.get(id);
      return row && JSON.parse(row.document as string);
    },
    recipes(): RecipeDocument[] {
      return selectRecipes.all().map((row) => JSON.parse(row.document as string));
    },
    setPlan(recipeId: string, at: Date, multiplier = 1): boolean {
      if (!multipliers.includes(multiplier) || selectRecipe.get(recipeId) === undefined) {
        return false;
      }
      inTransaction(() => {
        replacePlan.run(recipeId, multiplier);
        deleteSession.run();
        insertInput.run("plan set", at.toISOString());
      });
      return true;
    },
    plan(): Plan | undefined {
      const row = selectPlan.get();
      return (
        row && { recipe: JSON.parse(row.document as string), multiplier: Number(row.multiplier) }
      );
    },
    session(): Session | undefined {
      const row = selectSession.get();
      return (
        row && {
          recipeId: row.recipe_id as string,
          stepsDone: JSON.parse(row.steps_done as string),
        }
      );
    },
    saveSession({ recipeId, stepsDone }: Session) {
      replaceSession.run(recipeId, JSON.stringify(stepsDone));
    },
    endSession() {
      deleteSession.run();
    },
    recordFrame(id: string, shown: Shown) {
      replaceFrame.run(id, JSON.stringify(shown));
    },
    shownByFrame(id: string): Shown | undefined {
      const row = selectFrame.get(id);
      return row && JSON.parse(row.shown as string);
    },
    logInput(kind: InputKind, at: Date) {
      insertInput.run(kind, at.toISOString());
    },
    inputsSince(since: Date): Input[] {
      return selectInputsSince.all(since.toISOString()).map((row) => ({
        kind: row.kind as InputKind,
        at: new Date(row.at as string),
      }));
    },
    mintToken(): string {
      const token = randomBytes(32).toString("base64url");
      replaceTerminal.run(tokenHash(token));
      return token;
    },
    acceptsToken(token: string): boolean {
      return selectTokenHash.get(tokenHash(token)) !== undefined;
    },
    applyPressOnce(token: string, sequence: number, apply: () => void): boolean {
      return inTransaction(() => {
        const row = selectLastSequence.get(tokenHash(token));
        if (row === undefined || sequence <= Number(row.last_sequence)) return false;
        apply();
        updateLastSequence.run(sequence, tokenHash(token));
        return true;
      });
    },
    close() {
      database.close();
    },
  };
}

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function readFixture(path: string) {
  return JSON.parse(readFileSync(new URL(path, fixtureDirectory), "utf8"));
}

export function openLiveOrFixtureStore(
  liveStorePath: string | undefined,
  fixtureStorePath = defaultFixtureStorePath,
): Store {
  if (liveStorePath) {
    if (!existsSync(liveStorePath)) throw new Error(`No live store at ${liveStorePath}`);
    return openStore(liveStorePath);
  }
  mkdirSync(dirname(fixtureStorePath), { recursive: true });
  const store = openStore(fixtureStorePath);
  for (const ingredient of readFixture("ingredients.json")) store.putIngredient(ingredient);
  for (const file of readdirSync(new URL("recipes/", fixtureDirectory))) {
    const broken = store.importRecipe(readFixture(`recipes/${file}`));
    if (broken.length > 0) throw new Error(`${file} breaks ${broken.join(", ")}`);
  }
  return store;
}
