// How large each step's text settles on the step screen: a report over the corpus, and the steps of
// one recipe that don't fit.
import { isWalkAway, reasonToStayOut } from "./conductor.ts";
import type { Ingredient, RecipeDocument } from "./recipe.ts";
import { createRenderer, type Renderer } from "./renderer.ts";
import {
  largestStepPx,
  type StepView,
  smallestFontPx,
  stepScreen,
  stepUnfitMessage,
} from "./screens.ts";
import { oneDishView, stepsAhead } from "./session.ts";
import { multipliers, openLiveOrFixtureStore, type Store } from "./store.ts";

const sizeLabel = (sizePx: number) => (sizePx > 0 ? `${sizePx} px` : `under ${smallestFontPx} px`);

// sizePx is 0 for a step that doesn't fit with all its lines.
type StepSize = { recipeId: string; stepId: string; sizePx: number };
type IngredientByKey = (key: string) => Ingredient | undefined;

function viewCookedAlone(recipe: RecipeDocument, stepIndex: number, multiplier: number): StepView {
  const stepsDone = stepsAhead(recipe, [])
    .slice(0, stepIndex)
    .map(({ id }) => id);
  const progress = { recipeId: recipe.id, stepsDone, roundsDone: 0 };
  return oneDishView(recipe, progress, multiplier, stepIndex > 0);
}

// The step with all that a batch session never gives up: after each wait the recipe has, or after
// another dish's, which takes one line. None for a recipe that stays out of batch sessions.
function crowdedViews(view: StepView): StepView[] {
  const { recipe, step } = view.current;
  if (reasonToStayOut(recipe) !== undefined) return [];
  const othersWait = { ...step, timer: { minutes: 1 }, doneCue: undefined };
  const waits = recipe.source.steps.filter((other) => isWalkAway({ step: other }));
  return (waits.length > 0 ? waits : [othersWait]).map((wait) => ({
    ...view,
    upcoming: [],
    lastDone: view.current,
    follows: { recipe, step: wait },
    isBatchSession: true,
  }));
}

async function settledSizePx(
  view: StepView,
  ingredientByKey: IngredientByKey,
  renderer: Renderer,
): Promise<number> {
  const { recipe, step } = view.current;
  const screen = await stepScreen(view, ingredientByKey);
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

// The ids of the steps that don't fit at some multiplier: cooked alone, with "Next" and "Then"; in a
// batch session, without what a crowded step gives up.
export async function unfitSteps(
  recipe: RecipeDocument,
  ingredientByKey: IngredientByKey,
  renderer: Renderer,
): Promise<string[]> {
  const [smallest, ...larger] = multipliers;
  const largest = larger.pop() ?? smallest;
  const unfit: string[] = [];
  for (const [stepIndex, step] of stepsAhead(recipe, []).entries()) {
    const sizesPx: number[] = [];
    const measureAt = async (multiplier: number) => {
      const view = viewCookedAlone(recipe, stepIndex, multiplier);
      for (const shown of [view, ...crowdedViews(view)]) {
        sizesPx.push(await settledSizePx(shown, ingredientByKey, renderer));
      }
    };
    await measureAt(smallest);
    await measureAt(largest);
    if (Math.min(...sizesPx) < largestStepPx) {
      for (const multiplier of larger) await measureAt(multiplier);
    }
    if (sizesPx.includes(0)) unfit.push(step.id);
  }
  return unfit;
}

export async function stepSizesReport(store: Store, renderer: Renderer): Promise<string> {
  const measured: StepSize[] = [];
  for (const recipe of store.recipes()) {
    for (const [stepIndex, step] of stepsAhead(recipe, []).entries()) {
      const view = viewCookedAlone(recipe, stepIndex, 1);
      const sizePx = await settledSizePx(view, store.ingredient, renderer);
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
