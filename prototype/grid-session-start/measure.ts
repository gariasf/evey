// PROTOTYPE (#76): how much of the store's corpus fits as a full-screen grid. Prints counts only.
import { openLiveOrFixtureStore } from "../../server/store.ts";
import { openFitter } from "./fit.ts";
import { gridInSession, gridSessionStart, gridTable, typeMillimetres } from "./screens.ts";

const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
const recipes = store.recipes();
const fitter = await openFitter();

const layouts = {
  "session start (dish head, foot)": (recipe: (typeof recipes)[number]) =>
    gridSessionStart(recipe, store.ingredient, 20),
  "in session / Grid key (head only)": (recipe: (typeof recipes)[number]) =>
    gridInSession(recipe, store.ingredient, 20, [], recipe.source.displayOrder[0]),
};
const thresholdsPx = [17, 15, 12];
const undrawable = recipes.filter((recipe) => gridTable(recipe, store.ingredient) === undefined);
const drawable = recipes.filter((recipe) => !undrawable.includes(recipe));
console.log(`recipes=${recipes.length} drawable=${drawable.length} undrawable=${undrawable.length}`);
const rowCounts = drawable.map((recipe) => recipe.source.ingredients.length).sort((a, b) => a - b);
const stepCounts = drawable.map((recipe) => recipe.source.steps.length).sort((a, b) => a - b);
const median = (values: number[]) => values[values.length >> 1];
console.log(
  `ingredient rows median=${median(rowCounts)} max=${rowCounts.at(-1)} · steps median=${median(stepCounts)} max=${stepCounts.at(-1)}`,
);
const fitsByRecipe: Record<string, Record<string, number>> = {};
for (const [layoutName, screenOf] of Object.entries(layouts)) {
  const fitPx: number[] = [];
  for (const recipe of drawable) {
    const fontPx = await fitter.largestFittingPx(screenOf(recipe));
    fitPx.push(fontPx);
    fitsByRecipe[recipe.id] ??= {};
    fitsByRecipe[recipe.id][layoutName] = fontPx;
  }
  const counts = thresholdsPx.map((thresholdPx) => {
    const count = fitPx.filter((fontPx) => fontPx >= thresholdPx).length;
    return `>=${typeMillimetres(thresholdPx).toFixed(1)}mm (${thresholdPx}px): ${count}/${drawable.length} (${Math.round((100 * count) / drawable.length)}%)`;
  });
  console.log(`${layoutName}\n  ${counts.join("\n  ")}\n  median ${median([...fitPx].sort((a, b) => a - b))}px`);
}
const sessionStartLayout = Object.keys(layouts)[0];
for (const recipe of drawable) {
  const fontPx = fitsByRecipe[recipe.id][sessionStartLayout];
  if (fontPx >= 15) continue;
  const { ingredients, steps } = recipe.source;
  const names = ingredients.map((line) => (store.ingredient(line.ingredientKey)?.name ?? line.ingredientKey).length);
  console.log(
    `misfit at ${fontPx}px: rows=${ingredients.length} steps=${steps.length} longest step=${Math.max(...steps.map((step) => step.text.length))} chars, longest ingredient name=${Math.max(...names)} chars`,
  );
}
if (process.argv.includes("--per-recipe")) {
  for (const [id, fits] of Object.entries(fitsByRecipe)) console.log(id, JSON.stringify(fits));
}
await fitter.close();
store.close();
