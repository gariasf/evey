import { contentHash, type RecipeDocument, type Step } from "./recipe.ts";
import { roundCount } from "./scaling.ts";
import { gridScreen, home, mostPlannedOnHome, sessionStart, stepScreen } from "./screens.ts";
import type { Opened, PlanEntry, Session, SessionTimer, Shown, Store } from "./store.ts";

export function walkAwaySeconds(step: Step): number {
  return step.timer?.attention === "walk-away" ? Math.round(step.timer.minutes * 60) : 0;
}

export function stepsAhead(recipe: RecipeDocument, stepsDone: string[]): Step[] {
  const { steps, displayOrder } = recipe.source;
  return displayOrder.flatMap((id) =>
    stepsDone.includes(id) ? [] : steps.filter((step) => step.id === id),
  );
}

function planEntryFor(plan: PlanEntry[], recipeId: string | undefined): PlanEntry | undefined {
  return plan.find((entry) => entry.recipe.id === recipeId);
}

function afterPress(session: Session, shown: Shown, at: Date): Session {
  return {
    ...session,
    idleFrom: new Date(Math.max(session.idleFrom.getTime(), at.getTime())),
    timers: session.timers?.filter(
      (timer) => !shown.timersDoneEndUnixSeconds?.includes(timer.endsAtUnixSeconds),
    ),
  };
}

function nextMarksDone([current, ...later]: Step[], roundsDone: number, multiplier: number) {
  if (roundsDone + 1 < roundCount(current, multiplier)) return "round";
  return later.length > 0 ? "step" : "session";
}

function startedBy(step: Step, roundsDone: number) {
  return (timer: SessionTimer) =>
    timer.stepId === step.id && (timer.roundsDone ?? 0) === roundsDone;
}

