import { createRenderer, type Renderer } from "./renderer.ts";
import { largestStepPx, smallestFontPx, stepScreen, stepUnfitMessage } from "./screens.ts";
import { stepsAhead, walkAwaySeconds } from "./session.ts";
import { openLiveOrFixtureStore, type Store } from "./store.ts";

const runningTimerCount = 2;
const sizeLabel = (sizePx: number) => (sizePx > 0 ? `${sizePx} px` : `under ${smallestFontPx} px`);

export async function stepSizesReport(store: Store, renderer: Renderer): Promise<string> {
  const vocabulary = store.vocabulary();
  const measured: { recipeId: string; stepId: string; sizePx: number }[] = [];
  for (const recipe of store.recipes()) {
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
        1,
        steps.slice(stepIndex),
        store.ingredient,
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
