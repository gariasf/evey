import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  addDays,
  addMonths,
  dayOf,
  type Leftover,
  type LeftoverPress,
  pressesOffered,
} from "./leftovers.ts";
import { freshIngredientKeys, isFlaggedOut, isOnHand, type PutOn } from "./pantry.ts";
import { brokenRules, type Ingredient, type RecipeDocument, type Rule } from "./recipe.ts";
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
  recipeId?: string;
  multiplier?: number;
  stepId?: string;
  roundsDone?: number;
  grid?: boolean;
  timersDoneEndUnixSeconds?: number[];
  leftoverIds?: number[];
  leftoverId?: number;
  leftoverPresses?: LeftoverPress[];
  glossedEntries?: HeldEntry[];
};
type SessionEndTrailEntry = {
  undoes: "session end";
  multiplier: number;
  leftoverId: number;
  plannedAt?: string | null;
  firstPlannedAt?: string | null;
  usedUp?: { ingredientKey: string; putOn: string | null }[];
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
  | { undoes: "word marked known"; word: VocabularyEntry }
  | { undoes: LeftoverPress; leftoverId: number; addedLeftoverId?: number };
const trailLength = 5;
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
] as const;
export type InputKind = (typeof inputKinds)[number];
export type Input = { kind: InputKind; at: Date };
export type PlanEntry = { recipe: RecipeDocument; multiplier: number };
export type Shop = { id: string; name: string };
export type Opened =
  | { screen: "session start"; recipeId: string }
  | { screen: "put away" | "leftover detail"; leftover: Leftover }
  | undefined;