function timerSecondsNextStarts(step: Step, { timers = [], roundsDone }: Session): number {
  return timers.some(startedBy(step, roundsDone)) ? 0 : walkAwaySeconds(step);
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
  const ahead = recipe ? stepsAhead(recipe, session.stepsDone) : [];
  const [current] = ahead;
  if (current !== undefined) {
    if (current.id !== shown.stepId || (shown.roundsDone ?? 0) !== session.roundsDone) return;
    const multiplier = planEntryFor(plan, session.recipeId)?.multiplier ?? 1;
    const marksDone = nextMarksDone(ahead, session.roundsDone, multiplier);
    if (marksDone !== "session") {
      const timerSeconds = timerSecondsNextStarts(current, session);
      const endsAtUnixSeconds = Math.floor(at.getTime() / 1000) + timerSeconds;
      const pressedSession = afterPress(session, shown, at);
      const timersBefore = pressedSession.timers ?? [];
      const timers = timersBefore.filter((timer) => !current.inputs.includes(timer.stepId));
      store.pushTrail({
        undoes: "step done",
        recipeId: session.recipeId,
        stepsDone: session.stepsDone,
        roundsDone: session.roundsDone,
        timers: timersBefore,
      });
      store.saveSession({
        ...pressedSession,
        stepsDone: marksDone === "round" ? session.stepsDone : [...session.stepsDone, current.id],
        roundsDone: marksDone === "round" ? session.roundsDone + 1 : 0,
        idleFrom: new Date(Math.max(pressedSession.idleFrom.getTime(), endsAtUnixSeconds * 1000)),
        gridShowing: false,
        timers:
          timerSeconds > 0
            ? [...timers, { stepId: current.id, endsAtUnixSeconds, roundsDone: session.roundsDone }]
            : timers,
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

function timersWhenStepIsCurrentAgain(
  step: Step | undefined,
  timersBefore: SessionTimer[],
  timersLeft: SessionTimer[],
) {
  return [...timersBefore.filter((timer) => step?.inputs.includes(timer.stepId)), ...timersLeft];
}

export function pressBack(store: Store, frameId: string, at: Date) {
  const shown = store.shownByFrame(frameId);
  const session = store.session(at);
  if (session === undefined || shown?.recipeId !== session.recipeId) return;
  const recipe = store.recipe(session.recipeId);
  const entry = stepBehind(store, session);
  if (recipe === undefined || entry === undefined) return;
  const [current] = stepsAhead(recipe, session.stepsDone);
  if (current?.id !== shown.stepId || shown.roundsDone !== session.roundsDone) return;
  const [stepBefore] = stepsAhead(recipe, entry.stepsDone);
  store.popTrail();
  store.saveSession({
    ...session,
    stepsDone: entry.stepsDone,
    roundsDone: entry.roundsDone,
    idleFrom: new Date(Math.max(session.idleFrom.getTime(), at.getTime())),
    gridShowing: false,
    timers: timersWhenStepIsCurrentAgain(
      stepBefore,
      entry.timers.filter((timer) => timer.endsAtUnixSeconds * 1000 > at.getTime()),
      session.timers ?? [],
    ),
  });
}

export function pressUndo(store: Store, frameId: string, at: Date) {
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
    const recipe = store.recipe(entry.recipeId);
    const [stepUndone] = recipe ? stepsAhead(recipe, entry.stepsDone) : [];
    const timers =
      entry.undoes === "session end"
        ? entry.timers
        : timersWhenStepIsCurrentAgain(stepUndone, entry.timers, session?.timers ?? []).filter(
            (timer) => !stepUndone || !startedBy(stepUndone, entry.roundsDone)(timer),
          );
    const timerEndsMs = timers.map((timer) => timer.endsAtUnixSeconds * 1000);
    session = {
      recipeId: entry.recipeId,
      stepsDone: entry.stepsDone,
      roundsDone: entry.roundsDone,
      timers,
      idleFrom: new Date(Math.max(at.getTime(), ...timerEndsMs)),
    };
  }
  if (session) store.saveSession(afterPress(session, store.shownByFrame(frameId) ?? {}, at));
}

export function pressGrid(store: Store, frameId: string, at: Date) {
  const shown = store.shownByFrame(frameId);
  const session = store.session(at);
  if (session === undefined || shown?.stepId === undefined) return;
  if (shown.recipeId !== session.recipeId) return;
  store.saveSession({ ...afterPress(session, shown, at), gridShowing: !shown.grid });
}

export async function currentScreen(
  store: Store,
  now: Date,
  opened: Opened,
): Promise<{
  screen: string;
  shown: Shown;
  nextStartsTimerSeconds?: number;
}> {
  const session = store.session(now);
  const plan = store.plan(now);
  const recipe = session && store.recipe(session.recipeId);
  if (session && recipe) {
    const ahead = stepsAhead(recipe, session.stepsDone);
    const multiplier = planEntryFor(plan, recipe.id)?.multiplier ?? 1;
    const timersDone = (session.timers ?? []).filter(
      (timer) => timer.endsAtUnixSeconds * 1000 <= now.getTime(),
    );
    const shown = {
      recipeId: recipe.id,
      stepId: ahead[0]?.id,
      roundsDone: session.roundsDone,
      ...(timersDone.length > 0 && {
        timersDoneEndUnixSeconds: timersDone.map((timer) => timer.endsAtUnixSeconds),
      }),
    };
    const nextStartsTimerSeconds =
      nextMarksDone(ahead, session.roundsDone, multiplier) === "session"
        ? 0
        : timerSecondsNextStarts(ahead[0], session);
    const canGoBack = stepBehind(store, session) !== undefined;
    if (session.gridShowing && timersDone.length === 0) {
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
        nextStartsTimerSeconds,
      };
    }
    return {
      screen: await stepScreen(
        recipe,
        session,
        multiplier,
        ahead,
        store.ingredient,
        timersDone,
        canGoBack,
      ),
      shown,
      nextStartsTimerSeconds,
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
