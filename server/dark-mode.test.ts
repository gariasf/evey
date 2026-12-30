import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { serve } from "@hono/node-server";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { createBackoffice } from "./backoffice.ts";
import { chromiumPath, createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore } from "./store.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-dark-mode-"));
const curry = "fixture-chicken-vegetable-curry";
const store = openLiveOrFixtureStore(undefined, join(temporaryDirectory, "store.sqlite"));
const renderer = createRenderer();
let browser: Browser;
let server: Server;
let address: string;
before(async () => {
  store.planRecipe(curry, new Date(), 2);
  store.saveSession({ recipeId: curry, stepsDone: [], roundsDone: 0, idleFrom: new Date() });
  const { fetch } = createBackoffice(
    store,
    () => new Date(),
    () => undefined,
    renderer,
  );
  server = serve({ fetch, hostname: "127.0.0.1", port: 0 }) as Server;
  await once(server, "listening");
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await puppeteer.launch({
    executablePath: chromiumPath,
    headless: "shell",
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
  });
});
after(async () => {
  await browser.close();
  await renderer.close();
  server.close();
  store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

type Look = "light" | "dark";
const setLook = (page: Page, look: Look) =>
  page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: look }]);

async function openIn(look: Look, path: string, width = 390) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5_000);
  await setLook(page, look);
  await page.setViewport({ width, height: 800 });
  await page.goto(address + path);
  return page;
}

async function paste(page: Page, recipeDocument: unknown, answerSelector: string) {
  await page.$eval(
    "[name=pasted]",
    (field, text) => {
      (field as HTMLTextAreaElement).value = text;
    },
    JSON.stringify(recipeDocument),
  );
  await page.click("form.stacked button");
  await page.waitForSelector(answerSelector);
}

const soup = store.recipe("fixture-miso-soup") ?? assert.fail("no soup among the fixtures");
const [firstLine, ...otherLines] = soup.source.ingredients;
const soupWithNewIngredient = {
  ...soup,
  id: "new-soup",
  source: {
    ...soup.source,
    ingredients: [{ ...firstLine, ingredientKey: "goose-egg" }, ...otherLines],
  },
};

const pages: Record<string, { path: string; act?: (page: Page) => Promise<void> }> = {
  Week: { path: "/week?within=45" },
  Shopping: { path: "/shopping" },
  Kitchen: { path: "/kitchen" },
  Recipes: { path: "/recipes" },
  "a recipe": { path: `/recipes/${curry}` },
  "a recipe's additions": { path: `/recipes/${curry}/additions` },
  "Add a recipe": { path: "/recipes/add" },
  review: {
    path: "/recipes/add",
    act: (page) => paste(page, soupWithNewIngredient, "[action='/recipes/approve'] select"),
  },
  "a refused paste": {
    path: "/recipes/add",
    act: (page) => paste(page, {}, "[role=alert] li"),
  },
  "Delete recipes": {
    path: "/recipes/delete",
    act: (page) => page.click("input[type=checkbox]:not(:disabled)"),
  },
  "an unknown recipe": { path: "/recipes/none-such" },
};

