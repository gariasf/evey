import { dayOf, pressesOffered, putAwayPresses } from "./leftovers.ts";
import type { RecipeDocument, Step } from "./recipe.ts";
import { roundCount } from "./scaling.ts";
import {
  gridScreen,
  home,
  leftoverDetail,
  mostPlannedOnHome,
  putAway,
  sessionStart,
  stepScreen,
} from "./screens.ts";
import type { Opened, PlanEntry, Session, Shown, Store } from "./store.ts";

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

export function pressNext(
  store: Store,
  frameId: string,
  stop: number | undefined,
  at: Date,
): Opened {
  const shown = store.shownByFrame(frameId);
  if (shown === undefined) return;
  if (stop !== undefined) {
    const plannedRecipeIds = shown.plannedRecipeIds ?? [];
    if (stop < plannedRecipeIds.length) {
      const session = store.session(at);
      const pickedEntry = planEntryFor(store.plan(at), plannedRecipeIds[stop]);
      if (session !== undefined || pickedEntry === undefined) return;
      return { screen: "session start", recipeId: pickedEntry.recipe.id };
    }
    const openedId = shown.leftoverIds?.[stop - plannedRecipeIds.length];
    const opened = openedId === undefined ? undefined : store.openLeftover(openedId, dayOf(at));
    if (opened) return { screen: "leftover detail", leftover: opened };
    const press = shown.leftoverPresses?.[stop];
    const trailEntry =
      press && shown.leftoverId !== undefined
        ? store.pressLeftover(shown.leftoverId, press, at)
        : undefined;
    if (trailEntry) store.pushTrail(trailEntry);
    const glossedEntry = shown.glossedEntries?.[stop];
    if (glossedEntry === undefined) return;
    if (store.markWordKnown(glossedEntry, at)) {
      store.pushTrail({ undoes: "word marked known", word: glossedEntry });
    }
    const session = store.session(at);
    if (session !== undefined && session.recipeId === shown.recipeId) {
      store.saveSession(afterPress(session, shown, at));
    }
    return;
  }
  const session = store.session(at);
  const plan = store.plan(at);
  if (shown.stepId === undefined) {
    if (session !== undefined) return;
    const openedEntry = shown.home ? plan[0] : planEntryFor(plan, shown.recipeId);
    if (openedEntry === undefined) return;
    const recipeId = openedEntry.recipe.id;
    if (shown.home || shown.multiplier !== openedEntry.multiplier) {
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
      const timerSeconds = walkAwaySeconds(current);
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
        timers: timerSeconds > 0 ? [...timers, { stepId: current.id, endsAtUnixSeconds }] : timers,
      });
      return;
    }
  }
  const leftover = store.endSession(at);
  return leftover && { screen: "put away", leftover };
}

export function pressUndo(store: Store, frameId: string, at: Date) {
  let session = store.session(at);
  const entry = store.popTrail();
  if (entry === undefined) return;
  if (entry.undoes === "session end") {
    const opened = store.opened();
    if (opened?.screen !== "put away" || opened.leftover.id !== entry.leftoverId) {
      store.clearTrail();
      return;
    }
    store.undoSessionEnd(entry);
  }
  store.logInput("undo", at);
  store.saveOpened(undefined);
  if (entry.undoes === "word marked known") store.unmarkWordKnown(entry.word);
  else if (!("stepsDone" in entry)) {
    store.undoLeftoverPress(entry.undoes, entry.leftoverId, entry.addedLeftoverId);
  } else if (entry.undoes === "session end" || session?.recipeId === entry.recipeId) {
    const recipe = store.recipe(entry.recipeId);
    const [stepUndone] = recipe ? stepsAhead(recipe, entry.stepsDone) : [];
    const timersLeft = session?.timers;
    const timers = entry.timers.filter(
      (timer) =>
        timersLeft === undefined ||
        stepUndone?.inputs.includes(timer.stepId) ||
        timersLeft.some(
          (left) =>
            left.stepId === timer.stepId && left.endsAtUnixSeconds === timer.endsAtUnixSeconds,
        ),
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
  refreshKind: string;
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
        : walkAwaySeconds(ahead[0]);
    if (session.gridShowing && timersDone.length === 0) {
      return {
        screen: await gridScreen(recipe, session, multiplier, ahead[0], store.ingredient),
        refreshKind: "partial",
        shown: { ...shown, grid: true },
        nextStartsTimerSeconds,
      };
    }
    const { screen, glossedEntries } = await stepScreen(
      recipe,
      session,
      multiplier,
      ahead,
      store.ingredient,
      store.vocabulary(),
      timersDone,
    );
    return {
      screen,
      refreshKind: "partial",
      shown: glossedEntries.length > 0 ? { ...shown, glossedEntries } : shown,
      nextStartsTimerSeconds,
    };
  }
  const openedEntry = opened?.screen === "session start" && planEntryFor(plan, opened.recipeId);
  if (openedEntry) {
    return {
      screen: await sessionStart(openedEntry, store.ingredient),
      refreshKind: "full",
      shown: { recipeId: openedEntry.recipe.id, multiplier: openedEntry.multiplier },
    };
  }
  const today = dayOf(now);
  if (opened?.screen === "put away") {
    return {
      screen: await putAway(opened.leftover),
      refreshKind: "full",
      shown: { leftoverId: opened.leftover.id, leftoverPresses: putAwayPresses },
    };
  }
  const detailLeftover =
    opened?.screen === "leftover detail" && store.openLeftover(opened.leftover.id, today);
  if (detailLeftover) {
    return {
      screen: await leftoverDetail(detailLeftover),
      refreshKind: "full",
      shown: { leftoverId: detailLeftover.id, leftoverPresses: pressesOffered(detailLeftover) },
    };
  }
  const leftovers = store.leftovers(today);
  const plannedShown = plan.slice(0, mostPlannedOnHome);
  return {
    screen: await home(
      plannedShown,
      plan.length - plannedShown.length,
      leftovers,
      today,
      store.batteryLow(),
    ),
    refreshKind: "full",
    shown: {
      home: true,
      plannedRecipeIds: plannedShown.map(({ recipe }) => recipe.id),
      leftoverIds: leftovers.map((leftover) => leftover.id),
    },
  };
}
