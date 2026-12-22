// Time to eating: how long a recipe takes at ×1 before it is on the table, the label the
// recipe lists show for it and the chips that filter by it.
import type { RecipeDocument, Timer } from "./recipe.ts";
import { openLiveOrFixtureStore, type Store } from "./store.ts";

export const chipMinutes = [20, 30, 45, 60];

export function chipMinutesFrom(within: string | undefined): number | undefined {
  return chipMinutes.find((minutes) => String(minutes) === within);
}

function timerMinutes(
  { source }: RecipeDocument,
  attention: NonNullable<Timer["attention"]>,
): number {
  return source.steps.reduce(
    (sum, { timer }) =>
      sum + (timer?.attention === attention ? (timer.upToMinutes ?? timer.minutes) : 0),
    0,
  );
}

// Hands-on minutes plus every walk-away timer at its upper end, rounded up to the next 5.
export function timeToEatingMinutes(recipe: RecipeDocument): number {
  const minutes = (recipe.additions.handsOnMinutes ?? 0) + timerMinutes(recipe, "walk-away");
  return Math.ceil(minutes / 5) * 5;
}

export function timeToEatingLabel(recipe: RecipeDocument): string {
  const minutes = timeToEatingMinutes(recipe);
  const handsOnMinutes = recipe.additions.handsOnMinutes ?? 0;
  return minutes < 120
    ? `about ${minutes} min · ${handsOnMinutes} hands-on`
    : `about ${Math.round(minutes / 60)} h · ${handsOnMinutes} min hands-on`;
}

export function timeToEatingReport(store: Pick<Store, "recipes">): string {
  const recipes = store.recipes();
  const chipCounts = chipMinutes.map(
    (minutes) =>
      `${minutes} min: ${recipes.filter((recipe) => timeToEatingMinutes(recipe) <= minutes).length}`,
  );
  const recipesExceeding = recipes.filter(
    (recipe) => timerMinutes(recipe, "hands-on") > (recipe.additions.handsOnMinutes ?? 0),
  );
  return [
    ...chipCounts,
    `Any: ${recipes.length}`,
    `hands-on timers exceed hands-on minutes: ${recipesExceeding.length} of ${recipes.length}`,
  ].join("\n");
}

if (import.meta.main) {
  const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
  console.log(timeToEatingReport(store));
  store.close();
}