export const multipliers = [1, 2, 3, 4, 5, 6];
export const defaultNames = [
  "fallback keep days",
  "freezer keep months",
  "thawed keep days",
] as const;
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
    CREATE TABLE IF NOT EXISTS plan (id INTEGER PRIMARY KEY, recipe_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS session (id INTEGER PRIMARY KEY, recipe_id TEXT NOT NULL, steps_done TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS frames (id TEXT PRIMARY KEY, shown TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS inputs (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS leftovers (id INTEGER PRIMARY KEY, recipe_id TEXT NOT NULL, cooked_on TEXT NOT NULL, eat_by TEXT NOT NULL, ended_on TEXT, end_reason TEXT);
    CREATE TABLE IF NOT EXISTS opened (id INTEGER PRIMARY KEY, screen TEXT NOT NULL, leftover_id INTEGER);
    CREATE TABLE IF NOT EXISTS defaults (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS vocabulary (key TEXT PRIMARY KEY, entry TEXT NOT NULL, known INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS trail (id INTEGER PRIMARY KEY, entry TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pantry (ingredient_key TEXT PRIMARY KEY, put_on TEXT);
    CREATE TABLE IF NOT EXISTS shops (id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL);
    INSERT OR IGNORE INTO defaults (name, value) VALUES ('fallback keep days', 3), ('freezer keep months', 3), ('thawed keep days', 2), ('plan age days', 7), ('fresh shelf life days', 5);
  `);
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
  addColumnIfMissing("leftovers", "frozen_on", "TEXT");
  addColumnIfMissing("leftovers", "dish", "TEXT");
  addColumnIfMissing("terminal", "battery_millivolts", "INTEGER");
  database.exec(`
    UPDATE ingredients SET ingredient = json_remove(ingredient, '$.owner.shop')
    WHERE json_extract(ingredient, '$.owner.shop') = '-';
    INSERT INTO shops (id, name, position)
    SELECT shop, shop, (SELECT coalesce(max(position), 0) FROM shops) + row_number() OVER (ORDER BY shop)
    FROM (SELECT DISTINCT json_extract(ingredient, '$.owner.shop') AS shop FROM ingredients)
    WHERE shop <> '' AND shop NOT IN (SELECT id FROM shops);
  `);
  const insertIngredient = database.prepare(
    "INSERT OR REPLACE INTO ingredients (key, ingredient) VALUES (?, ?)",
  );
  const selectIngredient = database.prepare("SELECT ingredient FROM ingredients WHERE key = ?");
  const insertShopIfMissing = database.prepare(
    "INSERT OR IGNORE INTO shops (id, name, position) VALUES (?1, ?1, (SELECT coalesce(max(position), 0) + 1 FROM shops))",
  );
  const selectShops = database.prepare("SELECT id, name FROM shops ORDER BY position, id");
  const insertRecipe = database.prepare(
    "INSERT OR REPLACE INTO recipes (id, document) VALUES (?, ?)",
  );
  const selectRecipe = database.prepare("SELECT document FROM recipes WHERE id = ?");
  const selectRecipes = database.prepare("SELECT document FROM recipes");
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
    "INSERT OR REPLACE INTO opened (id, screen, leftover_id, recipe_id) VALUES (1, ?, ?, ?)",
  );
  const selectOpened = database.prepare("SELECT screen, leftover_id, recipe_id FROM opened");
  const deleteOpened = database.prepare("DELETE FROM opened");
  const selectDefault = database.prepare("SELECT value FROM defaults WHERE name = ?");
  const updateDefault = database.prepare(
    "UPDATE defaults SET value = ? WHERE name = ? AND value != ?",
  );
  const insertLeftover = database.prepare(
    "INSERT INTO leftovers (recipe_id, dish, cooked_on, eat_by, frozen_on) VALUES (?, ?, ?, ?, ?) RETURNING id",
  );
  const endLeftover = database.prepare(
    "UPDATE leftovers SET ended_on = ?, end_reason = ? WHERE id = ? AND ended_on IS NULL",
  );
  const deleteOpenLeftover = database.prepare(
    "DELETE FROM leftovers WHERE id = ? AND ended_on IS NULL",
  );
  const reopenLeftover = database.prepare(
    "UPDATE leftovers SET ended_on = NULL, end_reason = NULL WHERE id = ? AND end_reason = ?",
  );
  const leftoverColumns = `leftovers.id, recipe_id, cooked_on, eat_by, frozen_on, ended_on, end_reason,
    coalesce(leftovers.dish, json_extract(document, '$.source.name.romaji')) AS dish
    FROM leftovers LEFT JOIN recipes ON recipes.id = leftovers.recipe_id`;
  const selectLeftover = database.prepare(`SELECT ${leftoverColumns} WHERE leftovers.id = ?`);
  const selectOpenLeftovers = database.prepare(
    `SELECT ${leftoverColumns} WHERE ended_on IS NULL ORDER BY frozen_on IS NOT NULL, eat_by, leftovers.id`,
  );
  const selectEndedLeftovers = database.prepare(
    `SELECT ${leftoverColumns} WHERE ended_on IS NOT NULL ORDER BY ended_on, leftovers.id`,
  );
  const ageOutLeftovers = database.prepare(
    `UPDATE leftovers SET ended_on = date(eat_by, '+1 day'), end_reason = 'aged out'
    WHERE ended_on IS NULL AND eat_by < ?`,
  );
  const replaceTerminal = database.prepare(
    "INSERT OR REPLACE INTO terminal (id, token_hash, last_sequence) VALUES (1, ?, 0)",
  );
  const selectTokenHash = database.prepare("SELECT 1 FROM terminal WHERE token_hash = ?");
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
  const deletePantryRow = database.prepare(
    "DELETE FROM pantry WHERE ingredient_key = ? RETURNING put_on",
  );
  const putBackPantryRow = database.prepare(
    "INSERT OR IGNORE INTO pantry (ingredient_key, put_on) VALUES (?, ?)",
  );
  const selectPantry = database.prepare(
    "SELECT ingredient_key, put_on FROM pantry ORDER BY ingredient_key",
  );

  function ingredient(key: string): Ingredient | undefined {
    const row = selectIngredient.get(key);
    return row && JSON.parse(row.ingredient as string);
  }

  function defaultValue(name: string): number {
    return Number(selectDefault.get(name)?.value);
  }

  function openLeftover(id: number, today: string): Leftover | undefined {
    ageOutLeftovers.run(today);
    const row = selectLeftover.get(id);
    const leftover = row && leftoverFrom(row);
    return leftover?.ended === undefined ? leftover : undefined;
  }

  function fallbackKeepDays(): number {
    return defaultValue("fallback keep days");
  }

  function keepDays(document: RecipeDocument): number {
    return document.additions.keepTime?.days ?? fallbackKeepDays();
  }

  function addLeftover(
    { recipeId, dish }: { recipeId?: string; dish?: string },
    cookedOn: string,
    eatBy: string,
    frozenOn?: string,
  ): Leftover {
    // a free-text leftover keeps recipe_id '' because the column is NOT NULL
    const inserted = insertLeftover.get(
      recipeId ?? "",
      recipeId === undefined ? (dish ?? null) : null,
      cookedOn,
      eatBy,
      frozenOn ?? null,
    );
    return leftoverFrom(selectLeftover.get(inserted?.id as number));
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

  function endSession(at: Date): Leftover | undefined {
    return inTransaction(() => {
      const row = selectSession.get();
      const recipe = row && selectRecipe.get(row.recipe_id as string);
      deleteSession.run();
      if (row === undefined || recipe === undefined) return undefined;
      const planEntry = selectPlanEntry.get(row.recipe_id as string);
      deletePlanEntry.run(row.recipe_id as string);
      const document: RecipeDocument = JSON.parse(recipe.document as string);
      const cookedOn = dayOf(at);
      const leftover = addLeftover(
        { recipeId: document.id },
        cookedOn,
        addDays(cookedOn, keepDays(document)),
      );
      const usedUp = freshIngredientKeys(document, ingredient).flatMap((ingredientKey) => {
        const pantryRow = deletePantryRow.get(ingredientKey);
        return pantryRow ? [{ ingredientKey, putOn: pantryRow.put_on as string | null }] : [];
      });
      pushTrail({
        undoes: "session end",
        recipeId: document.id,
        stepsDone: JSON.parse(row.steps_done as string),
        roundsDone: Number(row.rounds_done),
        timers: JSON.parse(row.timers as string),
        multiplier: Number(planEntry?.multiplier ?? 1),
        leftoverId: leftover.id,
        plannedAt: planEntry?.planned_at as string | null | undefined,
        firstPlannedAt: planEntry?.first_planned_at as string | null | undefined,
        usedUp,
      });
      return leftover;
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
    if (now.getTime() - idleFrom.getTime() >= sessionAgeOutMs) {
      endSession(idleFrom);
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

  return {
    putIngredient(ingredient: Ingredient) {
      inTransaction(() => {
        insertIngredient.run(ingredient.key, JSON.stringify(ingredient));
        if (ingredient.owner?.shop) insertShopIfMissing.run(ingredient.owner.shop);
      });
    },
    ingredient,
    shops(): Shop[] {
      return selectShops.all().map((row) => ({ id: row.id as string, name: row.name as string }));
    },
    onHand(ingredientKey: string, today: string): boolean {
      return isOnHand(
        ingredient(ingredientKey),
        selectPutOn.get(ingredientKey)?.put_on as PutOn,
        today,
        defaultValue("fresh shelf life days"),
      );
    },
    putOnHand(ingredientKey: string, day: string) {
      replacePantryRow.run(ingredientKey, day);
    },
    takeOut(ingredientKey: string) {
      replacePantryRow.run(ingredientKey, null);
    },
    flaggedOut(): string[] {
      return selectPantry
        .all()
        .map((row) => ({ key: row.ingredient_key as string, putOn: row.put_on as PutOn }))
        .filter(({ key, putOn }) => isFlaggedOut(ingredient(key), putOn))
        .map(({ key }) => key);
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
    removeFromPlan(recipeId: string, at: Date) {
      inTransaction(() => {
        ageOutPlan(at);
        const openSession = session(at);
        if (selectPlanEntry.get(recipeId) === undefined) return;
        if (openSession?.recipeId === recipeId) {
          if (openSession.stepsDone.length > 0) {
            endSession(new Date(Math.min(at.getTime(), openSession.idleFrom.getTime())));
          }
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
    fallbackKeepDays,
    endSession,
    endSessionFromPhone(at: Date) {
      inTransaction(() => {
        if (session(at) && endSession(at))
          insertInput.run("session ended from the phone", at.toISOString());
      });
    },
    addLeftoverByHand(addition: { recipeId: string } | { dish: string }, at: Date) {
      return inTransaction(() => {
        let days = fallbackKeepDays();
        if ("recipeId" in addition) {
          const recipe = selectRecipe.get(addition.recipeId);
          if (recipe === undefined) return undefined;
          days = keepDays(JSON.parse(recipe.document as string));
        }
        const cookedOn = dayOf(at);
        const leftover = addLeftover(addition, cookedOn, addDays(cookedOn, days));
        insertInput.run("leftover added", at.toISOString());
        return leftover;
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
    leftovers(today: string): Leftover[] {
      ageOutLeftovers.run(today);
      return selectOpenLeftovers.all().map(leftoverFrom);
    },
    openLeftover,
    pressLeftover(id: number, press: LeftoverPress, at: Date): TrailEntry | undefined {
      return inTransaction(() => {
        const today = dayOf(at);
        const leftover = openLeftover(id, today);
        if (leftover === undefined || !pressesOffered(leftover).includes(press)) return;
        let addedLeftover: Leftover | undefined;
        switch (press) {
          case "froze all":
          case "froze some":
            if (press === "froze all") endLeftover.run(today, press, id);
            addedLeftover = addLeftover(
              leftover,
              leftover.cookedOn,
              addMonths(today, defaultValue("freezer keep months")),
              today,
            );
            break;
          case "thawed":
            endLeftover.run(today, press, id);
            addedLeftover = addLeftover(
              leftover,
              leftover.cookedOn,
              addDays(today, defaultValue("thawed keep days")),
            );
            break;
          case "finished":
            endLeftover.run(today, press, id);
        }
        insertInput.run(press, at.toISOString());
        return { undoes: press, leftoverId: id, addedLeftoverId: addedLeftover?.id };
      });
    },
    undoLeftoverPress(press: LeftoverPress, leftoverId: number, addedLeftoverId?: number) {
      inTransaction(() => {
        if (addedLeftoverId !== undefined && deleteOpenLeftover.run(addedLeftoverId).changes === 0)
          return;
        reopenLeftover.run(leftoverId, press);
      });
    },
    opened(): Opened {
      const row = selectOpened.get();
      if (row === undefined) return undefined;
      if (row.screen === "session start") {
        return row.recipe_id === null
          ? undefined
          : { screen: "session start", recipeId: row.recipe_id as string };
      }
      return {
        screen: row.screen === "leftover detail" ? "leftover detail" : "put away",
        leftover: leftoverFrom(selectLeftover.get(Number(row.leftover_id))),
      };
    },
    saveOpened(opened: Opened) {
      if (opened === undefined) deleteOpened.run();
      else if ("leftover" in opened) replaceOpened.run(opened.screen, opened.leftover.id, null);
      else replaceOpened.run(opened.screen, null, opened.recipeId);
    },
    endedLeftovers(): Leftover[] {
      return selectEndedLeftovers.all().map(leftoverFrom);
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
      leftoverId,
      plannedAt,
      firstPlannedAt,
      usedUp,
    }: SessionEndTrailEntry) {
      deleteOpenLeftover.run(leftoverId);
      putBackPlanEntry.run(recipeId, multiplier, plannedAt ?? null, firstPlannedAt ?? null);
      for (const { ingredientKey, putOn } of usedUp ?? []) {
        putBackPantryRow.run(ingredientKey, putOn);
      }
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

function leftoverFrom(row: Record<string, unknown> | undefined): Leftover {
  if (row === undefined) throw new Error("No such leftover");
  const leftover: Leftover = {
    id: Number(row.id),
    dish: row.dish as string,
    cookedOn: row.cooked_on as string,
    eatBy: row.eat_by as string,
  };
  if (row.recipe_id !== "") leftover.recipeId = row.recipe_id as string;
  if (row.frozen_on !== null) leftover.frozenOn = row.frozen_on as string;
  if (row.ended_on !== null) {
    leftover.ended = {
      on: row.ended_on as string,
      reason: row.end_reason as "aged out" | LeftoverPress,
    };
  }
  return leftover;
}

function vocabularyKey(entry: VocabularyEntry) {
  return "word" in entry
    ? entry.word.trim().split(/\s+/).join(" ").toLowerCase()
    : `no amount: ${entry.noAmountIngredientKey}`;
}

function heldEntryFrom(row: Record<string, unknown>): HeldEntry {
  return { ...JSON.parse(row.entry as string), known: row.known === 1 };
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
    leftovers: count("leftovers"),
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
    const broken = store.importRecipe(readFixture(`recipes/${file}`));
    if (broken.length > 0) throw new Error(`${file} breaks ${broken.join(", ")}`);
  }
  if (store.vocabulary().length === 0) store.loadVocabulary(readFixture("vocabulary.json"));
  return store;
}
