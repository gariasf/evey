import type { RecipeDocument, Step } from "./recipe.ts";
import { emptySessionStart, sessionStart, stepScreen } from "./screens.ts";
import type { Store } from "./store.ts";

export function stepsAhead(recipe: RecipeDocument, stepsDone: string[]): Step[] {
  const { steps, displayOrder } = recipe.source;
  return displayOrder.flatMap((id) =>
    stepsDone.includes(id) ? [] : steps.filter((step) => step.id === id),
  );
}

export function pressNext(store: Store, frameId: string) {
  const shown = store.shownByFrame(frameId);
  if (shown === undefined) return;
  const session = store.session();
  if (shown.stepId === undefined) {
    const planned = store.plan()?.recipe;
    if (session === undefined && planned !== undefined && planned.id === shown.recipeId) {
      store.saveSession({ recipeId: planned.id, stepsDone: [] });
    }
    return;
  }
  if (session === undefined || session.recipeId !== shown.recipeId) return;
  const recipe = store.recipe(session.recipeId);
  const [current, ...later] = recipe ? stepsAhead(recipe, session.stepsDone) : [];
  if (current === undefined) {
    store.endSession();
    return;
  }
  if (current.id !== shown.stepId) return;
  if (later.length === 0) store.endSession();
  else store.saveSession({ ...session, stepsDone: [...session.stepsDone, current.id] });
}

export async function currentScreen(store: Store) {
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
  return {
    screen: plan
      ? await sessionStart(plan.recipe, plan.multiplier, store.ingredient)
      : emptySessionStart,
    refreshKind: "full",
    shown: { recipeId: plan?.recipe.id },
  };
}
