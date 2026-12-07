import { dayOf, pressesOffered, putAwayPresses } from "./leftovers.ts";
import type { RecipeDocument, Step } from "./recipe.ts";
import { roundCount } from "./scaling.ts";
import { home, leftoverDetail, putAway, sessionStart, stepScreen } from "./screens.ts";
import type { Opened, Shown, Store } from "./store.ts";

const minuteMs = 60 * 1000;

export function stepsAhead(recipe: RecipeDocument, stepsDone: string[]): Step[] {
  const { steps, displayOrder } = recipe.source;
  return displayOrder.flatMap((id) =>
    stepsDone.includes(id) ? [] : steps.filter((step) => step.id === id),
  );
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
    const openedId = shown.leftoverIds?.[stop];
    const opened = openedId === undefined ? undefined : store.openLeftover(openedId, dayOf(at));
    if (opened) return { screen: "leftover detail", leftover: opened };
    const press = shown.leftoverPresses?.[stop];
    if (press && shown.leftoverId !== undefined) store.pressLeftover(shown.leftoverId, press, at);
    return;
  }
  const session = store.session(at);
  const planned = store.plan()?.recipe;
  const startsPlan =
    session === undefined && planned !== undefined && planned.id === shown.recipeId;
  if (shown.home) return startsPlan ? { screen: "session start" } : undefined;
  if (shown.stepId === undefined) {
    if (startsPlan)
      store.saveSession({ recipeId: planned.id, stepsDone: [], roundsDone: 0, idleFrom: at });
    return;
  }
  if (session === undefined || session.recipeId !== shown.recipeId) return;
  const recipe = store.recipe(session.recipeId);
  const [current, ...later] = recipe ? stepsAhead(recipe, session.stepsDone) : [];
  if (current !== undefined) {
    if (current.id !== shown.stepId || (shown.roundsDone ?? 0) !== session.roundsDone) return;
    const multiplier = store.plan()?.multiplier ?? 1;
    const timerMs = current.timer?.attention === "walk-away" ? current.timer.minutes * minuteMs : 0;
    const idleFrom = new Date(Math.max(session.idleFrom.getTime(), at.getTime() + timerMs));
    if (session.roundsDone + 1 < roundCount(current, multiplier)) {
      store.saveSession({ ...session, roundsDone: session.roundsDone + 1, idleFrom });
      return;
    }
    if (later.length > 0) {
      store.saveSession({
        ...session,
        stepsDone: [...session.stepsDone, current.id],
        roundsDone: 0,
        idleFrom,
      });
      return;
    }
  }
  const leftover = store.endSession(at);
  return leftover && { screen: "put away", leftover };
}

export async function currentScreen(
  store: Store,
  now: Date,
  opened: Opened,
): Promise<{ screen: string; refreshKind: string; shown: Shown }> {
  const session = store.session(now);
  const recipe = session && store.recipe(session.recipeId);
  if (session && recipe) {
    const ahead = stepsAhead(recipe, session.stepsDone);
    const multiplier = store.plan()?.multiplier ?? 1;
    return {
      screen: await stepScreen(recipe, session, multiplier, ahead, store.ingredient),
      refreshKind: "partial",
      shown: { recipeId: recipe.id, stepId: ahead[0]?.id, roundsDone: session.roundsDone },
    };
  }
  const plan = store.plan();
  if (opened?.screen === "session start" && plan) {
    return {
      screen: await sessionStart(plan, store.ingredient),
      refreshKind: "full",
      shown: { recipeId: plan.recipe.id },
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
  return {
    screen: await home(plan, leftovers, today, store.batteryLow()),
    refreshKind: "full",
    shown: {
      home: true,
      recipeId: plan?.recipe.id,
      leftoverIds: leftovers.map((leftover) => leftover.id),
    },
  };
}
