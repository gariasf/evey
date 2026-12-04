import type { RecipeDocument, Step } from "./recipe.ts";
import { emptySessionStart, sessionStart, stepScreen } from "./screens.ts";
import type { Store } from "./store.ts";

export function stepsAhead(recipe: RecipeDocument, stepsDone: string[]): Step[] {
  const { steps, displayOrder } = recipe.source;
  return displayOrder.flatMap((id) =>
    stepsDone.includes(id) ? [] : steps.filter((step) => step.id === id),
  );
}

export function pressNext(store: Store) {
  const session = store.session();
  if (session === undefined) {
    const recipe = store.plannedRecipe();
    if (recipe) store.saveSession({ recipeId: recipe.id, stepsDone: [] });
    return;
  }
  const recipe = store.recipe(session.recipeId);
  const [current, ...later] = recipe ? stepsAhead(recipe, session.stepsDone) : [];
  if (current === undefined || later.length === 0) store.endSession();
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
    };
  }
  const planned = store.plannedRecipe();
  return {
    screen: planned ? await sessionStart(planned, store.ingredient) : emptySessionStart,
    refreshKind: "full",
  };
}
