import { dayOf } from "./leftovers.ts";
import type { RecipeDocument, Step } from "./recipe.ts";
import { roundCount } from "./scaling.ts";
import { home, putAway, sessionStart, stepScreen } from "./screens.ts";
import type { Opened, Store } from "./store.ts";

export function stepsAhead(recipe: RecipeDocument, stepsDone: string[]): Step[] {
  const { steps, displayOrder } = recipe.source;
  return displayOrder.flatMap((id) =>
    stepsDone.includes(id) ? [] : steps.filter((step) => step.id === id),
  );
}

export function pressNext(store: Store, frameId: string, at: Date): Opened {
  const shown = store.shownByFrame(frameId);
  if (shown === undefined) return;
  const session = store.session();
  const planned = store.plan()?.recipe;
  const startsPlan =
    session === undefined && planned !== undefined && planned.id === shown.recipeId;
  if (shown.home) return startsPlan ? { screen: "session start" } : undefined;
  if (shown.stepId === undefined) {
    if (startsPlan) store.saveSession({ recipeId: planned.id, stepsDone: [], roundsDone: 0 });
    return;
  }
  if (session === undefined || session.recipeId !== shown.recipeId) return;
  const recipe = store.recipe(session.recipeId);
  const [current, ...later] = recipe ? stepsAhead(recipe, session.stepsDone) : [];
  if (current !== undefined) {
    if (current.id !== shown.stepId || (shown.roundsDone ?? 0) !== session.roundsDone) return;
    const multiplier = store.plan()?.multiplier ?? 1;
    if (session.roundsDone + 1 < roundCount(current, multiplier)) {
      store.saveSession({ ...session, roundsDone: session.roundsDone + 1 });
      return;
    }
    if (later.length > 0) {
      store.saveSession({
        ...session,
        stepsDone: [...session.stepsDone, current.id],
        roundsDone: 0,
      });
      return;
    }
  }
  const leftover = store.endSession(at);
  return leftover && { screen: "put away", leftover };
}

export async function currentScreen(store: Store, now: Date, opened: Opened) {
  const session = store.session();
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
  if (opened?.screen === "put away") {
    return { screen: await putAway(opened.leftover), refreshKind: "full", shown: {} };
  }
  const today = dayOf(now);
  return {
    screen: await home(plan, store.leftovers(today), today),
    refreshKind: "full",
    shown: { home: true, recipeId: plan?.recipe.id },
  };
}
