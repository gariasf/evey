import { isDeepStrictEqual } from "node:util";
import { conduct, isWalkAway, reasonToStayOut, sessionLength } from "./conductor.ts";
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
  type BatchSessionRecord,
  type DishProgress,
  type DishVersion,
  dishesOf,
  isBeingCooked,
  type Opened,
  type PlanEntry,
  progressOf,
  type Session,
  type SessionProgress,
  type Shown,
  type StepReference,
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

// The dishes a batch session would cook, or none when too few of those planned can join one.
function dishesTogether(plan: PlanEntry[]): PlanEntry[] {
  const joining = plan.filter(({ recipe }) => reasonToStayOut(recipe) === undefined);
  return joining.length >= fewestDishesTogether ? joining : [];
}

function versionOf({ recipe, multiplier }: PlanEntry): DishVersion {
  return { recipeId: recipe.id, multiplier, recipeVersion: contentHash(recipe) };
}

// A batch session keeps the multipliers it started with, whatever the plan says since.
function multiplierIn({ recipeId, batchSession }: Session, plan: PlanEntry[]): number {
  return planEntryFor(batchSession?.dishes ?? plan, recipeId)?.multiplier ?? 1;
}

function laterOf(first: Date, second: Date): Date {
  return first > second ? first : second;
}

function referenceTo({ recipeId, stepId }: StepReference): StepReference {
  return { recipeId, stepId };
}

function askConductor(store: Store, { dishes, presses }: BatchSessionRecord, at: Date) {
  const pressesMade = presses.map((press) => ({ ...press, at: new Date(press.at) }));
  return conduct({ dishes, presses: pressesMade, counts: store.counts() }, at);
}

