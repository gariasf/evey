// Time to eating: how long a recipe takes at ×1 before it is on the table, the label Week shows
// for it and the chips that filter by it.
import type { RecipeDocument } from "./recipe.ts";
import { openLiveOrFixtureStore, type Store } from "./store.ts";

export const chipMinutes = [20, 30, 45, 60];

// Hands-on minutes plus every walk-away timer at its upper end, rounded up to the next 5.
export function timeToEatingMinutes({ source, additions }: RecipeDocument): number {
  const walkAwayMinutes = source.steps.flatMap(({ timer }) =>
    timer?.attention === "walk-away" ? [timer.upToMinutes ?? timer.minutes] : [],
  );
  const minutes = walkAwayMinutes.reduce(
    (sum, timerMinutes) => sum + timerMinutes,
    additions.handsOnMinutes ?? 0,
  );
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
    (chip) =>
      `${chip} min: ${recipes.filter((recipe) => timeToEatingMinutes(recipe) <= chip).length}`,
  );
  const exceeding = recipes.filter(({ source, additions }) => {
    const handsOnTimerMinutes = source.steps.reduce(
      (sum, { timer }) =>
        sum + (timer?.attention === "hands-on" ? (timer.upToMinutes ?? timer.minutes) : 0),
      0,
    );
    return handsOnTimerMinutes > (additions.handsOnMinutes ?? 0);
  });
  return [
    ...chipCounts,
    `Any: ${recipes.length}`,
    `hands-on timers exceed hands-on minutes: ${exceeding.length} of ${recipes.length}`,
  ].join("\n");
}

if (import.meta.main) {
  const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
  console.log(timeToEatingReport(store));
  store.close();
}
