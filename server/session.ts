import { dayOf, type Leftover } from "./leftovers.ts";
import type { RecipeDocument, Step } from "./recipe.ts";
import { home, putAway, sessionStart, stepScreen } from "./screens.ts";
import type { Store } from "./store.ts";

export type Opened = "session start" | Leftover | undefined;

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
  if (shown.home) {
    if (session === undefined && planned !== undefined && planned.id === shown.recipeId) {
      return "session start";
    }
    return;
  }
  if (shown.stepId === undefined) {
    if (session === undefined && planned !== undefined && planned.id === shown.recipeId) {
      store.saveSession({ recipeId: planned.id, stepsDone: [] });
    }
    return;
  }
  if (session === undefined || session.recipeId !== shown.recipeId) return;
  const recipe = store.recipe(session.recipeId);
  const [current, ...later] = recipe ? stepsAhead(recipe, session.stepsDone) : [];
  if (current === undefined) return store.endSession(at);
  if (current.id !== shown.stepId) return;
  if (later.length === 0) return store.endSession(at);
  store.saveSession({ ...session, stepsDone: [...session.stepsDone, current.id] });
}

export async function currentScreen(store: Store, now: Date, opened: Opened) {
  const session = store.session();
  const recipe = session && store.recipe(session.recipeId);
  if (session && recipe) {
    const ahead = stepsAhead(recipe, session.stepsDone);
    return {
      screen: await stepScreen(recipe, session.stepsDone, ahead, store.ingredient),
      refreshKind: "partial",
      shown: { recipeId: recipe.id, stepId: ahead[0]?.id },
    };
  }
  const plan = store.plan();
  if (opened === "session start" && plan) {
    return {
      screen: await sessionStart(plan, store.ingredient),
      refreshKind: "full",
      shown: { recipeId: plan.recipe.id },
    };
  }
  if (typeof opened === "object") {
    return { screen: await putAway(opened), refreshKind: "full", shown: {} };
  }
  const today = dayOf(now);
  store.ageOutLeftovers(today);
  return {
    screen: await home(plan, store.leftovers(), today),
    refreshKind: "full",
    shown: { home: true, recipeId: plan?.recipe.id },
  };
}
