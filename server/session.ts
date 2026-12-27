import { contentHash, type RecipeDocument, type Step } from "./recipe.ts";
import { roundCount } from "./scaling.ts";
import { gridScreen, home, mostPlannedOnHome, sessionStart, stepScreen } from "./screens.ts";
import {
  type Opened,
  type PlanEntry,
  progressOf,
  type Session,
  type Shown,
  type Store,
} from "./store.ts";

function walkAwayMs(step: Step): number {
  return step.timer?.attention === "walk-away" ? step.timer.minutes * 60_000 : 0;
}

export function stepsAhead(recipe: RecipeDocument, stepsDone: string[]): Step[] {
  const { steps, displayOrder } = recipe.source;
  return displayOrder.flatMap((id) =>
    stepsDone.includes(id) ? [] : steps.filter((step) => step.id === id),
  );
}

// The current step first. A session saved without one is on the first in the recipe's own order.
function stepsAheadOnScreen(recipe: RecipeDocument, { stepsDone, stepId }: Session): Step[] {
  const ahead = stepsAhead(recipe, stepsDone);
  const current = ahead.filter((step) => step.id === stepId);
  return [...current, ...ahead.filter((step) => step.id !== stepId)];
}

function planEntryFor(plan: PlanEntry[], recipeId: string | undefined): PlanEntry | undefined {
  return plan.find((entry) => entry.recipe.id === recipeId);
}

function laterOf(first: Date, second: Date): Date {
  return first > second ? first : second;
}

function nextMarksDone([current, ...later]: Step[], roundsDone: number, multiplier: number) {
  if (roundsDone + 1 < roundCount(current, multiplier)) return "round";
  return later.length > 0 ? "step" : "session";
}

export function pressNext(
  store: Store,
  frameId: string,
  stop: number | undefined,
  at: Date,
): Opened {
  const shown = store.shownByFrame(frameId);
  if (shown === undefined) return;
  const session = store.session(at);
  const plan = store.plan(at);
  if (stop !== undefined) {
    const pickedEntry = planEntryFor(plan, shown.plannedRecipeIds?.[stop]);
    if (session !== undefined || pickedEntry === undefined) return;
    return { screen: "session start", recipeId: pickedEntry.recipe.id };
  }
  if (shown.stepId === undefined) {
    if (session !== undefined) return;
    const openedEntry = shown.home ? plan[0] : planEntryFor(plan, shown.recipeId);
    if (openedEntry === undefined) return;
    const recipeId = openedEntry.recipe.id;
    if (
      shown.home ||
      shown.multiplier !== openedEntry.multiplier ||
      shown.recipeVersion !== contentHash(openedEntry.recipe)
    ) {
      return { screen: "session start", recipeId };
    }
    store.saveSession({ recipeId, stepsDone: [], roundsDone: 0, idleFrom: at });
    return;
  }
  if (session === undefined || session.recipeId !== shown.recipeId) return;
  const recipe = store.recipe(session.recipeId);
  const ahead = recipe ? stepsAheadOnScreen(recipe, session) : [];
  const [current, next] = ahead;
  if (current !== undefined) {
    if (current.id !== shown.stepId || (shown.roundsDone ?? 0) !== session.roundsDone) return;
    const multiplier = planEntryFor(plan, session.recipeId)?.multiplier ?? 1;
    const marksDone = nextMarksDone(ahead, session.roundsDone, multiplier);
    if (marksDone !== "session") {
      store.pushTrail({
        undoes: "step done",
        ...progressOf(session),
        stepId: current.id,
        idleFrom: session.idleFrom.toISOString(),
      });
      store.saveSession({
        ...session,
        stepsDone: marksDone === "round" ? session.stepsDone : [...session.stepsDone, current.id],
        roundsDone: marksDone === "round" ? session.roundsDone + 1 : 0,
        waitBeganAt: walkAwayMs(current) > 0 ? at.toISOString() : session.waitBeganAt,
        stepId: marksDone === "round" ? current.id : next.id,
        idleFrom: laterOf(session.idleFrom, new Date(at.getTime() + walkAwayMs(current))),
        gridShowing: false,
      });
      return;
    }
  }
  return store.endSession(at, { cooked: true }) ? { screen: "session ended" } : undefined;
}

