import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { dayOf } from "./days.ts";
import { dietBreaches, startingExcludedFoods } from "./diet-rules.ts";
import {
  freshIngredientKeys,
  isFlaggedOut,
  isOnHand,
  lastDayOnHand,
  type PutOn,
} from "./pantry.ts";
import {
  brokenRules,
  contentHash,
  type Ingredient,
  type OwnerHalf,
  type RecipeDocument,
  type Rule,
} from "./recipe.ts";
import type { ReadRecipe } from "./recipe-import.ts";
import type { HeldEntry, VocabularyEntry } from "./vocabulary.ts";

const fixtureDirectory = new URL("../fixtures/store/", import.meta.url);
const defaultFixtureStorePath = fileURLToPath(
  new URL("../data/fixture-store.sqlite", import.meta.url),
);

const lockWaitMs = 5_000;
const sessionAgeOutMs = 12 * 60 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;

export type Store = ReturnType<typeof openStore>;
export type SessionTimer = { stepId: string; endsAtUnixSeconds: number };
export type Session = {
  recipeId: string;
  stepsDone: string[];
  roundsDone: number;
  idleFrom: Date;
  gridShowing?: boolean;
  timers?: SessionTimer[];
};
export type Shown = {
  home?: boolean;
  plannedRecipeIds?: string[];
  recipeId?: string;
  multiplier?: number;
  recipeVersion?: string;
  stepId?: string;
  roundsDone?: number;
  grid?: boolean;
  timersDoneEndUnixSeconds?: number[];
  glossedEntries?: HeldEntry[];
};
type SessionEndTrailEntry = {
  undoes: "session end";
  multiplier: number;
  plannedAt?: string | null;
  firstPlannedAt?: string | null;
  usedUp?: { ingredientKey: string; putOn: string | null }[];
  cookedSessionId?: number;
} & SessionProgress;
type SessionProgress = {
  recipeId: string;
  stepsDone: string[];
  roundsDone: number;
  timers: SessionTimer[];
};
export type TrailEntry =
  | ({ undoes: "step done" } & SessionProgress)
  | SessionEndTrailEntry
  | { undoes: "word marked known"; word: VocabularyEntry };
const trailLength = 5;
// A kind nothing logs any more stays listed, so the usage report still counts its old rows.
export const inputKinds = [
  "plan set",
  "recipe planned",
  "recipe removed",
  "finished",
  "froze it",
  "froze all",
  "froze some",
  "thawed",
  "leftover added",
  "word marked known",
  "undo",
  "default changed",
  "session ended from the phone",
  "tick",
  "untick",
  "marked on hand",
  "marked not on hand",
  "flagged out",
  "ingredient edited",
  "marked owned",
  "marked not owned",
  "recipe imported",
  "recipe corrected",
  "recipe deleted",
  "assistant put on hand",
  "assistant took out",
  "assistant flagged out",
  "assistant planned",
] as const;
export type InputKind = (typeof inputKinds)[number];
export type Input = { kind: InputKind; at: Date };
const putsOnHandByTapKind = {
  tick: true,
  untick: false,
  "marked on hand": true,
  "marked not on hand": false,
  "flagged out": false,
} satisfies Partial<Record<InputKind, boolean>>;
// One tap on Shopping or Kitchen, at the time it was made.
export type Tap = { kind: keyof typeof putsOnHandByTapKind; ingredientKey: string; at: Date };
export type PlanEntry = { recipe: RecipeDocument; multiplier: number };
export type Shop = { id: string; name: string };
// "session ended" shows home, where a long Move can still reopen the session that just ended.
export type Opened =
  | { screen: "session start"; recipeId: string }
  | { screen: "session ended" }
  | undefined;
export const multipliers = [1, 2, 3, 4, 5, 6];
export const defaultNames = ["plan age days", "fresh shelf life days"] as const;
export type DefaultName = (typeof defaultNames)[number];
export type Defaults = Record<DefaultName, number>;
export const largestDefault = 365;
const lowBatteryMillivolts = 3490;