// What is too faint to read or to find, by WCAG 2's contrast ratio, with the ratio it has.
function faintParts() {
  type Colour = { red: number; green: number; blue: number; alpha: number };
  const colourFrom = (text: string): Colour => {
    const [red, green, blue, alpha = 1] = (text.match(/[\d.]+/g) ?? []).map(Number);
    return { red, green, blue, alpha };
  };
  const luminance = ({ red, green, blue }: Colour) => {
    const [linearRed, linearGreen, linearBlue] = [red, green, blue].map((channel) => {
      const share = channel / 255;
      return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * linearRed + 0.7152 * linearGreen + 0.0722 * linearBlue;
  };
  const contrast = (first: Colour, second: Colour) => {
    const luminances = [luminance(first), luminance(second)];
    return (Math.max(...luminances) + 0.05) / (Math.min(...luminances) + 0.05);
  };
  const groundOf = (element: Element | null): Colour => {
    if (!element) return { red: 255, green: 255, blue: 255, alpha: 1 };
    const colour = colourFrom(getComputedStyle(element).backgroundColor);
    return colour.alpha > 0 ? colour : groundOf(element.parentElement);
  };
  for (const fold of document.querySelectorAll("main details")) fold.setAttribute("open", "");
  const faintByDesign = matchMedia("(prefers-color-scheme: light)").matches && ".stepper button";
  const faint: string[] = [];
  const noteIfFaint = (what: string, element: Element, ratio: number, floor: number) => {
    if (ratio >= floor) return;
    const words = element.textContent?.trim().slice(0, 30) || element.getAttribute("name");
    faint.push(
      `${what} of ${element.localName}.${element.className} "${words}": ${ratio.toFixed(2)}`,
    );
  };
  for (const element of document.querySelectorAll("body, body *")) {
    if (!element.checkVisibility() || element.matches("script, :disabled, :disabled *")) continue;
    const style = getComputedStyle(element);
    const ground = groundOf(element);
    const isField = element.matches("input, select, textarea");
    const hasText = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    );
    const isEmptyBox = element.matches("[type=checkbox]:not(:checked)");
    if ((isField && !isEmptyBox) || hasText)
      noteIfFaint("text", element, contrast(colourFrom(style.color), ground), 4.5);
    if (element.matches("[placeholder]")) {
      const { color } = getComputedStyle(element, "::placeholder");
      noteIfFaint("placeholder", element, contrast(colourFrom(color), ground), 4.5);
    }
    if (faintByDesign && element.matches(faintByDesign)) continue;
    if (isField || element.matches("button:not(.tick), .control:not(.chips *), .chips, .mark")) {
      const around = groundOf(element.parentElement);
      const edgeContrast = contrast(colourFrom(style.borderTopColor), around);
      noteIfFaint("edge", element, Math.max(edgeContrast, contrast(ground, around)), 3);
    }
  }
  const pageLuminance = luminance(groundOf(document.documentElement));
  return { faint, pageLuminance };
}

for (const look of ["light", "dark"] as const) {
  test(`every page is ${look} when the device is, with its text and edges clear`, async () => {
    for (const [name, { path, act }] of Object.entries(pages)) {
      for (const width of [390, 1280]) {
        const page = await openIn(look, path, width);
        await act?.(page);
        const { faint, pageLuminance } = await page.evaluate(faintParts);
        assert.equal(pageLuminance < 0.05, look === "dark", `${name} at ${width}`);
        assert.deepEqual(faint, [], `${name} at ${width}`);
        await page.close();
      }
    }
  });
}

// Canvas is what the browser paints before a page's style arrives, and theme-color what is around it.
const coloursShown = (page: Page) =>
  page.evaluate(() => {
    const themeColour = [
      ...document.querySelectorAll<HTMLMetaElement>("meta[name=theme-color]"),
    ].find(({ media }) => matchMedia(media).matches);
    const swatch = document.body.appendChild(document.createElement("i"));
    const computed = (colour: string) => {
      swatch.style.color = colour;
      return getComputedStyle(swatch).color;
    };
    const colours = {
      ground: getComputedStyle(document.documentElement).backgroundColor,
      aroundPage: computed(themeColour?.content ?? ""),
      canvas: computed("Canvas"),
    };
    swatch.remove();
    return colours;
  });

test("an open page follows the device's setting without a reload, with the browser's own parts", async () => {
  const page = await openIn("light", "/week");
  const light = await coloursShown(page);
  await setLook(page, "dark");
  const dark = await coloursShown(page);
  assert.notEqual(dark.ground, light.ground);
  assert.notEqual(dark.canvas, light.canvas);
  assert.equal(light.aroundPage, light.ground);
  assert.equal(dark.aroundPage, dark.ground);
  await page.close();
});
