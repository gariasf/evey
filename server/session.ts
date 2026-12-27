import { isDeepStrictEqual } from "node:util";
import { conduct, type Dish, isWalkAway } from "./conductor.ts";
import { contentHash, type RecipeDocument, type Step } from "./recipe.ts";
import { roundCount } from "./scaling.ts";
import {
  batchStart,
  type DishStep,
  gridScreen,
  home,
  mostPlannedOnHome,
  type StepView,
  sessionStart,
  stepScreen,
} from "./screens.ts";
import {
  type BatchRecord,
  type DishProgress,
  type DishVersion,
  dishesOf,
  isBeingCooked,
  type Opened,
  type PlanEntry,
  progressOf,
  type Session,
  type Shown,
  type StepRef,
  type Store,
} from "./store.ts";

const fewestDishesTogether = 2;

function walkAwayMs(step: Step): number {
  return step.timer && isWalkAway({ step }) ? step.timer.minutes * 60_000 : 0;
}

export function stepsAhead(recipe: RecipeDocument, stepsDone: string[]): Step[] {
  const { steps, displayOrder } = recipe.source;
  return displayOrder.flatMap((id) =>
    stepsDone.includes(id) ? [] : steps.filter((step) => step.id === id),
  );
}

type OnScreen = DishProgress & Pick<Session, "stepId">;

// A session saved without a current step is on the first in the recipe's own order.
function stepsAheadInSession(recipe: RecipeDocument, { stepsDone, stepId }: OnScreen): Step[] {
  const ahead = stepsAhead(recipe, stepsDone);
  const current = ahead.filter((step) => step.id === stepId);
  return [...current, ...ahead.filter((step) => step.id !== stepId)];
}

function planEntryFor(plan: PlanEntry[], recipeId: string | undefined): PlanEntry | undefined {
  return plan.find((entry) => entry.recipe.id === recipeId);
}

// The dishes a batch session would cook, or none when there are too few for one.
function dishesTogether(plan: PlanEntry[]): PlanEntry[] {
  return plan.length >= fewestDishesTogether ? plan : [];
}

// The plan as a batch start or a session start showed it.
function drawnFrom({ recipe, multiplier }: PlanEntry): DishVersion {
  return { recipeId: recipe.id, multiplier, recipeVersion: contentHash(recipe) };
}

// A batch session keeps the multipliers it started with, whatever the plan says since.
function multiplierIn({ recipeId, batch }: Session, plan: PlanEntry[]): number {
  const dish = batch
    ? batch.dishes.find((started) => started.recipeId === recipeId)
    : planEntryFor(plan, recipeId);
  return dish?.multiplier ?? 1;
}

function laterOf(first: Date, second: Date): Date {
  return first > second ? first : second;
}

// A finished dish corrected or deleted since is left out, as its presses no longer fit its steps.
function batchDishes(store: Store, { dishes }: BatchRecord, beingCooked: DishProgress[]): Dish[] {
  return dishes.flatMap(({ recipeId, multiplier, recipeVersion }) => {
    const recipe = store.recipe(recipeId);
    if (recipe === undefined) return [];
    const isCooking = beingCooked.some((dish) => dish.recipeId === recipeId);
    return isCooking || contentHash(recipe) === recipeVersion ? [{ recipe, multiplier }] : [];
  });
}

type Turned = Omit<Session, "idleFrom" | "gridShowing">;

// The batch session on the step the conductor chooses at a press; undefined once none is left.
function conducted(
  store: Store,
  batch: BatchRecord,
  beingCooked: DishProgress[],
  at: Date,
): Turned | undefined {
  const dishes = batchDishes(store, batch, beingCooked);
  const presses = batch.presses.map((press) => ({ ...press, at: new Date(press.at) }));
  const { now, upcoming } = conduct({ dishes, presses, counts: store.counts() }, at);
  const onScreen = beingCooked.find(({ recipeId }) => recipeId === now?.recipeId);
  if (now === undefined || onScreen === undefined) return undefined;
  return {
    ...onScreen,
    stepId: now.stepId,
    roundsDone: now.round - 1,
    otherDishes: beingCooked.filter((dish) => dish !== onScreen),
    batch: {
      ...batch,
      upcoming: upcoming
        .map(({ recipeId, stepId }) => ({ recipeId, stepId }))
        .filter(({ recipeId, stepId }) => recipeId !== now.recipeId || stepId !== now.stepId),
    },
  };
}

