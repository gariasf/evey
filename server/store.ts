import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { hasOnlyServingLeft } from "./conductor.ts";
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
  equipmentKindNamed,
  equipmentKinds,
  equipmentName,
  type Ingredient,
  type LocalNameField,
  type LocalNames,
  type OwnerHalf,
  type RecipeDocument,
  type Rule,
  type ShownIngredient,
} from "./recipe.ts";
import type { ReadRecipe } from "./recipe-import.ts";

const fixtureDirectory = new URL("../fixtures/store/", import.meta.url);
const defaultFixtureStorePath = fileURLToPath(
  new URL("../data/fixture-store.sqlite", import.meta.url),
);

const lockWaitMs = 5_000;
const sessionAgeOutMs = 12 * 60 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;

export type Store = ReturnType<typeof openStore>;
export type DishProgress = {
  recipeId: string;
  stepsDone: string[];
  roundsDone: number;
};
export type DishVersion = { recipeId: string; multiplier: number; recipeVersion: string };
export type StepReference = { recipeId: string; stepId: string };
// What only a batch session keeps: every dish not removed since, as it was when the session started,
// each Next with its ISO time, and what the conductor answered when it chose the step on screen. An
// older session has no waiting.
export type BatchSessionRecord = {
  dishes: PlanEntry[];
  presses: (StepReference & { at: string })[];
  upcoming: StepReference[];
  waiting?: StepReference[];
  // The walk-away step whose wait the one on screen comes after.
  follows?: StepReference;
};
// Its own progress is that of the dish on screen, and stepId that dish's current step.
export type SessionProgress = DishProgress & {
  stepId?: string | null;
  otherDishes?: DishProgress[];
  batchSession?: BatchSessionRecord;
};
export type Session = SessionProgress & { idleFrom: Date; gridShowing?: boolean };
export type Shown = {
  home?: boolean;
  // The batch row is Move's first stop, before the planned recipes.
  batchRow?: boolean;
  plannedRecipeIds?: string[];
  batchStart?: DishVersion[];
  recipeId?: string;
  multiplier?: number;
  recipeVersion?: string;
  stepId?: string;
  roundsDone?: number;
  grid?: boolean;
};
type EndedDish = DishProgress & {
  multiplier: number;
  plannedAt?: string | null;
  firstPlannedAt?: string | null;
  usedUp?: { ingredientKey: string; putOn: string | null }[];
  cookedSessionId?: number;
};
type SessionEnd = { undoes: "session end"; otherDishes?: EndedDish[] } & EndedDish;
// A dish's last step done, in a session that went on without it.
type DishEnd = { undoes: "dish end"; otherDishes?: DishProgress[] } & EndedDish;
type StepDone = { undoes: "step done"; otherDishes?: DishProgress[] } & DishProgress;
export type TrailEntry = (StepDone | DishEnd | SessionEnd) & {
  stepId?: string | null;
  batchSession?: BatchSessionRecord;
  idleFrom?: string | null;
};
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
  "assistant imported",
  "count changed",
  "batch session started",
  "additions changed",
  "ingredient added",
  "assistant added",
  "assistant linked",
  "assistant separated",
  "ingredient separated",
  "assistant named",
  "second name changed",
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
// What the owner changes on a recipe's page. The other additions change by a correction.
export const changeableAdditions = [
  "batchRating",
  "handsOnMinutes",
  "utensils",
  "airFryerNote",
  "keepTime",
  "servings",
  "tip",
] as const;
export type ChangeableAdditions = Pick<
  RecipeDocument["additions"],
  (typeof changeableAdditions)[number]
>;
// "session ended" shows home, where a long Move can still reopen the session that just ended.
export type Opened =
  | { screen: "session start"; recipeId: string }
  | { screen: "batch start" }
  | { screen: "session ended" }
  | undefined;
export const multipliers = [1, 2, 3, 4, 5, 6];
export const defaultNames = ["plan age days", "fresh shelf life days"] as const;
export type DefaultName = (typeof defaultNames)[number];
export type Defaults = Record<DefaultName, number>;
export const largestDefault = 365;
const lowBatteryMillivolts = 3490;
const emptyOwnerHalf = {
  shop: undefined,
  staple: false,
  shelfLifeDays: undefined,
} satisfies Record<keyof OwnerHalf, unknown>;
const emptyLocalNames = {
  catalanName: undefined,
  spanishName: undefined,
} satisfies Record<keyof LocalNames, unknown>;

