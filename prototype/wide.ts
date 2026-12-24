// PROTOTYPE, never merged: serves the backoffice on invented recipes in three wide layouts, one port
// each, and with --pictures photographs them in WebKit.
import { mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createBackoffice } from "../server/backoffice.ts";
import { openLiveOrFixtureStore } from "../server/store.ts";

const now = new Date();
const store = openLiveOrFixtureStore(
  undefined,
  join(mkdtempSync(join(tmpdir(), "evey-wide-")), "fixture.sqlite"),
);
store.saveShops([
  { id: "supermarket", name: "Supermarket" },
  { id: "market", name: "Market" },
  { id: "asian-grocer", name: "Asian grocer" },
]);
const inventedNames = [
  "Baked miso aubergine", "Beef and burdock rice", "Braised daikon", "Chilled sesame noodles",
  "Crisp tofu with ginger", "Egg and leek rice bowl", "Fried rice with peas", "Grilled mackerel plate",
  "Mushroom butter udon", "Pork and potato stew", "Pumpkin croquettes", "Salmon rice balls",
  "Soy-glazed chicken", "Spinach with sesame", "Sweet omelette", "Teriyaki meatballs",
];
const fixtureRecipes = store.recipes();
inventedNames.forEach((english, index) => {
  const copied = structuredClone(fixtureRecipes[index % fixtureRecipes.length]);
  copied.id = `fixture-invented-${index}`;
  copied.source.name = { ...copied.source.name, english };
  store.importRecipe(copied);
});
store.planRecipe("fixture-chicken-vegetable-curry", now, 2);
store.planRecipe("fixture-ginger-pork-bowl", now, 1);
store.planRecipe("fixture-chicken-cabbage-pancake", now, 1);
store.planRecipe("fixture-cucumber-pickle", now, 1);
for (const key of ["carrot", "egg", "ginger", "tofu"]) store.putOnHand(key, now);
store.saveSession({ recipeId: "fixture-ginger-pork-bowl", stepsDone: 1, roundsDone: 0, idleFrom: now });
const renderer = { render: async () => ({ dataset: { settledPx: "39" } }), close: async () => {} };
const app = createBackoffice(store, () => new Date(), () => now, renderer as never);

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
const layouts = { rail: 8031, bar: 8032, panes: 8033 };
for (const [layout, port] of Object.entries(layouts)) {
  serve({
    port,
    fetch: async (request: Request) => {
      const response = await app.fetch(request);
      if (!response.headers.get("content-type")?.startsWith("text/html")) return response;
      const text = await response.text();
      const styled = text.replace("</style>", () => `${read("shared.css")}${read(`${layout}.css`)}</style>`);
      return new Response(styled, response);
    },
  });
  console.log(`${layout}: http://localhost:${port}/week`);
}

if (process.argv.includes("--pictures")) {
  const { webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE ?? "playwright-core");
  const browser = await webkit.launch({ executablePath: process.env.WEBKIT });
  const paths = { week: "/week", kitchen: "/kitchen", shopping: "/shopping", recipe: "/recipes/fixture-chicken-vegetable-curry" };
  const widths = [1024, 1280, 1440];
  await Promise.all(
    Object.entries(layouts).map(async ([layout, port]) => {
      for (const width of widths) {
        const context = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: width === 1280 ? 2 : 1 });
        await Promise.all(
          Object.entries(paths).map(async ([name, path]) => {
            const tab = await context.newPage();
            await tab.goto(`http://localhost:${port}${path}`);
            const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth);
            if (overflow > 0) console.log(`SIDEWAYS ${layout} ${name} ${width}: ${overflow}px`);
            const directory = width === 1280 ? "prototype/screens" : process.env.CHECKS;
            await tab.screenshot({ path: `${directory}/${layout}-${name}${width === 1280 ? "" : `-${width}`}.png` });
          }),
        );
        await context.close();
      }
    }),
  );
  await browser.close();
  process.exit(0);
}