function stepBehind(store: Store, session: Session) {
  const entry = store.lastTrailEntry();
  return entry?.undoes === "step done" && entry.recipeId === session.recipeId ? entry : undefined;
}

export function pressBack(store: Store, frameId: string, at: Date) {
  const shown = store.shownByFrame(frameId);
  const session = store.session(at);
  if (session === undefined || shown?.recipeId !== session.recipeId) return;
  const recipe = store.recipe(session.recipeId);
  const entry = stepBehind(store, session);
  if (recipe === undefined || entry === undefined) return;
  const [current] = stepsAheadOnScreen(recipe, session);
  if (current?.id !== shown.stepId || shown.roundsDone !== session.roundsDone) return;
  store.popTrail();
  store.saveSession({
    ...session,
    ...progressOf(entry),
    stepId: entry.stepId,
    idleFrom: laterOf(session.idleFrom, at),
    gridShowing: false,
  });
}

export function pressUndo(store: Store, at: Date) {
  let session = store.session(at);
  const entry = store.popTrail();
  if (entry === undefined) return;
  if (entry.undoes === "session end") {
    if (store.opened()?.screen !== "session ended") {
      store.clearTrail();
      return;
    }
    store.undoSessionEnd(entry);
  }
  store.logInput("undo", at);
  store.saveOpened(undefined);
  if (entry.undoes === "session end" || session?.recipeId === entry.recipeId) {
    const otherDishes =
      entry.undoes === "session end" ? entry.otherDishes?.map(progressOf) : session?.otherDishes;
    session = {
      ...progressOf(entry),
      stepId: entry.stepId,
      otherDishes,
      idleFrom: entry.idleFrom ? new Date(entry.idleFrom) : (session?.idleFrom ?? at),
    };
  }
  if (session) store.saveSession({ ...session, idleFrom: laterOf(session.idleFrom, at) });
}

export function pressGrid(store: Store, frameId: string, at: Date) {
  const shown = store.shownByFrame(frameId);
  const session = store.session(at);
  if (session === undefined || shown?.stepId === undefined) return;
  if (shown.recipeId !== session.recipeId) return;
  store.saveSession({
    ...session,
    idleFrom: laterOf(session.idleFrom, at),
    gridShowing: !shown.grid,
  });
}

export async function currentScreen(
  store: Store,
  now: Date,
  opened: Opened,
): Promise<{ screen: string; shown: Shown }> {
  const session = store.session(now);
  const plan = store.plan(now);
  const recipe = session && store.recipe(session.recipeId);
  if (session && recipe) {
    const ahead = stepsAheadOnScreen(recipe, session);
    const multiplier = planEntryFor(plan, recipe.id)?.multiplier ?? 1;
    const shown = {
      recipeId: recipe.id,
      stepId: ahead[0]?.id,
      roundsDone: session.roundsDone,
    };
    const canGoBack = stepBehind(store, session) !== undefined;
    if (session.gridShowing) {
      return {
        screen: await gridScreen(
          recipe,
          session,
          multiplier,
          ahead[0],
          store.ingredient,
          canGoBack,
        ),
        shown: { ...shown, grid: true },
      };
    }
    return {
      screen: await stepScreen(recipe, session, multiplier, ahead, store.ingredient, canGoBack),
      shown,
    };
  }
  const openedEntry = opened?.screen === "session start" && planEntryFor(plan, opened.recipeId);
  if (openedEntry) {
    return {
      screen: await sessionStart(openedEntry, store.ingredient),
      shown: {
        recipeId: openedEntry.recipe.id,
        multiplier: openedEntry.multiplier,
        recipeVersion: contentHash(openedEntry.recipe),
      },
    };
  }
  const plannedShown = plan.slice(0, mostPlannedOnHome);
  return {
    screen: await home(plannedShown, plan.length - plannedShown.length, store.batteryLow()),
    shown: {
      home: true,
      plannedRecipeIds: plannedShown.map(({ recipe }) => recipe.id),
    },
  };
}
