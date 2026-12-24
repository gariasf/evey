// How large each step's text settles on the step screen: a report over the corpus, and the steps of
// one recipe that don't fit at all.
import type { Ingredient, RecipeDocument } from "./recipe.ts";
import { createRenderer, type Renderer } from "./renderer.ts";
import { largestStepPx, smallestFontPx, stepScreen, stepUnfitMessage } from "./screens.ts";
import { stepsAhead, walkAwaySeconds } from "./session.ts";
import { multipliers, openLiveOrFixtureStore, type Store } from "./store.ts";
import type { HeldEntry } from "./vocabulary.ts";

const runningTimerCount = 2;
const sizeLabel = (sizePx: number) => (sizePx > 0 ? `${sizePx} px` : `under ${smallestFontPx} px`);

type StepSize = { recipeId: string; stepId: string; sizePx: number };
type Lookups = {
  ingredientByKey: (key: string) => Ingredient | undefined;
  vocabulary: HeldEntry[];
};

// Each step's settled size on the step screen with the timers it would carry, 0 when it doesn't fit.
async function stepSizes(
  recipe: RecipeDocument,
  multiplier: number,
  { ingredientByKey, vocabulary }: Lookups,
  renderer: Renderer,
) {
  const measured: StepSize[] = [];
  const steps = stepsAhead(recipe, []);
  for (const [stepIndex, step] of steps.entries()) {
    const stepsBefore = steps.slice(0, stepIndex);
    const session = {
      recipeId: recipe.id,
      stepsDone: stepsBefore.map((stepBefore) => stepBefore.id),
      roundsDone: 0,
      idleFrom: new Date(0),
      timers: stepsBefore
        .filter(
          (timedStep) =>
            walkAwaySeconds(timedStep) > 0 &&
            !stepsBefore.some((stepBefore) => stepBefore.inputs.includes(timedStep.id)),
        )
        .slice(-runningTimerCount)
        .map((timedStep) => ({ stepId: timedStep.id, endsAtUnixSeconds: 0 })),
    };
    const { screen } = await stepScreen(
      recipe,
      session,
      multiplier,
      steps.slice(stepIndex),
      ingredientByKey,
      vocabulary,
      [],
    );
    const settledPx = await renderer.render(screen).then(
      (frame) => frame.dataset.settledPx,
      (error) => {
        if (error?.message === stepUnfitMessage(recipe.id, step.id)) return "0";
        throw error;
      },
    );
    if (settledPx === undefined) {
      throw new Error(`${recipe.id} step ${step.id} reported no settled size`);
    }
    measured.push({ recipeId: recipe.id, stepId: step.id, sizePx: Number(settledPx) });
  }
  return measured;
}

// The ids of the steps the terminal can't show, at the smallest multiplier or the largest.
export async function unfitSteps(
  recipe: RecipeDocument,
  lookups: Lookups,
  renderer: Renderer,
): Promise<string[]> {
  const unfit = new Set<string>();
  for (const multiplier of [Math.min(...multipliers), Math.max(...multipliers)]) {
    for (const { stepId, sizePx } of await stepSizes(recipe, multiplier, lookups, renderer)) {
      if (sizePx === 0) unfit.add(stepId);
    }
  }
  return [...unfit];
}

export async function stepSizesReport(store: Store, renderer: Renderer): Promise<string> {
  const lookups = { ingredientByKey: store.ingredient, vocabulary: store.vocabulary() };
  const measured: StepSize[] = [];
  for (const recipe of store.recipes()) {
    measured.push(...(await stepSizes(recipe, 1, lookups, renderer)));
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