export function openStore(path: string) {
  const database = new DatabaseSync(path, { timeout: lockWaitMs });
  database.exec(`
    CREATE TABLE IF NOT EXISTS ingredients (key TEXT PRIMARY KEY, ingredient TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS recipes (id TEXT PRIMARY KEY, document TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS terminal (id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL, last_sequence INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS assistant_key (id INTEGER PRIMARY KEY, key_hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS plan (id INTEGER PRIMARY KEY, recipe_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS session (id INTEGER PRIMARY KEY, recipe_id TEXT NOT NULL, steps_done TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS frames (id TEXT PRIMARY KEY, shown TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS inputs (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS opened (id INTEGER PRIMARY KEY, screen TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS defaults (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS vocabulary (key TEXT PRIMARY KEY, entry TEXT NOT NULL, known INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS trail (id INTEGER PRIMARY KEY, entry TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pantry (ingredient_key TEXT PRIMARY KEY, put_on TEXT);
    CREATE TABLE IF NOT EXISTS pantry_changes (ingredient_key TEXT PRIMARY KEY, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS not_owned (name TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS cooked_sessions (id INTEGER PRIMARY KEY, recipe_id TEXT NOT NULL, cooked_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS shops (id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL);
    INSERT OR IGNORE INTO defaults (name, value) VALUES ('plan age days', 7), ('fresh shelf life days', 5);
  `);
  database.exec("BEGIN IMMEDIATE");
  if (!database.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'excluded_foods'").get()) {
    const startingRows = startingExcludedFoods.map((food) => `('${food}')`).join(", ");
    database.exec(`
      CREATE TABLE excluded_foods (food TEXT PRIMARY KEY);
      INSERT INTO excluded_foods (food) VALUES ${startingRows};
    `);
  }
  database.exec("COMMIT");
  function addColumnIfMissing(table: string, column: string, definition: string) {
    const columns = database.prepare(`SELECT name FROM pragma_table_info('${table}')`).all();
    if (!columns.some((existing) => existing.name === column)) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }
  addColumnIfMissing("terminal", "last_sequence", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing("plan", "multiplier", "INTEGER NOT NULL DEFAULT 1");
  addColumnIfMissing("plan", "planned_at", "TEXT");
  addColumnIfMissing("plan", "first_planned_at", "TEXT");
  database.exec("CREATE UNIQUE INDEX IF NOT EXISTS plan_recipe ON plan (recipe_id)");
  addColumnIfMissing("opened", "recipe_id", "TEXT");
  addColumnIfMissing("session", "rounds_done", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing("session", "idle_from", "TEXT");
  addColumnIfMissing("session", "grid_showing", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing("session", "timers", "TEXT NOT NULL DEFAULT '[]'");
  addColumnIfMissing("terminal", "battery_millivolts", "INTEGER");
  database.exec(`
    DELETE FROM opened WHERE screen IN ('put away', 'leftover detail');
    DELETE FROM trail WHERE id <= (SELECT max(id) FROM trail WHERE json_extract(entry, '$.leftoverId') IS NOT NULL);
  `);
  database.exec(
    "UPDATE ingredients SET ingredient = json_remove(ingredient, '$.owner.shop') WHERE json_extract(ingredient, '$.owner.shop') = '-'",
  );
  database.exec(
    `UPDATE recipes SET document = json_set(
      json_remove(document, '$.source.reference.video'),
      '$.schemaVersion', 2,
      '$.source.reference.link', json_extract(document, '$.source.reference.video')
    ) WHERE json_extract(document, '$.schemaVersion') = 1`,
  );
  const insertIngredient = database.prepare(
    "INSERT OR REPLACE INTO ingredients (key, ingredient) VALUES (?, ?)",
  );
  const selectIngredient = database.prepare("SELECT ingredient FROM ingredients WHERE key = ?");
  const selectIngredients = database.prepare("SELECT ingredient FROM ingredients ORDER BY key");
  const addMissingShops = database.prepare(
    `INSERT INTO shops (id, name, position)
    SELECT shop, shop, (SELECT coalesce(max(position), 0) FROM shops) + row_number() OVER (ORDER BY shop)
    FROM (SELECT DISTINCT json_extract(ingredient, '$.owner.shop') AS shop FROM ingredients)
    WHERE shop <> '' AND shop NOT IN (SELECT id FROM shops)`,
  );
  addMissingShops.run();
  const selectExcludedFoods = database.prepare("SELECT food FROM excluded_foods ORDER BY food");
  const insertExcludedFood = database.prepare(
    "INSERT OR IGNORE INTO excluded_foods (food) VALUES (?)",
  );
  const deleteExcludedFood = database.prepare("DELETE FROM excluded_foods WHERE food = ?");
  const selectShops = database.prepare("SELECT id, name FROM shops ORDER BY position, id");
  const replaceShop = database.prepare(
    "INSERT OR REPLACE INTO shops (id, name, position) VALUES (?, ?, ?)",
  );
  const insertRecipe = database.prepare(
    "INSERT OR REPLACE INTO recipes (id, document) VALUES (?, ?)",
  );
  const selectRecipe = database.prepare("SELECT document FROM recipes WHERE id = ?");
  const selectRecipes = database.prepare("SELECT document FROM recipes");
  const deleteRecipe = database.prepare("DELETE FROM recipes WHERE id = ?");
  const upsertPlanEntry = database.prepare(
    `INSERT INTO plan (recipe_id, multiplier, planned_at, first_planned_at) VALUES (?1, ?2, ?3, ?3)
    ON CONFLICT (recipe_id) DO UPDATE SET multiplier = excluded.multiplier, planned_at = excluded.planned_at`,
  );
  const putBackPlanEntry = database.prepare(
    "INSERT OR IGNORE INTO plan (recipe_id, multiplier, planned_at, first_planned_at) VALUES (?, ?, ?, ?)",
  );
  const selectPlan = database.prepare(
    "SELECT document, multiplier FROM plan JOIN recipes ON recipes.id = plan.recipe_id ORDER BY first_planned_at, plan.id",
  );
  const selectPlanEntry = database.prepare(
    "SELECT multiplier, planned_at, first_planned_at FROM plan WHERE recipe_id = ?",
  );
  const deletePlanEntry = database.prepare("DELETE FROM plan WHERE recipe_id = ?");
  const dateUndatedPlanEntries = database.prepare(
    "UPDATE plan SET planned_at = ? WHERE planned_at IS NULL",
  );
  const ageOutPlanEntries = database.prepare(
    "DELETE FROM plan WHERE planned_at <= ? AND recipe_id NOT IN (SELECT recipe_id FROM session)",
  );
  const replaceSession = database.prepare(
    "INSERT OR REPLACE INTO session (id, recipe_id, steps_done, rounds_done, idle_from, grid_showing, timers) VALUES (1, ?, ?, ?, ?, ?, ?)",
  );
  const selectSession = database.prepare(
    "SELECT recipe_id, steps_done, rounds_done, idle_from, grid_showing, timers FROM session",
  );
  const deleteSession = database.prepare("DELETE FROM session");
  const replaceOpened = database.prepare(
    "INSERT OR REPLACE INTO opened (id, screen, recipe_id) VALUES (1, ?, ?)",
  );
  const selectOpened = database.prepare("SELECT screen, recipe_id FROM opened");
  const deleteOpened = database.prepare("DELETE FROM opened");
  const selectDefault = database.prepare("SELECT value FROM defaults WHERE name = ?");
  const updateDefault = database.prepare(
    "UPDATE defaults SET value = ? WHERE name = ? AND value != ?",
  );
  const replaceTerminal = database.prepare(
    "INSERT OR REPLACE INTO terminal (id, token_hash, last_sequence) VALUES (1, ?, 0)",
  );
  const selectTokenHash = database.prepare("SELECT 1 FROM terminal WHERE token_hash = ?");
  const replaceAssistantKey = database.prepare(
    "INSERT OR REPLACE INTO assistant_key (id, key_hash) VALUES (1, ?)",
  );
  const selectAssistantKeyHash = database.prepare("SELECT 1 FROM assistant_key WHERE key_hash = ?");
  const updateBattery = database.prepare("UPDATE terminal SET battery_millivolts = ?");
  const selectBattery = database.prepare("SELECT battery_millivolts FROM terminal");
  const replaceFrame = database.prepare("INSERT OR REPLACE INTO frames (id, shown) VALUES (?, ?)");
  const selectFrame = database.prepare("SELECT shown FROM frames WHERE id = ?");
  const selectLastSequence = database.prepare(
    "SELECT last_sequence FROM terminal WHERE token_hash = ?",
  );
  const updateLastSequence = database.prepare(
    "UPDATE terminal SET last_sequence = ? WHERE token_hash = ?",
  );
  const insertInput = database.prepare("INSERT INTO inputs (kind, at) VALUES (?, ?)");
  const insertVocabularyEntry = database.prepare(
    "INSERT INTO vocabulary (key, entry) VALUES (?, ?)",
  );
  const updateVocabularyEntry = database.prepare(
    "UPDATE vocabulary SET key = ?, entry = ?, known = ? WHERE key = ?",
  );
  const selectVocabularyEntry = database.prepare(
    "SELECT entry, known FROM vocabulary WHERE key = ?",
  );
  const selectVocabulary = database.prepare("SELECT entry, known FROM vocabulary ORDER BY rowid");
  const markVocabularyEntryKnown = database.prepare(
    "UPDATE vocabulary SET known = 1 WHERE key = ? AND known = 0",
  );
  const insertTrailEntry = database.prepare("INSERT INTO trail (entry) VALUES (?)");
  const trimTrail = database.prepare(
    "DELETE FROM trail WHERE id <= (SELECT max(id) FROM trail) - ?",
  );
  const popTrailEntry = database.prepare(
    "DELETE FROM trail WHERE id = (SELECT max(id) FROM trail) RETURNING entry",
  );
  const deleteTrail = database.prepare("DELETE FROM trail");
  // Entries older than the recipe's go too, or undoing would skip to them.
  const deleteTrailToRecipe = database.prepare(
    "DELETE FROM trail WHERE id <= (SELECT max(id) FROM trail WHERE json_extract(entry, '$.recipeId') = ?)",
  );
  const unmarkVocabularyEntryKnown = database.prepare(
    "UPDATE vocabulary SET known = 0 WHERE key = ?",
  );
  const selectInputsSince = database.prepare(
    "SELECT kind, at FROM inputs WHERE at >= ? ORDER BY at, id",
  );

  const selectPutOn = database.prepare("SELECT put_on FROM pantry WHERE ingredient_key = ?");
  const replacePantryRow = database.prepare(
    "INSERT OR REPLACE INTO pantry (ingredient_key, put_on) VALUES (?, ?)",
  );
  const replaceLatestChange = database.prepare(
    "INSERT OR REPLACE INTO pantry_changes (ingredient_key, at) VALUES (?, ?)",
  );
  const selectLaterChange = database.prepare(
    "SELECT 1 FROM pantry_changes WHERE ingredient_key = ? AND at > ?",
  );
  const deletePantryRow = database.prepare(
    "DELETE FROM pantry WHERE ingredient_key = ? RETURNING put_on",
  );
  const putBackPantryRow = database.prepare(
    "INSERT OR IGNORE INTO pantry (ingredient_key, put_on) VALUES (?, ?)",
  );
  const selectPantry = database.prepare(
    "SELECT ingredient_key, put_on FROM pantry ORDER BY ingredient_key",
  );
  const insertCookedSession = database.prepare(
    "INSERT INTO cooked_sessions (recipe_id, cooked_at) VALUES (?, ?)",
  );
  const deleteCookedSession = database.prepare("DELETE FROM cooked_sessions WHERE id = ?");
  const deleteRecipeCookedSessions = database.prepare(
    "DELETE FROM cooked_sessions WHERE recipe_id = ?",
  );
  const countCookedSessions = database.prepare(
    "SELECT count(*) AS count FROM cooked_sessions WHERE recipe_id = ?",
  );
  const selectNotOwned = database.prepare("SELECT 1 FROM not_owned WHERE name = ?");
  const insertNotOwned = database.prepare("INSERT OR IGNORE INTO not_owned (name) VALUES (?)");
  const deleteNotOwned = database.prepare("DELETE FROM not_owned WHERE name = ?");

  function ingredient(key: string): Ingredient | undefined {
    const row = selectIngredient.get(key);
    return row && JSON.parse(row.ingredient as string);
  }

  function excludedFoods(): string[] {
    return selectExcludedFoods.all().map((row) => row.food as string);
  }

  function importRecipe(document: RecipeDocument): Rule[] {
    const broken = brokenRules(document, (key) => selectIngredient.get(key) !== undefined);
    if (broken.length === 0 && dietBreaches(document, excludedFoods(), ingredient).length > 0) {
      broken.push("no excluded food");
    }
    if (broken.length === 0) insertRecipe.run(document.id, JSON.stringify(document));
    return broken;
  }

  function recipes(): RecipeDocument[] {
    return selectRecipes.all().map((row) => JSON.parse(row.document as string));
  }

  function defaultValue(name: string): number {
    return Number(selectDefault.get(name)?.value);
  }

  function inTransaction<Result>(work: () => Result): Result {
    if (database.isTransaction) return work();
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

  function pushTrail(entry: TrailEntry) {
    insertTrailEntry.run(JSON.stringify(entry));
    trimTrail.run(trailLength);
  }

  // cooked says that the session was taken to its last step.
  function endSession(at: Date, { cooked = false } = {}): boolean {
    return inTransaction(() => {
      const row = selectSession.get();
      const recipe = row && selectRecipe.get(row.recipe_id as string);
      deleteSession.run();
      if (row === undefined || recipe === undefined) return false;
      const planEntry = selectPlanEntry.get(row.recipe_id as string);
      deletePlanEntry.run(row.recipe_id as string);
      const document: RecipeDocument = JSON.parse(recipe.document as string);
      const usedUp = freshIngredientKeys(document, ingredient).flatMap((ingredientKey) => {
        if (selectLaterChange.get(ingredientKey, at.toISOString())) return [];
        replaceLatestChange.run(ingredientKey, at.toISOString());
        const pantryRow = deletePantryRow.get(ingredientKey);
        return pantryRow ? [{ ingredientKey, putOn: pantryRow.put_on as string | null }] : [];
      });
      const cookedSessionId = cooked
        ? Number(insertCookedSession.run(document.id, at.toISOString()).lastInsertRowid)
        : undefined;
      pushTrail({
        undoes: "session end",
        recipeId: document.id,
        stepsDone: JSON.parse(row.steps_done as string),
        roundsDone: Number(row.rounds_done),
        timers: JSON.parse(row.timers as string),
        multiplier: Number(planEntry?.multiplier ?? 1),
        plannedAt: planEntry?.planned_at as string | null | undefined,
        firstPlannedAt: planEntry?.first_planned_at as string | null | undefined,
        usedUp,
        cookedSessionId,
      });
      return true;
    });
  }

  function session(now: Date): Session | undefined {
    const row = selectSession.get();
    if (row === undefined) return undefined;
    if (row.idle_from === null) {
      replaceSession.run(
        row.recipe_id,
        row.steps_done,
        row.rounds_done,
        now.toISOString(),
        row.grid_showing,
        row.timers,
      );
    }
    const idleFrom = row.idle_from === null ? now : new Date(row.idle_from as string);
    const agesOutAt = new Date(idleFrom.getTime() + sessionAgeOutMs);
    if (now >= agesOutAt) {
      endSession(agesOutAt);
      return undefined;
    }
    return {
      recipeId: row.recipe_id as string,
      stepsDone: JSON.parse(row.steps_done as string),
      roundsDone: Number(row.rounds_done),
      idleFrom,
      gridShowing: row.grid_showing === 1,
      timers: JSON.parse(row.timers as string),
    };
  }

  function ageOutPlan(now: Date) {
    dateUndatedPlanEntries.run(now.toISOString());
    const planAgeMs = defaultValue("plan age days") * dayMs;
    ageOutPlanEntries.run(new Date(now.getTime() - planAgeMs).toISOString());
  }

  function onHand(ingredientKey: string, today: string): boolean {
    return isOnHand(
      ingredient(ingredientKey),
      selectPutOn.get(ingredientKey)?.put_on as PutOn,
      today,
      defaultValue("fresh shelf life days"),
    );
  }

  function lastDay(ingredientKey: string): string | undefined {
    return lastDayOnHand(
      ingredient(ingredientKey),
      selectPutOn.get(ingredientKey)?.put_on as PutOn,
      defaultValue("fresh shelf life days"),
    );
  }

  function changePantry(ingredientKey: string, putOn: string | null, at: Date) {
    inTransaction(() => {
      replacePantryRow.run(ingredientKey, putOn);
      replaceLatestChange.run(ingredientKey, at.toISOString());
    });
  }

  function putOnHand(ingredientKey: string, at: Date) {
    changePantry(ingredientKey, dayOf(at), at);
  }

  function takeOut(ingredientKey: string, at: Date) {
    changePantry(ingredientKey, null, at);
  }

  function putIngredient(ingredient: Ingredient) {
    inTransaction(() => {
      insertIngredient.run(ingredient.key, JSON.stringify(ingredient));
      addMissingShops.run();
    });
  }

  // Says why these recipes can't be deleted together, if they can't.
  function deletionRefusal(ids: string[], at: Date): string | undefined {
    return inTransaction(() => {
      ageOutPlan(at);
      const cookedRecipeId = session(at)?.recipeId;
      const held = recipes();
      const staying = held.filter(({ id }) => !ids.includes(id));
      for (const { id, source } of held) {
        if (!ids.includes(id)) continue;
        const name = source.name.english;
        if (id === cookedRecipeId) return `${name} is being cooked`;
        if (selectPlanEntry.get(id) !== undefined) return `${name} is planned`;
        const user = staying.find((recipe) =>
          recipe.source.ingredients.some(({ subRecipeId }) => subRecipeId === id),
        );
        if (user !== undefined) return `${user.source.name.english} uses ${name}`;
      }
    });
  }

  return {
    putIngredient,
    ingredient,
    editIngredient(key: string, owner: OwnerHalf, at: Date) {
      inTransaction(() => {
        const held = ingredient(key);
        if (held === undefined) return;
        if (isDeepStrictEqual({ staple: false, ...held.owner }, owner)) return;
        if (owner.staple && !held.owner?.staple) {
          // As a staple, the row of fresh food that has left would read as on hand or flagged out.
          const heldWithShop = { ...held, owner: { staple: false, ...held.owner, shop: "any" } };
          const putOn = selectPutOn.get(key)?.put_on as PutOn;
          const shelfLifeDays = defaultValue("fresh shelf life days");
          if (!isOnHand(heldWithShop, putOn, dayOf(at), shelfLifeDays)) deletePantryRow.get(key);
        }
        insertIngredient.run(key, JSON.stringify({ ...held, owner }));
        insertInput.run("ingredient edited", at.toISOString());
      });
    },
    shops(): Shop[] {
      return selectShops.all().map((row) => ({ id: row.id as string, name: row.name as string }));
    },
    // Takes every shop, in the owner's order, new ones included.
    saveShops(shops: Shop[]) {
      inTransaction(() => {
        for (const [index, { id, name }] of shops.entries()) replaceShop.run(id, name, index + 1);
      });
    },
    onHand,
    lastDayOnHand: lastDay,
    putOnHand,
    takeOut,
    // Applies taps in the order made; one older than its ingredient's latest change or tap is ignored.
    applyTaps(taps: Tap[]) {
      inTransaction(() => {
        const tapsOldestFirst = taps.toSorted(
          (first, second) => first.at.getTime() - second.at.getTime(),
        );
        for (const { kind, ingredientKey, at } of tapsOldestFirst) {
          if (!ingredient(ingredientKey)?.owner?.shop) continue;
          if (selectLaterChange.get(ingredientKey, at.toISOString())) continue;
          replaceLatestChange.run(ingredientKey, at.toISOString());
          const putsOnHand = putsOnHandByTapKind[kind];
          if (onHand(ingredientKey, dayOf(at)) === putsOnHand) continue;
          if (putsOnHand) putOnHand(ingredientKey, at);
          else takeOut(ingredientKey, at);
          insertInput.run(kind, at.toISOString());
        }
      });
    },
    // Applies what the assistant says, and answers with the keys of the ingredients it changed. Unlike
    // a tap, it dates again the food that is on hand, and flags out a staple never put on hand.
    applyAssistantChanges(putOnHandKeys: string[], takeOutKeys: string[], at: Date): string[] {
      return inTransaction(() => {
        const standingOf = (key: string) => {
          const isOn = onHand(key, dayOf(at));
          const putOn = selectPutOn.get(key)?.put_on as PutOn;
          return {
            isOn,
            lastDay: isOn && lastDay(key),
            isFlaggedOut: isFlaggedOut(ingredient(key), putOn),
          };
        };
        const changedKeys: string[] = [];
        const applyAndLog = (key: string, change: typeof putOnHand, kind: InputKind) => {
          const standingBefore = standingOf(key);
          change(key, at);
          if (isDeepStrictEqual(standingOf(key), standingBefore)) return;
          insertInput.run(kind, at.toISOString());
          changedKeys.push(key);
        };
        for (const key of putOnHandKeys) applyAndLog(key, putOnHand, "assistant put on hand");
        for (const key of takeOutKeys) {
          const { staple } = ingredient(key)?.owner ?? {};
          applyAndLog(key, takeOut, staple ? "assistant flagged out" : "assistant took out");
        }
        return changedKeys;
      });
    },
    flaggedOut(): string[] {
      return selectPantry
        .all()
        .map((row) => ({ key: row.ingredient_key as string, putOn: row.put_on as PutOn }))
        .filter(({ key, putOn }) => isFlaggedOut(ingredient(key), putOn))
        .map(({ key }) => key);
    },
    excludedFoods,
    // Recipes already held are not searched for it.
    excludeFood(name: string) {
      const food = plainText(name);
      if (food !== "") insertExcludedFood.run(food);
    },
    allowFood(food: string) {
      deleteExcludedFood.run(food);
    },
    // Takes the name of an equipment kind or a utensil, as Kitchen lists it.
    isOwned(name: string): boolean {
      return selectNotOwned.get(name) === undefined;
    },
    setOwned(name: string, owned: boolean, at: Date) {
      inTransaction(() => {
        const { changes } = (owned ? deleteNotOwned : insertNotOwned).run(name);
        if (changes > 0)
          insertInput.run(owned ? "marked owned" : "marked not owned", at.toISOString());
      });
    },
    ingredients(): Ingredient[] {
      return selectIngredients.all().map((row) => JSON.parse(row.ingredient as string));
    },
    importRecipe,
    // Imports a recipe the owner approved in review, with the ingredients and vocabulary it brings, or
    // says why not. replacedVersion is the contentHash of the held recipe the review showed as
    // replaced; without it, a recipe the store holds already is left as it is.
    approveRecipe(
      { recipe: document, newIngredients, newVocabulary }: Omit<ReadRecipe, "replaces">,
      at: Date,
      replacedVersion?: string,
    ): string | undefined {
      return inTransaction(() => {
        const heldRow = selectRecipe.get(document.id);
        if (heldRow !== undefined) {
          const held = JSON.parse(heldRow.document as string);
          if (replacedVersion === undefined || isDeepStrictEqual(held, document)) return;
          if (session(at)?.recipeId === document.id) {
            return "it is being cooked: review it again once the session ends";
          }
          if (contentHash(held) !== replacedVersion) {
            return "it was corrected since you reviewed this: start again from its page";
          }
          deleteTrailToRecipe.run(document.id);
        }
        newIngredients.forEach(putIngredient);
        for (const entry of newVocabulary) {
          if (selectVocabularyEntry.get(vocabularyKey(entry)) !== undefined) continue;
          insertVocabularyEntry.run(vocabularyKey(entry), JSON.stringify(entry));
        }
        const broken = importRecipe(document);
        if (broken.length > 0) throw new Error(`${document.id} breaks ${broken.join(", ")}`);
        const kind = heldRow === undefined ? "recipe imported" : "recipe corrected";
        insertInput.run(kind, at.toISOString());
      });
    },
    recipe(id: string): RecipeDocument | undefined {
      const row = selectRecipe.get(id);
      return row && JSON.parse(row.document as string);
    },
    recipes,
    timesCooked(recipeId: string): number {
      return Number(countCookedSessions.get(recipeId)?.count);
    },
    deletionRefusal,
    // Deletes every recipe named, or none and answers false. An id the store doesn't hold is skipped.
    deleteRecipes(ids: string[], at: Date): boolean {
      return inTransaction(() => {
        if (deletionRefusal(ids, at) !== undefined) return false;
        for (const { id } of recipes().filter((recipe) => ids.includes(recipe.id))) {
          deleteTrailToRecipe.run(id);
          deleteRecipe.run(id);
          deleteRecipeCookedSessions.run(id);
          insertInput.run("recipe deleted", at.toISOString());
        }
        return true;
      });
    },
    planRecipe(recipeId: string, at: Date, multiplier = 1): boolean {
      if (!multipliers.includes(multiplier) || selectRecipe.get(recipeId) === undefined) {
        return false;
      }
      inTransaction(() => {
        ageOutPlan(at);
        upsertPlanEntry.run(recipeId, multiplier, at.toISOString());
        insertInput.run("recipe planned", at.toISOString());
      });
      return true;
    },
    // Answers undefined once it has planned the recipe. Unlike planRecipe, it leaves one already planned
    // as it is, and answers with its multiplier.
    planForAssistant(recipeId: string, at: Date, multiplier: number): number | undefined {
      return inTransaction(() => {
        ageOutPlan(at);
        // Ends a lapsed session, which takes its dish off the plan.
        session(at);
        const planned = selectPlanEntry.get(recipeId);
        if (planned !== undefined) return Number(planned.multiplier);
        upsertPlanEntry.run(recipeId, multiplier, at.toISOString());
        insertInput.run("assistant planned", at.toISOString());
      });
    },
    removeFromPlan(recipeId: string, at: Date) {
      inTransaction(() => {
        ageOutPlan(at);
        const openSession = session(at);
        if (selectPlanEntry.get(recipeId) === undefined) return;
        if (openSession?.recipeId === recipeId) {
          if (openSession.stepsDone.length > 0) endSession(at);
          deleteSession.run();
          deleteTrail.run();
        }
        deletePlanEntry.run(recipeId);
        insertInput.run("recipe removed", at.toISOString());
      });
    },
    plan(now: Date): PlanEntry[] {
      ageOutPlan(now);
      return selectPlan.all().map((row) => ({
        recipe: JSON.parse(row.document as string),
        multiplier: Number(row.multiplier),
      }));
    },
    session,
    saveSession({ recipeId, stepsDone, roundsDone, idleFrom, gridShowing, timers }: Session) {
      replaceSession.run(
        recipeId,
        JSON.stringify(stepsDone),
        roundsDone,
        idleFrom.toISOString(),
        gridShowing ? 1 : 0,
        JSON.stringify(timers ?? []),
      );
    },
    endSession,
    endSessionFromPhone(at: Date) {
      inTransaction(() => {
        if (session(at) && endSession(at))
          insertInput.run("session ended from the phone", at.toISOString());
      });
    },
    defaults(): Defaults {
      return Object.fromEntries(defaultNames.map((name) => [name, defaultValue(name)])) as Defaults;
    },
    setDefaults(defaults: Defaults, at: Date) {
      inTransaction(() => {
        for (const name of defaultNames) {
          const { changes } = updateDefault.run(defaults[name], name, defaults[name]);
          if (changes > 0) insertInput.run("default changed", at.toISOString());
        }
      });
    },
    recordBatteryMillivolts(millivolts: number) {
      updateBattery.run(millivolts);
    },
    batteryLow(): boolean {
      const millivolts = selectBattery.get()?.battery_millivolts;
      return typeof millivolts === "number" && millivolts < lowBatteryMillivolts;
    },
    opened(): Opened {
      const row = selectOpened.get();
      if (row === undefined) return undefined;
      if (row.screen === "session start") {
        return row.recipe_id === null
          ? undefined
          : { screen: "session start", recipeId: row.recipe_id as string };
      }
      return { screen: "session ended" };
    },
    saveOpened(opened: Opened) {
      if (opened === undefined) deleteOpened.run();
      else replaceOpened.run(opened.screen, "recipeId" in opened ? opened.recipeId : null);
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
    vocabulary(): HeldEntry[] {
      return selectVocabulary.all().map(heldEntryFrom);
    },
    loadVocabulary(entries: VocabularyEntry[]) {
      inTransaction(() => {
        if (selectVocabulary.get() !== undefined) {
          throw new Error("The store already holds a vocabulary");
        }
        for (const entry of entries) {
          insertVocabularyEntry.run(vocabularyKey(entry), JSON.stringify(entry));
        }
      });
    },
    correctVocabularyEntry(
      heldAs: VocabularyEntry,
      correct: (heldEntry: HeldEntry) => HeldEntry,
    ): boolean {
      return inTransaction(() => {
        const row = selectVocabularyEntry.get(vocabularyKey(heldAs));
        if (row === undefined) return false;
        const { known, ...entry } = correct(heldEntryFrom(row));
        updateVocabularyEntry.run(
          vocabularyKey(entry),
          JSON.stringify(entry),
          known ? 1 : 0,
          vocabularyKey(heldAs),
        );
        return true;
      });
    },
    markWordKnown(heldAs: VocabularyEntry, at: Date): boolean {
      return inTransaction(() => {
        const { changes } = markVocabularyEntryKnown.run(vocabularyKey(heldAs));
        if (changes > 0) insertInput.run("word marked known", at.toISOString());
        return changes > 0;
      });
    },
    unmarkWordKnown(heldAs: VocabularyEntry) {
      unmarkVocabularyEntryKnown.run(vocabularyKey(heldAs));
    },
    pushTrail,
    popTrail(): TrailEntry | undefined {
      const row = popTrailEntry.get();
      return row && JSON.parse(row.entry as string);
    },
    clearTrail() {
      deleteTrail.run();
    },
    undoSessionEnd({
      recipeId,
      multiplier,
      plannedAt,
      firstPlannedAt,
      usedUp,
      cookedSessionId,
    }: SessionEndTrailEntry) {
      if (cookedSessionId !== undefined) deleteCookedSession.run(cookedSessionId);
      putBackPlanEntry.run(recipeId, multiplier, plannedAt ?? null, firstPlannedAt ?? null);
      for (const { ingredientKey, putOn } of usedUp ?? []) {
        putBackPantryRow.run(ingredientKey, putOn);
      }
    },
    mintToken(): string {
      const token = randomToken();
      replaceTerminal.run(tokenHash(token));
      return token;
    },
    acceptsToken(token: string): boolean {
      return selectTokenHash.get(tokenHash(token)) !== undefined;
    },
    // Cancels the key made before it.
    makeAssistantKey(): string {
      const key = randomToken();
      replaceAssistantKey.run(tokenHash(key));
      return key;
    },
    acceptsAssistantKey(key: string): boolean {
      return selectAssistantKeyHash.get(tokenHash(key)) !== undefined;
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

// Text as it is compared: in lower case, with single spaces.
export const plainText = (text: string) => text.trim().split(/\s+/).join(" ").toLowerCase();

function vocabularyKey(entry: VocabularyEntry) {
  return "word" in entry ? plainText(entry.word) : `no amount: ${entry.noAmountIngredientKey}`;
}

function heldEntryFrom(row: Record<string, unknown>): HeldEntry {
  return { ...JSON.parse(row.entry as string), known: row.known === 1 };
}

function randomToken() {
  return randomBytes(32).toString("base64url");
}

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function readFixture(path: string) {
  return JSON.parse(readFileSync(new URL(path, fixtureDirectory), "utf8"));
}

export function restoreStore(dump: string, storePath: string) {
  if (existsSync(storePath)) throw new Error(`${storePath} already holds a store`);
  if (!dump.trimEnd().endsWith("COMMIT;")) throw new Error("the dump does not end in COMMIT;");
  mkdirSync(dirname(storePath), { recursive: true });
  const database = new DatabaseSync(storePath);
  try {
    database.exec(dump);
    database.close();
    openStore(storePath).close();
  } catch (error) {
    if (database.isOpen) database.close();
    rmSync(storePath, { force: true });
    throw error;
  }
}

export function storeCounts(storePath: string) {
  const database = new DatabaseSync(storePath, { readOnly: true, timeout: lockWaitMs });
  const count = (table: string) =>
    Number(database.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count);
  const counts = {
    recipes: count("recipes"),
    vocabulary: count("vocabulary"),
  };
  database.close();
  return counts;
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
    const recipe = readFixture(`recipes/${file}`);
    const broken = store.importRecipe(recipe);
    // The owner may exclude a food that a fixture recipe already held names.
    const isHeld = store.recipe(recipe.id) !== undefined;
    if (broken.some((rule) => !isHeld || rule !== "no excluded food"))
      throw new Error(`${file} breaks ${broken.join(", ")}`);
  }
  if (store.vocabulary().length === 0) store.loadVocabulary(readFixture("vocabulary.json"));
  return store;
}
