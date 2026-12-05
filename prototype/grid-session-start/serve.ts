// PROTOTYPE (#76): serves the frames to judge, one per press, each after a title card.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { encodePng } from "../../server/png.ts";
import type { RecipeDocument } from "../../server/recipe.ts";
import { createRenderer } from "../../server/renderer.ts";
import { sessionStart } from "../../server/screens.ts";
import { openLiveOrFixtureStore } from "../../server/store.ts";
import { openFitter } from "./fit.ts";
import { gridInSession, gridSessionStart, titleCard, typeMillimetres } from "./screens.ts";

const largestGridPx = 22;
const outputDirectory = new URL("./frames/", import.meta.url);
const store = openLiveOrFixtureStore(undefined);
const riceBowl: RecipeDocument = JSON.parse(
  readFileSync(new URL("./fixture-chicken-mushroom-rice-bowl.json", import.meta.url), "utf8"),
);
const curry = store.recipe("fixture-chicken-vegetable-curry") as RecipeDocument;
const fitter = await openFitter();
const fitted = async (screenAt: (fontPx: number) => string) => {
  const fontPx = await fitter.largestFittingPx(screenAt(largestGridPx), largestGridPx);
  return { screen: screenAt(fontPx), size: `${typeMillimetres(fontPx).toFixed(1)} mm type (${fontPx} px)` };
};

const bowlStart = await fitted((fontPx) => gridSessionStart(riceBowl, store.ingredient, fontPx));
const doneSteps = riceBowl.source.displayOrder.slice(0, 6);
const currentStep = riceBowl.source.displayOrder[6];
const bowlStruck = await fitted((fontPx) =>
  gridInSession(riceBowl, store.ingredient, fontPx, doneSteps, currentStep, "strike"),
);
const bowlShaded = await fitted((fontPx) =>
  gridInSession(riceBowl, store.ingredient, fontPx, doneSteps, currentStep, "shade"),
);
const curryStart = await fitted((fontPx) => gridSessionStart(curry, store.ingredient, fontPx));
await fitter.close();

const judged = [
  {
    name: "A-today",
    title: ["A · today's session start", "the ingredient list, fixture rice bowl"],
    screen: await sessionStart(riceBowl, store.ingredient),
  },
  {
    name: "B-grid-session-start",
    title: ["B · the grid as session start", `same recipe, ${bowlStart.size}`],
    screen: bowlStart.screen,
  },
  {
    name: "C1-in-session-struck",
    title: ["C1 · the grid during a session", `step 7 of 9, current inverted, done struck through, ${bowlStruck.size}`],
    screen: bowlStruck.screen,
  },
  {
    name: "C2-in-session-shaded",
    title: ["C2 · the grid during a session", `step 7 of 9, current inverted, done shaded, ${bowlShaded.size}`],
    screen: bowlShaded.screen,
  },
  {
    name: "D1-no-fit-today",
    title: ["D1 · a recipe that doesn't fit", "falls back to today's list (fixture curry)"],
    screen: await sessionStart(curry, store.ingredient),
  },
  {
    name: "D2-no-fit-small-grid",
    title: ["D2 · a recipe that doesn't fit", `falls back to the grid at ${curryStart.size}`],
    screen: curryStart.screen,
  },
];

const renderer = createRenderer();
mkdirSync(outputDirectory, { recursive: true });
const sequence: { name: string; png: Uint8Array; refreshKind: string }[] = [];
for (const { name, title, screen } of judged) {
  const titlePng = encodePng(await renderer.render(titleCard(title)));
  const framePng = encodePng(await renderer.render(screen));
  writeFileSync(new URL(`${name}.png`, outputDirectory), framePng);
  sequence.push({ name: `${name} title`, png: titlePng, refreshKind: "partial" });
  sequence.push({ name, png: framePng, refreshKind: "full" });
  console.log(`${name}: ${title[1]}`);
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
  .post("/show/:index", (context) => {
    next = Number(context.req.param("index")) % sequence.length;
    return context.text(`next press shows ${sequence[next].name}\n`);
  });
serve({ fetch: app.fetch, port: 8021 }, () => console.log("prototype frames on port 8021"));
