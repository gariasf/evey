import { createRenderer, type Renderer } from "./renderer.ts";
import { gridFloorPx, sessionStart, smallestMeasuredGridPx } from "./screens.ts";
import { openLiveOrFixtureStore, type Store } from "./store.ts";

const panelDiagonalInches = 7.5;
const panelPxPerInch = Math.hypot(800, 480) / panelDiagonalInches;
const millimetres = (sizePx: number) => ((sizePx / panelPxPerInch) * 25.4).toFixed(1);

export async function gridSizesReport(
  store: Store,
  renderer: Renderer,
  multiplier = 1,
): Promise<string> {
  const recipes = store.recipes();
  const idWidth = Math.max(0, ...recipes.map((recipe) => recipe.id.length));
  const rows: string[] = [];
  let fitCount = 0;
  let clippedListCount = 0;
  for (const recipe of recipes) {
    const screen = await sessionStart({ recipe, multiplier }, store.ingredient);
    const { gridPx, clipped } = (await renderer.render(screen)).dataset;
    if (gridPx === undefined) throw new Error(`${recipe.id}'s session start reported no grid size`);
    const sizePx = Number(gridPx);
    if (sizePx >= gridFloorPx) fitCount++;
    else if (clipped !== undefined) clippedListCount++;
    const size =
      sizePx > 0 ? `${sizePx} px  ${millimetres(sizePx)} mm` : `under ${smallestMeasuredGridPx} px`;
    rows.push(`${recipe.id.padEnd(idWidth)}  ${size}`);
  }
  const summary = `×${multiplier}: ${fitCount} of ${recipes.length} fit at ${millimetres(gridFloorPx)} mm (${gridFloorPx} px) or larger; of the ${recipes.length - fitCount} on the list, ${clippedListCount} clip`;
  return [...rows, summary].join("\n");
}

if (import.meta.main) {
  const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
  const renderer = createRenderer();
  try {
    console.log(await gridSizesReport(store, renderer, Number(process.argv[2] ?? 1)));
  } finally {
    await renderer.close();
    store.close();
  }
}
