// PROTOTYPE (#77): serves the frames to judge, one per press, each after a title card.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { encodePng } from "../../server/png.ts";
import type { RecipeDocument, Step } from "../../server/recipe.ts";
import { createRenderer } from "../../server/renderer.ts";
import { openLiveOrFixtureStore } from "../../server/store.ts";
import { openFitter } from "./fit.ts";
import { pictogramNames } from "./icons.ts";
import {
  type Additions,
  gridSessionStart,
  pictureLadder,
  stepScreen,
  titleCard,
  typeMillimetres,
} from "./screens.ts";

const largestGridPx = 22;
const outputDirectory = new URL("./frames/", import.meta.url);
const store = openLiveOrFixtureStore(undefined);
const bowl: RecipeDocument = JSON.parse(
  readFileSync(new URL("./fixture-chicken-mushroom-rice-bowl.json", import.meta.url), "utf8"),
);
const localWordsPath = process.env.LOCAL_WORDS_PATH ?? "";
const localWords: Record<string, string> = existsSync(localWordsPath)
  ? JSON.parse(readFileSync(localWordsPath, "utf8"))
  : {};
const localWord = { word: "cover", gloss: localWords.cover ?? "local word" };
const howTo = { word: "simmer", line: "small bubbles at the edge, never a rolling boil; turn the heat down once it bubbles" };

const fitter = await openFitter();
const grid = async (additions: Additions) => {
  const screenAt = (fontPx: number) => gridSessionStart(bowl, store.ingredient, fontPx, additions);
  const fontPx = await fitter.largestFittingPx(screenAt(largestGridPx), largestGridPx);
  return { screen: screenAt(fontPx), size: `${typeMillimetres(fontPx).toFixed(1)} mm grid type` };
};
const stepById = new Map(bowl.source.steps.map((step) => [step.id, step]));
const order = bowl.source.displayOrder;
const step8 = (additions: Additions) =>
  stepScreen(bowl, order.slice(0, 7), order.slice(7).map((id) => stepById.get(id) as Step), store.ingredient, additions);

const gridToday = await grid({});
const gridBeside = await grid({ shelfName: "beside" });
const gridInPlace = await grid({ shelfName: "in place" });
const gridEquipmentText = await grid({ equipment: "text" });
const gridPictures = await grid({ equipment: "picture", pictureSizePx: 36 });
const gridBoxes = await grid({ shelfName: "in place", gridBoxes: true });
await fitter.close();
const everything: Additions = { shelfName: "in place", localWord, howTo, equipment: "text" };

const judged = [
  { name: "R1-0-grid-today", title: ["Round 1 · words", `0 · session start today, ${gridToday.size}`], screen: gridToday.screen },
  { name: "R1-1-grid-shelf-beside", title: ["1 · shelf names beside", `${gridBeside.size}`], screen: gridBeside.screen },
  { name: "R1-2-grid-shelf-in-place", title: ["2 · shelf names in place", `${gridInPlace.size}`], screen: gridInPlace.screen },
  { name: "R1-3-step-today", title: ["3 · step 8 today", "nothing added"], screen: step8({}) },
  { name: "R1-4-step-shelf-beside", title: ["4 · step 8", "shelf name beside"], screen: step8({ shelfName: "beside" }) },
  { name: "R1-5-step-shelf-in-place", title: ["5 · step 8", "shelf name in place"], screen: step8({ shelfName: "in place" }) },
  { name: "R1-6-step-local-word", title: ["6 · step 8", "local-language word inline"], screen: step8({ localWord }), local: true },
  { name: "R1-7-step-how-to", title: ["7 · step 8", "how-to line under the step"], screen: step8({ howTo }) },
  { name: "R2-8-grid-boxes", title: ["Round 2 · grid and equipment", `8 · frame 2, each ingredient box reaches its step, ${gridBoxes.size}`], screen: gridBoxes.screen },
  { name: "R2-9-step-equipment-text", title: ["9 · step 8", "equipment in text"], screen: step8({ equipment: "text" }) },
  { name: "R2-10-grid-get-out-text", title: ["10 · session start", `get out: equipment and utensils, ${gridEquipmentText.size}`], screen: gridEquipmentText.screen },
  { name: "R2-11-step-picture-48", title: ["11 · step 8", "equipment picture, 48 px"], screen: step8({ equipment: "picture", pictureSizePx: 48 }) },
  { name: "R2-12-grid-get-out-pictures-36", title: ["12 · session start", `get out with pictures, 36 px, ${gridPictures.size}`], screen: gridPictures.screen },
  { name: "R2-13-picture-sizes", title: ["13 · picture sizes", "24, 32, 36 and 48 px"], screen: pictureLadder(pictogramNames, [24, 32, 36, 48]) },
  { name: "R3-14-step-everything-italic", title: ["Round 3 · told apart", "14 · everything added, ours in italic"], screen: step8({ ...everything, marker: "italic" }) },
  { name: "R3-15-step-everything-boxed", title: ["15 · everything added", "ours in a box"], screen: step8({ ...everything, marker: "box" }) },
];

const renderer = createRenderer();
mkdirSync(outputDirectory, { recursive: true });
const sequence: { name: string; png: Uint8Array; refreshKind: string }[] = [];
for (const { name, title, screen, local } of judged) {
  const titlePng = encodePng(await renderer.render(titleCard(title)));
  const framePng = encodePng(await renderer.render(screen));
  if (!local) writeFileSync(new URL(`${name}.png`, outputDirectory), framePng);
  sequence.push({ name: `${name} title`, png: titlePng, refreshKind: "partial" });
  sequence.push({ name, png: framePng, refreshKind: "full" });
  console.log(`${name}: ${title.join(" · ")}`);
}

let next = 0;
const app = new Hono()
  .post("/terminal", (context) => {
    const { name, png, refreshKind } = sequence[next];
    console.log(`serving ${next} ${name}`);
    next = (next + 1) % sequence.length;
    return context.body(png, 200, {
      "Content-Type": "image/png",
      "Frame-Id": `prototype${String(Date.now()).slice(-8)}`,
      "Refresh-Kind": refreshKind,
    });
  })
  .post("/show/:frame", (context) => {
    next = (Number(context.req.param("frame")) * 2) % sequence.length;
    return context.text(`next press shows ${sequence[next].name}\n`);
  });
serve({ fetch: app.fetch, port: 8021 }, () => console.log("prototype frames on port 8021"));