// The batch session on the step the conductor chooses at a press; undefined once none is left.
function conducted(
  store: Store,
  batchSession: BatchSessionRecord,
  beingCooked: DishProgress[],
  at: Date,
): SessionProgress | undefined {
  const { now, upcoming, waiting } = askConductor(store, batchSession, at);
  const onScreen = beingCooked.find(({ recipeId }) => recipeId === now?.recipeId);
  if (now === undefined || onScreen === undefined) return undefined;
  return {
    ...onScreen,
    stepId: now.stepId,
    roundsDone: now.round - 1,
    otherDishes: beingCooked.filter((dish) => dish !== onScreen),
    batchSession: {
      ...batchSession,
      upcoming: upcoming.map(referenceTo),
      waiting: waiting.map(referenceTo),
      follows: now.follows && referenceTo(now.follows),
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
): SessionProgress | undefined {
  const { recipeId, stepsDone, roundsDone, otherDishes = [], batchSession } = session;
  const hasRoundsLeft = roundsDone + 1 < roundCount(current, multiplier);
  const isDishDone = !hasRoundsLeft && later.length === 0;
  const dish = hasRoundsLeft
    ? { recipeId, stepsDone, roundsDone: roundsDone + 1 }
    : { recipeId, stepsDone: [...stepsDone, current.id], roundsDone: 0 };
  if (batchSession) {
    const press = { recipeId, stepId: current.id, at: at.toISOString() };
    const pressed = { ...batchSession, presses: [...batchSession.presses, press] };
    return conducted(store, pressed, isDishDone ? otherDishes : [dish, ...otherDishes], at);
  }
  if (isDishDone) return undefined;
  return { ...dish, stepId: hasRoundsLeft ? current.id : later[0].id, otherDishes };
}

function pressNextOnBatchStart(
  store: Store,
  drawn: DishVersion[],
  dishes: PlanEntry[],
  at: Date,
): Opened {
  if (!isDeepStrictEqual(drawn, dishes.map(versionOf))) return { screen: "batch start" };
  const unstarted = dishes.map(({ recipe }) => ({
    recipeId: recipe.id,
    stepsDone: [],
    roundsDone: 0,
  }));
  const started = conducted(store, { dishes, presses: [], upcoming: [] }, unstarted, at);
  if (started === undefined) return;
  store.saveSession({ ...started, idleFrom: at });
  store.logInput("batch session started", at);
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
  if (shown.batchStart || (shown.batchRow && stop === 0)) {
    const dishes = dishesTogether(plan);
    if (session !== undefined || dishes.length === 0) return;
    if (shown.batchStart) return pressNextOnBatchStart(store, shown.batchStart, dishes, at);
    return { screen: "batch start" };
  }
  if (stop !== undefined) {
    const pickedEntry = planEntryFor(
      plan,
      shown.plannedRecipeIds?.[stop - (shown.batchRow ? 1 : 0)],
    );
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
  const ahead = recipe ? stepsAheadInSession(recipe, session) : [];
  const [current] = ahead;
  if (current !== undefined) {
    if (current.id !== shown.stepId || (shown.roundsDone ?? 0) !== session.roundsDone) return;
    const after = afterNext(store, session, ahead, multiplierIn(session, plan), at);
    if (after !== undefined) {
      if (isBeingCooked(after, session.recipeId)) {
        store.pushTrail({
          undoes: "step done",
          ...progressOf(session),
          stepId: current.id,
          otherDishes: session.otherDishes,
          batchSession: session.batchSession,
          idleFrom: session.idleFrom.toISOString(),
        });
      } else {
        store.finishDish(session, at);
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
  if (entry?.undoes === "dish end") return entry;
  return entry?.undoes === "step done" && isBeingCooked(session, entry.recipeId)
    ? entry
    : undefined;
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
  store.undoDishEnds(entry);
  store.saveSession({
    ...session,
    ...progressOf(entry),
    stepId: entry.stepId,
    otherDishes: entry.otherDishes ?? session.otherDishes,
    batchSession: entry.batchSession,
    idleFrom: laterOf(session.idleFrom, at),
    gridShowing: false,
  });
}

export function pressUndo(store: Store, at: Date) {
  let session = store.session(at);
  const entry = store.popTrail();
  if (entry === undefined) return;
  if (entry.undoes === "session end" && store.opened()?.screen !== "session ended") {
    store.clearTrail();
    return;
  }
  store.undoDishEnds(entry);
  store.logInput("undo", at);
  store.saveOpened(undefined);
  if (entry.undoes !== "step done" || isBeingCooked(session, entry.recipeId)) {
    session = {
      ...progressOf(entry),
      stepId: entry.stepId,
      otherDishes: entry.otherDishes?.map(progressOf) ?? session?.otherDishes,
      batchSession: entry.batchSession,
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

// The steps likely to come once the one on screen is done.
function upcomingAfter(
  store: Store,
  { recipeId, stepId }: Session,
  batchSession: BatchSessionRecord,
  at: Date,
): StepReference[] {
  if (!stepId) return [];
  const press = { recipeId, stepId, at: at.toISOString() };
  const pressed = { ...batchSession, presses: [...batchSession.presses, press] };
  const { now, upcoming } = askConductor(store, pressed, at);
  return [...(now ? [now] : []), ...upcoming]
    .map(referenceTo)
    .filter((next) => !isDeepStrictEqual(next, { recipeId, stepId }));
}

// Takes a recipe off the plan from the phone. A batch session it is cooked in goes on with its other
// dishes, on the same step unless that was this dish's.
export function removeDish(store: Store, recipeId: string, at: Date) {
  store.inTransaction(() => {
    const session = store.session(at);
    store.removeFromPlan(recipeId, at);
    if (session?.batchSession === undefined || !isBeingCooked(session, recipeId)) return;
    const { idleFrom } = session;
    // Its presses and waits stay in the record: what reads them skips a dish that isn't there.
    const dishes = session.batchSession.dishes.filter(({ recipe }) => recipe.id !== recipeId);
    const batchSession = { ...session.batchSession, dishes };
    const others = dishesOf(session).filter((dish) => dish.recipeId !== recipeId);
    if (session.recipeId === recipeId) {
      const goesOn = conducted(store, batchSession, others, at);
      if (goesOn) store.saveSession({ ...goesOn, idleFrom });
      return;
    }
    store.saveSession({
      ...session,
      otherDishes: others.slice(1),
      batchSession: { ...batchSession, upcoming: upcomingAfter(store, session, batchSession, at) },
    });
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
    waiting: [],
    lastDone: lastDone && { recipe, step: lastDone },
    isBatchSession: false,
    canGoBack,
  };
}

// The view of the dish on screen, with the rest of its batch session.
function batchView(session: Session, batchSession: BatchSessionRecord, view: StepView): StepView {
  const { dishes, presses, upcoming, waiting = [], follows } = batchSession;
  const dishStepsOf = (stepReferences: StepReference[]): DishStep[] =>
    stepReferences.flatMap(({ recipeId, stepId }) => {
      const recipe = planEntryFor(dishes, recipeId)?.recipe;
      const step = recipe?.source.steps.find(({ id }) => id === stepId);
      return recipe && step ? [{ recipe, step }] : [];
    });
  const [followed] = dishStepsOf(follows ? [follows] : []);
  const isBeforeCurrent = ({ recipe, step }: DishStep) =>
    step === followed?.step ||
    (recipe.id === session.recipeId && view.current.step.inputs.includes(step.id));
  const progressById = new Map(dishesOf(session).map((dish) => [dish.recipeId, dish]));
  const isDone = ({ recipeId, stepId }: StepReference) =>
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
    upcoming: dishStepsOf(upcoming),
    waiting: dishStepsOf(waiting).filter((wait) => !isBeforeCurrent(wait)),
    follows: followed,
    lastDone: dishStepsOf(presses.filter(isDone)).at(-1),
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
    const view = session.batchSession
      ? batchView(session, session.batchSession, dishView)
      : dishView;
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
      shown: versionOf(openedEntry),
    };
  }
  const dishes = dishesTogether(plan);
  if (opened?.screen === "batch start" && dishes.length > 0) {
    const leftOut = plan.filter((entry) => !dishes.includes(entry));
    return {
      screen: await batchStart(dishes, leftOut, sessionLength({ dishes, counts: store.counts() })),
      shown: { batchStart: dishes.map(versionOf) },
    };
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
