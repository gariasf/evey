import { createRenderer, type Renderer } from "./renderer.ts";
import { gridFloorPx, sessionStart, smallestMeasuredGridPx } from "./screens.ts";
import { openLiveOrFixtureStore, type Store } from "./store.ts";

const panelPxPerInch = 124;
const millimetres = (sizePx: number) => ((sizePx / panelPxPerInch) * 25.4).toFixed(1);

export async function gridSizesReport(store: Store, renderer: Renderer): Promise<string> {
  const recipes = store.recipes();
  const idWidth = Math.max(0, ...recipes.map((recipe) => recipe.id.length));
  const rows: string[] = [];
  let fitCount = 0;
  for (const recipe of recipes) {
    const screen = await sessionStart({ recipe, multiplier: 1 }, store.ingredient);
    const sizePx = Number((await renderer.render(screen)).dataset.gridPx);
    if (sizePx >= gridFloorPx) fitCount++;
    const size =
      sizePx > 0 ? `${sizePx} px  ${millimetres(sizePx)} mm` : `under ${smallestMeasuredGridPx} px`;
    rows.push(`${recipe.id.padEnd(idWidth)}  ${size}`);
  }
  const count = `${fitCount} of ${recipes.length} fit at ${millimetres(gridFloorPx)} mm (${gridFloorPx} px) or larger`;
  return [...rows, count].join("\n");
}

if (import.meta.main) {
  const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
  const renderer = createRenderer();
  try {
    console.log(await gridSizesReport(store, renderer));
  } finally {
    await renderer.close();
    store.close();
  }
}