// The session once its current step, or one round of it, is done; undefined after the last one.
function afterNext(
  store: Store,
  session: Session,
  [current, ...later]: Step[],
  multiplier: number,
  at: Date,
): Turned | undefined {
  const { recipeId, stepsDone, roundsDone, otherDishes = [], batch } = session;
  const isStepDone = roundsDone + 1 >= roundCount(current, multiplier);
  const dish = isStepDone
    ? { recipeId, stepsDone: [...stepsDone, current.id], roundsDone: 0 }
    : { recipeId, stepsDone, roundsDone: roundsDone + 1 };
  const next = isStepDone ? later[0] : current;
  if (batch === undefined) return next && { ...dish, stepId: next.id, otherDishes };
  const presses = [...batch.presses, { recipeId, stepId: current.id, at: at.toISOString() }];
  const beingCooked = next ? [dish, ...otherDishes] : otherDishes;
  return conducted(store, { ...batch, presses }, beingCooked, at);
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
  const dishes = dishesTogether(plan);
  const openedBatchStart: Opened =
    session === undefined && dishes.length > 0 ? { screen: "batch start" } : undefined;
  if (shown.batchRow && stop === 0) return openedBatchStart;
  if (stop !== undefined) {
    const pickedEntry = planEntryFor(
      plan,
      shown.plannedRecipeIds?.[stop - (shown.batchRow ? 1 : 0)],
    );
    if (session !== undefined || pickedEntry === undefined) return;
    return { screen: "session start", recipeId: pickedEntry.recipe.id };
  }
  if (shown.batchStart !== undefined) {
    const drawnNow = dishes.map(drawnFrom);
    if (openedBatchStart === undefined || !isDeepStrictEqual(shown.batchStart, drawnNow)) {
      return openedBatchStart;
    }
    const unstarted = drawnNow.map(({ recipeId }) => ({ recipeId, stepsDone: [], roundsDone: 0 }));
    const batch = { dishes: drawnNow, presses: [], upcoming: [] };
    const started = conducted(store, batch, unstarted, at);
    if (started !== undefined) {
      store.saveSession({ ...started, idleFrom: at });
      store.logInput("batch session started", at);
    }
    return;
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
  const ahead = recipe ? stepsAheadInSession(recipe, session) : [];
  const [current] = ahead;
  if (current !== undefined) {
    if (current.id !== shown.stepId || (shown.roundsDone ?? 0) !== session.roundsDone) return;
    const after = afterNext(store, session, ahead, multiplierIn(session, plan), at);
    if (after !== undefined) {
      if (!isBeingCooked(after, session.recipeId)) store.finishDish(session, at);
      // Back and undo put back the dish on screen alone, so they must not reach past a change of dish.
      if (after.recipeId !== session.recipeId) store.clearTrail();
      else {
        store.pushTrail({
          undoes: "step done",
          ...progressOf(session),
          stepId: current.id,
          batch: session.batch,
          idleFrom: session.idleFrom.toISOString(),
        });
      }
      store.saveSession({
        ...after,
        idleFrom: laterOf(session.idleFrom, new Date(at.getTime() + walkAwayMs(current))),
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
  const [current] = stepsAheadInSession(recipe, session);
  if (current?.id !== shown.stepId || shown.roundsDone !== session.roundsDone) return;
  store.popTrail();
  store.saveSession({
    ...session,
    ...progressOf(entry),
    stepId: entry.stepId,
    batch: entry.batch,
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
      batch: entry.batch,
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

export function oneDishView(
  recipe: RecipeDocument,
  onScreen: OnScreen,
  multiplier: number,
  canGoBack: boolean,
): StepView {
  const { stepsDone, roundsDone } = onScreen;
  const { steps } = recipe.source;
  const [current, ...upcoming] = stepsAheadInSession(recipe, onScreen).map((step) => ({
    recipe,
    step,
  }));
  const lastDone = steps.find((step) => step.id === stepsDone.at(-1));
  return {
    current,
    multiplier,
    stepsDone,
    roundsDone,
    stepNumber: stepsDone.length + 1,
    stepCount: steps.length,
    upcoming,
    lastDone: lastDone && { recipe, step: lastDone },
    isBatchSession: false,
    canGoBack,
  };
}

// The view of the dish on screen, with the rest of its batch session.
function batchView(store: Store, session: Session, batch: BatchRecord, view: StepView): StepView {
  const beingCooked = dishesOf(session);
  const dishes = batchDishes(store, batch, beingCooked);
  const dishStepsOf = (refs: StepRef[]): DishStep[] =>
    refs.flatMap(({ recipeId, stepId }) => {
      const recipe = dishes.find((dish) => dish.recipe.id === recipeId)?.recipe;
      const step = recipe?.source.steps.find(({ id }) => id === stepId);
      return recipe && step ? [{ recipe, step }] : [];
    });
  const progressById = new Map(beingCooked.map((dish) => [dish.recipeId, dish]));
  const isDone = ({ recipeId, stepId }: StepRef) =>
    progressById.get(recipeId)?.stepsDone.includes(stepId) ?? true;
  const stepsDoneCount = dishes.reduce(
    (sum, { recipe }) =>
      sum + (progressById.get(recipe.id)?.stepsDone ?? recipe.source.steps).length,
    0,
  );
  return {
    ...view,
    stepNumber: stepsDoneCount + 1,
    stepCount: dishes.reduce((sum, { recipe }) => sum + recipe.source.steps.length, 0),
    upcoming: dishStepsOf(batch.upcoming),
    lastDone: dishStepsOf(batch.presses.filter(isDone)).at(-1),
    isBatchSession: true,
  };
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
    const canGoBack = stepBehind(store, session) !== undefined;
    const dishView = oneDishView(recipe, session, multiplierIn(session, plan), canGoBack);
    const view = session.batch ? batchView(store, session, session.batch, dishView) : dishView;
    const shown = {
      recipeId: recipe.id,
      stepId: view.current.step.id,
      roundsDone: session.roundsDone,
    };
    return session.gridShowing
      ? { screen: await gridScreen(view, store.ingredient), shown: { ...shown, grid: true } }
      : { screen: await stepScreen(view, store.ingredient), shown };
  }
  const openedEntry = opened?.screen === "session start" && planEntryFor(plan, opened.recipeId);
  if (openedEntry) {
    return {
      screen: await sessionStart(openedEntry, store.ingredient),
      shown: drawnFrom(openedEntry),
    };
  }
  const dishes = dishesTogether(plan);
  if (opened?.screen === "batch start" && dishes.length > 0) {
    return { screen: await batchStart(dishes), shown: { batchStart: dishes.map(drawnFrom) } };
  }
  const plannedShown = plan.slice(0, mostPlannedOnHome);
  return {
    screen: await home(
      plannedShown,
      plan.length - plannedShown.length,
      dishes.length,
      store.batteryLow(),
    ),
    shown: {
      home: true,
      batchRow: dishes.length > 0,
      plannedRecipeIds: plannedShown.map(({ recipe }) => recipe.id),
    },
  };
}