export function progressOf(dish: DishProgress): DishProgress {
  const { recipeId, stepsDone, roundsDone } = dish;
  return { recipeId, stepsDone, roundsDone };
}

export function dishesOf(session: SessionProgress): DishProgress[] {
  return [progressOf(session), ...(session.otherDishes ?? [])];
}

export function isBeingCooked(session: SessionProgress | undefined, recipeId: string): boolean {
  return session !== undefined && dishesOf(session).some((dish) => dish.recipeId === recipeId);
}

function hasStarted({ stepsDone, roundsDone }: DishProgress): boolean {
  return stepsDone.length > 0 || roundsDone > 0;
}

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
    CREATE TABLE IF NOT EXISTS trail (id INTEGER PRIMARY KEY, entry TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pantry (ingredient_key TEXT PRIMARY KEY, put_on TEXT);
    CREATE TABLE IF NOT EXISTS pantry_changes (ingredient_key TEXT PRIMARY KEY, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS other_names (ingredient_key TEXT PRIMARY KEY, shown_key TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS second_name (id INTEGER PRIMARY KEY, field TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS not_owned (name TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS kitchen_counts (counted TEXT PRIMARY KEY, count INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS cooked_sessions (id INTEGER PRIMARY KEY, recipe_id TEXT NOT NULL, cooked_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS shops (id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL);
    INSERT OR IGNORE INTO defaults (name, value) VALUES ('plan age days', 7), ('fresh shelf life days', 5);
    INSERT OR IGNORE INTO kitchen_counts (counted, count) VALUES ('burners', 4);
  `);
  // A kind an older evey marked not owned starts at 0.
  const addMissingCount = database.prepare(
    "INSERT OR IGNORE INTO kitchen_counts (counted, count) SELECT ?, NOT EXISTS (SELECT 1 FROM not_owned WHERE name = ?)",
  );
  for (const kind of Object.keys(equipmentKinds)) addMissingCount.run(kind, equipmentName(kind));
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
  addColumnIfMissing("session", "step_id", "TEXT");
  addColumnIfMissing("session", "other_dishes", "TEXT NOT NULL DEFAULT '[]'");
  addColumnIfMissing("session", "batch_session", "TEXT");
  addColumnIfMissing("terminal", "battery_millivolts", "INTEGER");
  addColumnIfMissing("terminal", "old_firmware_since", "TEXT");
  database.exec(`
    DELETE FROM opened WHERE screen IN ('put away', 'leftover detail');
    DELETE FROM trail WHERE id <= (SELECT max(id) FROM trail WHERE json_extract(entry, '$.leftoverId') IS NOT NULL);
    DELETE FROM trail WHERE json_extract(entry, '$.undoes') = 'word marked known';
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
  database.exec(
    `UPDATE recipes SET document = json_remove(document, '$.additions.category', '$.additions.sessionOrdering')
    WHERE json_extract(document, '$.additions.category') IS NOT NULL
      OR json_extract(document, '$.additions.sessionOrdering') IS NOT NULL`,
  );
  const insertIngredient = database.prepare(
    "INSERT OR REPLACE INTO ingredients (key, ingredient) VALUES (?, ?)",
  );
  const selectIngredient = database.prepare("SELECT ingredient FROM ingredients WHERE key = ?");
  const selectIngredients = database.prepare("SELECT key FROM ingredients ORDER BY key");
  const selectShownKey = database.prepare(
    "SELECT shown_key FROM other_names WHERE ingredient_key = ?",
  );
  const selectOtherNames = database.prepare(
    `WITH RECURSIVE linked(key) AS (
      SELECT ingredient_key FROM other_names WHERE shown_key = ?
      UNION SELECT ingredient_key FROM other_names JOIN linked ON shown_key = linked.key
    ) SELECT ingredient FROM ingredients JOIN linked USING (key) ORDER BY key`,
  );
  const insertOtherName = database.prepare(
    "INSERT INTO other_names (ingredient_key, shown_key) VALUES (?, ?)",
  );
  const deleteOtherName = database.prepare("DELETE FROM other_names WHERE ingredient_key = ?");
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
    `DELETE FROM plan WHERE planned_at <= ? AND recipe_id NOT IN (
      SELECT recipe_id FROM session
      UNION SELECT json_extract(value, '$.recipeId') FROM session, json_each(other_dishes)
    )`,
  );
  // An older store's timers column must keep its value, so the row is never replaced whole.
  const upsertSession = database.prepare(
    `INSERT INTO session (id, recipe_id, steps_done, rounds_done, step_id, other_dishes, batch_session, idle_from, grid_showing)
    VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET recipe_id = excluded.recipe_id, steps_done = excluded.steps_done,
      rounds_done = excluded.rounds_done, step_id = excluded.step_id,
      other_dishes = excluded.other_dishes, batch_session = excluded.batch_session, idle_from = excluded.idle_from, grid_showing = excluded.grid_showing`,
  );
  const selectSession = database.prepare("SELECT * FROM session");
  const deleteSession = database.prepare("DELETE FROM session");
  const replaceOpened = database.prepare(
    "INSERT OR REPLACE INTO opened (id, screen, recipe_id) VALUES (1, ?, ?)",
  );
  const selectOpened = database.prepare("SELECT screen, recipe_id FROM opened");
  const deleteOpened = database.prepare("DELETE FROM opened");
  const selectSecondName = database.prepare("SELECT field FROM second_name");
  const replaceSecondName = database.prepare(
    "INSERT OR REPLACE INTO second_name (id, field) VALUES (1, ?)",
  );
  const deleteSecondName = database.prepare("DELETE FROM second_name");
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
  const keepOldFirmwareSince = database.prepare(
    "UPDATE terminal SET old_firmware_since = ? WHERE old_firmware_since IS NULL",
  );
  const clearOldFirmwareSince = database.prepare("UPDATE terminal SET old_firmware_since = NULL");
  const selectOldFirmwareSince = database.prepare("SELECT old_firmware_since FROM terminal");
  const replaceFrame = database.prepare("INSERT OR REPLACE INTO frames (id, shown) VALUES (?, ?)");
  const selectFrame = database.prepare("SELECT shown FROM frames WHERE id = ?");
  const selectLastSequence = database.prepare(
    "SELECT last_sequence FROM terminal WHERE token_hash = ?",
  );
  const updateLastSequence = database.prepare(
    "UPDATE terminal SET last_sequence = ? WHERE token_hash = ?",
  );
  const insertInput = database.prepare("INSERT INTO inputs (kind, at) VALUES (?, ?)");
  const insertTrailEntry = database.prepare("INSERT INTO trail (entry) VALUES (?)");
  const trimTrail = database.prepare(
    "DELETE FROM trail WHERE id <= (SELECT max(id) FROM trail) - ?",
  );
  const popTrailEntry = database.prepare(
    "DELETE FROM trail WHERE id = (SELECT max(id) FROM trail) RETURNING entry",
  );
  const selectLastTrailEntry = database.prepare("SELECT entry FROM trail ORDER BY id DESC LIMIT 1");
  const deleteTrail = database.prepare("DELETE FROM trail");
  // Entries older than the recipe's go too, or undoing would skip to them.
  const deleteTrailToRecipe = database.prepare(
    `DELETE FROM trail WHERE id <= (
      SELECT max(id) FROM trail WHERE json_extract(entry, '$.recipeId') = ?1
        OR ?1 IN (SELECT json_extract(value, '$.recipeId') FROM json_each(entry, '$.otherDishes'))
    )`,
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
  const selectLatestChange = database.prepare(
    "SELECT max(at) AS at FROM pantry_changes WHERE ingredient_key IN (?, ?)",
  );
  const deleteLatestChange = database.prepare(
    "DELETE FROM pantry_changes WHERE ingredient_key = ?",
  );
  const selectLaterChange = database.prepare(
    "SELECT 1 FROM pantry_changes WHERE ingredient_key = ? AND at > ?",
  );
  const deletePantryRow = database.prepare(
    "DELETE FROM pantry WHERE ingredient_key = ? RETURNING put_on",
  );
  // Never brings back food taken out since: the max of null and a day is null.
  const putBackPantryRow = database.prepare(
    `INSERT INTO pantry (ingredient_key, put_on) VALUES (?, ?)
    ON CONFLICT (ingredient_key) DO UPDATE SET put_on = max(put_on, excluded.put_on)`,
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
  const selectCounts = database.prepare(
    "SELECT counted, count FROM kitchen_counts ORDER BY counted",
  );
  const updateCount = database.prepare(
    "UPDATE kitchen_counts SET count = ? WHERE counted = ? AND count != ?",
  );

  // The key of the ingredient evey shows for this one: its own, unless it is another's other name.
  function shownKey(key: string): string {
    const link = selectShownKey.get(key);
    return link === undefined ? key : shownKey(link.shown_key as string);
  }

  // The ingredient held under this very key, another's other name included.
  function ingredientWithKey(key: string): Ingredient | undefined {
    const row = selectIngredient.get(key);
    return row && JSON.parse(row.ingredient as string);
  }

  // The ingredient evey shows for this key. Its units stay those of the key, since a recipe's amounts
  // are written in them.
  function ingredient(key: string): ShownIngredient | undefined {
    const stayingKey = shownKey(key);
    const shown = ingredientWithKey(stayingKey);
    const otherNames = selectOtherNames
      .all(stayingKey)
      .map((row): Ingredient => JSON.parse(row.ingredient as string));
    if (shown === undefined || otherNames.length === 0) return shown;
    return { ...shown, units: ingredientWithKey(key)?.units, otherNames };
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

  // An ingredient that joined since the document was read stays as it is.
  function joinCorpus(document: RecipeDocument, newIngredients: Ingredient[]) {
    newIngredients.filter(({ key }) => ingredient(key) === undefined).forEach(putIngredient);
    const broken = importRecipe(document);
    if (broken.length > 0) throw new Error(`${document.id} breaks ${broken.join(", ")}`);
  }

  function recipes(): RecipeDocument[] {
    return selectRecipes.all().map((row) => JSON.parse(row.document as string));
  }

  function defaultValue(name: string): number {
    return Number(selectDefault.get(name)?.value);
  }

  function secondNameField(): LocalNameField | undefined {
    return selectSecondName.get()?.field as LocalNameField | undefined;
  }

  // How many of each equipment kind the kitchen has, by kind, and how many "burners".
  function counts(): Record<string, number> {
    return Object.fromEntries(
      selectCounts.all().map((row) => [row.counted as string, Number(row.count)]),
    );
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

  function savedSession() {
    const row = selectSession.get();
    if (row === undefined) return undefined;
    return {
      recipeId: row.recipe_id as string,
      stepsDone: JSON.parse(row.steps_done as string) as string[],
      roundsDone: Number(row.rounds_done),
      stepId: row.step_id as string | null,
      otherDishes: JSON.parse(row.other_dishes as string) as DishProgress[],
      batchSession: row.batch_session
        ? (JSON.parse(row.batch_session as string) as BatchSessionRecord)
        : undefined,
      idleFrom: row.idle_from as string | null,
      gridShowing: row.grid_showing === 1,
    };
  }

  function saveSession(session: Session) {
    upsertSession.run(
      session.recipeId,
      JSON.stringify(session.stepsDone),
      session.roundsDone,
      session.stepId ?? null,
      JSON.stringify(session.otherDishes ?? []),
      session.batchSession ? JSON.stringify(session.batchSession) : null,
      session.idleFrom.toISOString(),
      session.gridShowing ? 1 : 0,
    );
  }

  function recipe(id: string): RecipeDocument | undefined {
    const row = selectRecipe.get(id);
    return row && JSON.parse(row.document as string);
  }

  function withPlanEntry(dish: DishProgress): EndedDish {
    const planEntry = selectPlanEntry.get(dish.recipeId);
    return {
      ...dish,
      multiplier: Number(planEntry?.multiplier ?? 1),
      plannedAt: planEntry?.planned_at as string | null | undefined,
      firstPlannedAt: planEntry?.first_planned_at as string | null | undefined,
    };
  }

  function endDish(dish: DishProgress, at: Date, cooked: boolean): EndedDish | undefined {
    const document = recipe(dish.recipeId);
    if (document === undefined) return undefined;
    const plannedDish = withPlanEntry(dish);
    deletePlanEntry.run(dish.recipeId);
    // The recipe's own key is kept, since a link can come or go before a long Move takes the end back.
    const usedUp = freshIngredientKeys(document, ingredient).flatMap((ingredientKey) => {
      const pantryKey = shownKey(ingredientKey);
      if (selectLaterChange.get(pantryKey, at.toISOString())) return [];
      replaceLatestChange.run(pantryKey, at.toISOString());
      const pantryRow = deletePantryRow.get(pantryKey);
      return pantryRow ? [{ ingredientKey, putOn: pantryRow.put_on as string | null }] : [];
    });
    const cookedSessionId = cooked
      ? Number(insertCookedSession.run(document.id, at.toISOString()).lastInsertRowid)
      : undefined;
    return { ...plannedDish, usedUp, cookedSessionId };
  }

  // cooked says that the session was taken to its last step. Otherwise the dish on screen counts as
  // cooked with only its serving left, and a batch session's dish that was not started stays planned.
  function endSession(at: Date, { cooked = false } = {}): boolean {
    return inTransaction(() => {
      const saved = savedSession();
      if (saved === undefined) return false;
      deleteSession.run();
      const { stepId, batchSession, idleFrom } = saved;
      const recipeOnScreen = recipe(saved.recipeId);
      const onlyServingLeft =
        recipeOnScreen !== undefined &&
        saved.stepsDone.length > 0 &&
        hasOnlyServingLeft(recipeOnScreen, saved.stepsDone, stepId);
      const [dishOnScreen, ...otherDishes] = dishesOf(saved)
        .map((dish, position) =>
          batchSession && !cooked && !hasStarted(dish)
            ? withPlanEntry(dish)
            : endDish(dish, at, cooked || (onlyServingLeft && position === 0)),
        )
        .filter((dish) => dish !== undefined);
      if (dishOnScreen === undefined) return false;
      pushTrail({
        undoes: "session end",
        ...dishOnScreen,
        stepId,
        otherDishes,
        batchSession,
        idleFrom,
      });
      return true;
    });
  }

  function session(now: Date): Session | undefined {
    const saved = savedSession();
    if (saved === undefined) return undefined;
    const idleFrom = saved.idleFrom === null ? now : new Date(saved.idleFrom);
    const openSession = { ...saved, idleFrom };
    if (saved.idleFrom === null) saveSession(openSession);
    const agesOutAt = new Date(idleFrom.getTime() + sessionAgeOutMs);
    if (now >= agesOutAt) {
      endSession(agesOutAt);
      return undefined;
    }
    return openSession;
  }

  function ageOutPlan(now: Date) {
    dateUndatedPlanEntries.run(now.toISOString());
    const planAgeMs = defaultValue("plan age days") * dayMs;
    ageOutPlanEntries.run(new Date(now.getTime() - planAgeMs).toISOString());
  }

  function putOnPlan(recipeId: string, multiplier: number, at: Date) {
    // Bringing back a dish that ended would take over its new plan entry, and its next end remove it.
    if (selectPlanEntry.get(recipeId) === undefined) deleteTrailToRecipe.run(recipeId);
    upsertPlanEntry.run(recipeId, multiplier, at.toISOString());
  }

  function putOnOf(ingredientKey: string): PutOn {
    return selectPutOn.get(shownKey(ingredientKey))?.put_on as PutOn;
  }

  function onHand(ingredientKey: string, today: string): boolean {
    return isOnHand(
      ingredient(ingredientKey),
      putOnOf(ingredientKey),
      today,
      defaultValue("fresh shelf life days"),
    );
  }

  function lastDay(ingredientKey: string): string | undefined {
    return lastDayOnHand(
      ingredient(ingredientKey),
      putOnOf(ingredientKey),
      defaultValue("fresh shelf life days"),
    );
  }

  function changePantry(ingredientKey: string, putOn: string | null, at: Date) {
    const pantryKey = shownKey(ingredientKey);
    inTransaction(() => {
      replacePantryRow.run(pantryKey, putOn);
      replaceLatestChange.run(pantryKey, at.toISOString());
    });
  }

  function putOnHand(ingredientKey: string, at: Date) {
    changePantry(ingredientKey, dayOf(at), at);
  }

  function takeOut(ingredientKey: string, at: Date) {
    changePantry(ingredientKey, null, at);
  }

  function currentPutOn(ingredientKey: string, today: string): PutOn {
    const putOn = putOnOf(ingredientKey);
    if (onHand(ingredientKey, today)) return putOn ?? today;
    return isFlaggedOut(ingredient(ingredientKey), putOn) ? null : undefined;
  }

  function carryPutOn(ingredientKey: string, putOn: PutOn, today: string) {
    if (putOn === undefined) deletePantryRow.get(ingredientKey);
    else replacePantryRow.run(ingredientKey, putOn);
    // The day may be past the shelf life the food has under this name.
    if (putOn && !onHand(ingredientKey, today)) replacePantryRow.run(ingredientKey, today);
  }

  function putIngredient(ingredient: Ingredient) {
    inTransaction(() => {
      insertIngredient.run(ingredient.key, JSON.stringify(ingredient));
      addMissingShops.run();
    });
  }

  // Adds a food with a key evey doesn't hold, on hand from that day.
  function addIngredient(
    newIngredient: Ingredient,
    kind: "ingredient added" | "assistant added",
    at: Date,
  ) {
    inTransaction(() => {
      putIngredient(newIngredient);
      putOnHand(newIngredient.key, at);
      insertInput.run(kind, at.toISOString());
    });
  }

  // Says why these recipes can't be deleted together, if they can't.
  function deletionRefusal(ids: string[], at: Date): string | undefined {
    return inTransaction(() => {
      ageOutPlan(at);
      const openSession = session(at);
      const held = recipes();
      const staying = held.filter(({ id }) => !ids.includes(id));
      for (const { id, source } of held) {
        if (!ids.includes(id)) continue;
        const name = source.name.english;
        if (isBeingCooked(openSession, id)) return `${name} is being cooked`;
        if (selectPlanEntry.get(id) !== undefined) return `${name} is planned`;
        const user = staying.find((recipe) =>
          recipe.source.ingredients.some(({ subRecipeId }) => subRecipeId === id),
        );
        if (user !== undefined) return `${user.source.name.english} uses ${name}`;
      }
    });
  }

  return {
    inTransaction,
    putIngredient,
    addIngredient,
    ingredient,
    ingredientWithKey,
    shownKey,
    // Makes one ingredient only another name of a second, or answers false unless evey shows both.
    linkNames({ stayingKey, otherKey }: Record<"stayingKey" | "otherKey", string>, at: Date) {
      return inTransaction(() => {
        const isShown = (key: string) => shownKey(key) === key;
        if (stayingKey === otherKey || !isShown(stayingKey) || !isShown(otherKey)) return false;
        const today = dayOf(at);
        const putOns = [currentPutOn(stayingKey, today), currentPutOn(otherKey, today)];
        const laterDay = putOns
          .filter((putOn) => typeof putOn === "string")
          .sort()
          .at(-1);
        const latestChange = selectLatestChange.get(stayingKey, otherKey)?.at;
        insertOtherName.run(otherKey, stayingKey);
        deletePantryRow.get(otherKey);
        deleteLatestChange.run(otherKey);
        carryPutOn(stayingKey, laterDay ?? (putOns.includes(null) ? null : undefined), today);
        if (latestChange) replaceLatestChange.run(stayingKey, latestChange);
        insertInput.run("assistant linked", at.toISOString());
        return true;
      });
    },
    // Takes back the link that made an ingredient another's other name. It is then on hand, or out, as
    // the one was.
    separateNames(
      otherKey: string,
      kind: "assistant separated" | "ingredient separated",
      at: Date,
    ) {
      inTransaction(() => {
        const today = dayOf(at);
        const putOn = currentPutOn(otherKey, today);
        const latestChange = selectLatestChange.get(shownKey(otherKey), otherKey)?.at;
        if (deleteOtherName.run(otherKey).changes === 0) return;
        carryPutOn(otherKey, putOn, today);
        if (latestChange) replaceLatestChange.run(otherKey, latestChange);
        insertInput.run(kind, at.toISOString());
      });
    },
    // Changes the ingredient with this very key, whose own kind, shop and local names count again once
    // separated. A local name left out is taken away.
    editIngredient(
      key: string,
      { owner, ...localNames }: LocalNames & { owner: OwnerHalf },
      at: Date,
    ) {
      inTransaction(() => {
        const held = ingredientWithKey(key);
        if (held === undefined) return;
        // Fields only an older evey wrote stay as they are.
        const whole = {
          ...emptyLocalNames,
          ...held,
          owner: { ...emptyOwnerHalf, ...held.owner },
        };
        const edited = {
          ...whole,
          ...emptyLocalNames,
          ...localNames,
          owner: { ...whole.owner, ...emptyOwnerHalf, ...owner },
        };
        if (isDeepStrictEqual(whole, edited)) return;
        if (owner.staple && !held.owner?.staple) {
          // As a staple, the row of fresh food that has left would read as on hand or flagged out.
          const heldWithShop = { ...held, owner: { staple: false, ...held.owner, shop: "any" } };
          const putOn = putOnOf(key);
          const shelfLifeDays = defaultValue("fresh shelf life days");
          if (!isOnHand(heldWithShop, putOn, dayOf(at), shelfLifeDays)) deletePantryRow.get(key);
        }
        insertIngredient.run(key, JSON.stringify(edited));
        insertInput.run("ingredient edited", at.toISOString());
      });
    },
    // Sets the local names given, and leaves one not given as it is.
    setLocalNames(key: string, localNames: LocalNames, at: Date) {
      inTransaction(() => {
        const held = ingredientWithKey(key);
        const named = held && { ...held, ...localNames };
        if (named === undefined || isDeepStrictEqual(held, named)) return;
        insertIngredient.run(key, JSON.stringify(named));
        insertInput.run("assistant named", at.toISOString());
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
        for (const { kind, ingredientKey: tappedKey, at } of tapsOldestFirst) {
          const ingredientKey = shownKey(tappedKey);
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
          const putOn = putOnOf(key);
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
    counts,
    // Takes a key of counts().
    setCount(counted: string, count: number, at: Date) {
      inTransaction(() => {
        const { changes } = updateCount.run(count, counted, count);
        if (changes > 0) insertInput.run("count changed", at.toISOString());
      });
    },
    // Takes the name of an equipment kind or a utensil, as Kitchen lists it.
    isOwned(name: string): boolean {
      const kind = equipmentKindNamed(name);
      return kind === undefined ? selectNotOwned.get(name) === undefined : counts()[kind] > 0;
    },
    // Takes a utensil's name: an equipment kind is owned by its count.
    setOwned(name: string, owned: boolean, at: Date) {
      inTransaction(() => {
        const { changes } = (owned ? deleteNotOwned : insertNotOwned).run(name);
        if (changes > 0)
          insertInput.run(owned ? "marked owned" : "marked not owned", at.toISOString());
      });
    },
    // Every ingredient evey shows, by key.
    ingredients(): ShownIngredient[] {
      return selectIngredients
        .all()
        .map((row) => row.key as string)
        .filter((key) => key === shownKey(key))
        .flatMap((key) => ingredient(key) ?? []);
    },
    importRecipe,
    // Imports a recipe the owner approved in review, with the ingredients it brings, or
    // says why not. replacedVersion is the contentHash of the held recipe the review showed as
    // replaced; without it, a recipe the store holds already is left as it is.
    approveRecipe(
      { recipe: document, newIngredients }: Omit<ReadRecipe, "replaces">,
      at: Date,
      replacedVersion?: string,
    ): string | undefined {
      return inTransaction(() => {
        const heldRow = selectRecipe.get(document.id);
        if (heldRow !== undefined) {
          const held = JSON.parse(heldRow.document as string);
          if (replacedVersion === undefined || isDeepStrictEqual(held, document)) return;
          if (isBeingCooked(session(at), document.id)) {
            return "it is being cooked: review it again once the session ends";
          }
          if (contentHash(held) !== replacedVersion) {
            return "it was corrected since you reviewed this: start again from its page";
          }
          deleteTrailToRecipe.run(document.id);
        }
        joinCorpus(document, newIngredients);
        const kind = heldRow === undefined ? "recipe imported" : "recipe corrected";
        insertInput.run(kind, at.toISOString());
      });
    },
    // Replaces the additions the owner changes, removing each one left out, or says why not. It checks
    // neither their values nor the diet rules.
    changeAdditions(recipeId: string, changed: ChangeableAdditions, at: Date): string | undefined {
      return inTransaction(() => {
        const row = selectRecipe.get(recipeId);
        if (row === undefined) return "evey doesn't hold this recipe";
        if (isBeingCooked(session(at), recipeId)) {
          return "it is being cooked, and can be changed once the session ends";
        }
        const held: RecipeDocument = JSON.parse(row.document as string);
        const isAsHeld = (name: (typeof changeableAdditions)[number]) =>
          isDeepStrictEqual(held.additions[name], changed[name]);
        if (changeableAdditions.every(isAsHeld)) return;
        const replacements = changeableAdditions.map((name) => [name, changed[name]]);
        const additions = { ...held.additions, ...Object.fromEntries(replacements) };
        insertRecipe.run(recipeId, JSON.stringify({ ...held, additions }));
        insertInput.run("additions changed", at.toISOString());
      });
    },
    // Adds a recipe the assistant sends, or answers false for an id evey holds, which stays as it is.
    importForAssistant(
      { recipe: document, newIngredients }: Omit<ReadRecipe, "replaces">,
      at: Date,
    ): boolean {
      return inTransaction(() => {
        if (selectRecipe.get(document.id) !== undefined) return false;
        joinCorpus(document, newIngredients);
        insertInput.run("assistant imported", at.toISOString());
        return true;
      });
    },
    recipe,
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
        putOnPlan(recipeId, multiplier, at);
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
        putOnPlan(recipeId, multiplier, at);
        insertInput.run("assistant planned", at.toISOString());
      });
    },
    // Drops the whole session the recipe is cooked in, and leaves that session's other dishes planned.
    removeFromPlan(recipeId: string, at: Date) {
      inTransaction(() => {
        ageOutPlan(at);
        const openSession = session(at);
        if (selectPlanEntry.get(recipeId) === undefined) return;
        const dish =
          openSession && dishesOf(openSession).find((cooking) => cooking.recipeId === recipeId);
        if (dish) {
          if (hasStarted(dish)) endDish(dish, at, false);
          deleteSession.run();
        }
        // Undo would bring back a session with this dish in it.
        deleteTrailToRecipe.run(recipeId);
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
    saveSession,
    endSession,
    // Ends the dish on screen at its last step, in a session that goes on without it, and puts that on
    // the trail.
    finishDish(session: Session, at: Date) {
      const dish = endDish(progressOf(session), at, true);
      if (dish === undefined) return;
      const { stepId, otherDishes, batchSession, idleFrom } = session;
      pushTrail({
        undoes: "dish end",
        ...dish,
        stepId,
        otherDishes,
        batchSession,
        idleFrom: idleFrom.toISOString(),
      });
    },
    endSessionFromPhone(at: Date) {
      inTransaction(() => {
        if (!session(at) || !endSession(at)) return;
        replaceOpened.run("session ended", null);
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
    // Which local name the terminal shows after an ingredient's English one.
    secondNameField,
    chooseSecondName(chosen: LocalNameField | undefined, at: Date) {
      if (chosen === secondNameField()) return;
      inTransaction(() => {
        if (chosen === undefined) deleteSecondName.run();
        else replaceSecondName.run(chosen);
        insertInput.run("second name changed", at.toISOString());
      });
    },
    recordBatteryMillivolts(millivolts: number) {
      updateBattery.run(millivolts);
    },
    batteryLow(): boolean {
      const millivolts = selectBattery.get()?.battery_millivolts;
      return typeof millivolts === "number" && millivolts < lowBatteryMillivolts;
    },
    // Keeps the time of the first note since the last clear.
    noteOldFirmware(at: Date) {
      keepOldFirmwareSince.run(at.toISOString());
    },
    clearOldFirmware() {
      clearOldFirmwareSince.run();
    },
    oldFirmwareSince(): Date | undefined {
      const since = selectOldFirmwareSince.get()?.old_firmware_since;
      return typeof since === "string" ? new Date(since) : undefined;
    },
    opened(): Opened {
      const row = selectOpened.get();
      if (row === undefined) return undefined;
      if (row.screen === "session start") {
        return row.recipe_id === null
          ? undefined
          : { screen: "session start", recipeId: row.recipe_id as string };
      }
      return { screen: row.screen === "batch start" ? "batch start" : "session ended" };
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
    pushTrail,
    lastTrailEntry(): TrailEntry | undefined {
      const row = selectLastTrailEntry.get();
      return row && JSON.parse(row.entry as string);
    },
    popTrail(): TrailEntry | undefined {
      const row = popTrailEntry.get();
      return row && JSON.parse(row.entry as string);
    },
    clearTrail() {
      deleteTrail.run();
    },
    // Puts back the dishes that this entry's press ended: in the plan, uncooked, their fresh food on hand.
    undoDishEnds(entry: TrailEntry) {
      if (entry.undoes === "step done") return;
      const otherDishes = entry.undoes === "session end" ? (entry.otherDishes ?? []) : [];
      for (const dish of [entry, ...otherDishes]) {
        const { recipeId, multiplier, plannedAt, firstPlannedAt, usedUp, cookedSessionId } = dish;
        if (cookedSessionId !== undefined) deleteCookedSession.run(cookedSessionId);
        putBackPlanEntry.run(recipeId, multiplier, plannedAt ?? null, firstPlannedAt ?? null);
        for (const { ingredientKey, putOn } of usedUp ?? []) {
          if (putOn !== null) putBackPantryRow.run(shownKey(ingredientKey), putOn);
        }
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
  const counts = { recipes: count("recipes") };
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
  return store;
}
