// How large each step's text settles on the step screen: a report over the corpus, and the steps of
// one recipe that don't fit whole.
import type { Ingredient, RecipeDocument } from "./recipe.ts";
import { createRenderer, type Renderer } from "./renderer.ts";
import { largestStepPx, smallestFontPx, stepScreen, stepUnfitMessage } from "./screens.ts";
import { stepsAhead } from "./session.ts";
import { multipliers, openLiveOrFixtureStore, type Store } from "./store.ts";

const sizeLabel = (sizePx: number) => (sizePx > 0 ? `${sizePx} px` : `under ${smallestFontPx} px`);

// sizePx is 0 for a step that doesn't fit with all its lines.
type StepSize = { recipeId: string; stepId: string; sizePx: number };
type IngredientByKey = (key: string) => Ingredient | undefined;

async function settledSizePx(
  recipe: RecipeDocument,
  stepIndex: number,
  multiplier: number,
  ingredientByKey: IngredientByKey,
  renderer: Renderer,
): Promise<number> {
  const steps = stepsAhead(recipe, []);
  const step = steps[stepIndex];
  const stepsBefore = steps.slice(0, stepIndex);
  const session = {
    recipeId: recipe.id,
    stepsDone: stepsBefore.map((stepBefore) => stepBefore.id),
    roundsDone: 0,
    idleFrom: new Date(0),
  };
  const screen = await stepScreen(
    recipe,
    session,
    multiplier,
    steps.slice(stepIndex),
    ingredientByKey,
    stepIndex > 0,
  );
  const settledPx = await renderer.render(screen).then(
    ({ dataset }) => (dataset.droppedLines === undefined ? dataset.settledPx : "0"),
    (error) => {
      if (error?.message === stepUnfitMessage(recipe.id, step.id)) return "0";
      throw error;
    },
  );
  if (settledPx === undefined) {
    throw new Error(`${recipe.id} step ${step.id} reported no settled size`);
  }
  return Number(settledPx);
}

// The ids of the steps the terminal can't show whole at some multiplier.
export async function unfitSteps(
  recipe: RecipeDocument,
  ingredientByKey: IngredientByKey,
  renderer: Renderer,
): Promise<string[]> {
  const [smallest, ...larger] = multipliers;
  const largest = larger.pop() ?? smallest;
  const unfit: string[] = [];
  for (const [stepIndex, step] of stepsAhead(recipe, []).entries()) {
    const sizePxAt = (multiplier: number) =>
      settledSizePx(recipe, stepIndex, multiplier, ingredientByKey, renderer);
    const sizesPx = [await sizePxAt(smallest), await sizePxAt(largest)];
    if (Math.min(...sizesPx) < largestStepPx) {
      for (const multiplier of larger) sizesPx.push(await sizePxAt(multiplier));
    }
    if (sizesPx.includes(0)) unfit.push(step.id);
  }
  return unfit;
}

export async function stepSizesReport(store: Store, renderer: Renderer): Promise<string> {
  const measured: StepSize[] = [];
  for (const recipe of store.recipes()) {
    for (const [stepIndex, step] of stepsAhead(recipe, []).entries()) {
      const sizePx = await settledSizePx(recipe, stepIndex, 1, store.ingredient, renderer);
      measured.push({ recipeId: recipe.id, stepId: step.id, sizePx });
    }
  }
  const shrunk = measured.filter(({ sizePx }) => sizePx < largestStepPx);
  const recipeIdWidth = Math.max(0, ...shrunk.map(({ recipeId }) => recipeId.length));
  const stepIdWidth = Math.max(0, ...shrunk.map(({ stepId }) => stepId.length));
  const rows = shrunk.map(
    ({ recipeId, stepId, sizePx }) =>
      `${recipeId.padEnd(recipeIdWidth)}  ${stepId.padEnd(stepIdWidth)}  ${sizeLabel(sizePx)}`,
  );
  const bySize = measured.toSorted((first, second) => first.sizePx - second.sizePx);
  const worst = bySize
    .slice(0, 1)
    .map(({ recipeId, stepId, sizePx }) => `worst: ${recipeId} ${stepId} ${sizeLabel(sizePx)}`);
  const settledSizesPx = [...new Set(bySize.map(({ sizePx }) => sizePx))].reverse();
  const counts = settledSizesPx.map(
    (settledPx) =>
      `${sizeLabel(settledPx)}: ${measured.filter(({ sizePx }) => sizePx === settledPx).length}`,
  );
  return [...rows, ...worst, ...counts].join("\n");
}

if (import.meta.main) {
  const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
  const renderer = createRenderer();
  try {
    console.log(await stepSizesReport(store, renderer));
  } finally {
    await renderer.close();
    store.close();
  }
}
