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

async function paste(page: Page, recipeDocument: unknown) {
  await page.$eval(
    "[name=pasted]",
    (field, text) => {
      (field as HTMLTextAreaElement).value = text;
      document.querySelector("main")?.setAttribute("data-old", "");
    },
    JSON.stringify(recipeDocument),
  );
  await page.click("form.stacked button");
  await page.waitForSelector("main:not([data-old])");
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
  "Add a recipe": { path: "/recipes/add" },
  review: { path: "/recipes/add", act: (page) => paste(page, soupWithNewIngredient) },
  "a refused paste": { path: "/recipes/add", act: (page) => paste(page, {}) },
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
    const [darker, lighter] = [luminance(first), luminance(second)].sort((a, b) => a - b);
    return (lighter + 0.05) / (darker + 0.05);
  };
  const groundOf = (element: Element | null): Colour => {
    if (!element) return { red: 255, green: 255, blue: 255, alpha: 1 };
    const colour = colourFrom(getComputedStyle(element).backgroundColor);
    return colour.alpha > 0 ? colour : groundOf(element.parentElement);
  };
  for (const fold of document.querySelectorAll("main details")) fold.setAttribute("open", "");
  const inLight = matchMedia("(prefers-color-scheme: light)").matches;
  const faint: string[] = [];
  const check = (what: string, element: Element, ratio: number, floor: number) => {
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
      check("text", element, contrast(colourFrom(style.color), ground), 4.5);
    if (element.matches("[placeholder]")) {
      const { color } = getComputedStyle(element, "::placeholder");
      check("placeholder", element, contrast(colourFrom(color), ground), 4.5);
    }
    // The light look's stepper buttons have a faint edge: their dark sign is what shows them.
    if (inLight && element.matches(".stepper button")) continue;
    if (isField || element.matches("button:not(.tick), .control:not(.chips *), .chips, .mark")) {
      const around = groundOf(element.parentElement);
      const edge = contrast(colourFrom(style.borderTopColor), around);
      check("edge", element, Math.max(edge, contrast(ground, around)), 3);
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

const groundAndBar = (page: Page) =>
  page.evaluate(() => {
    const bar = [...document.querySelectorAll<HTMLMetaElement>("meta[name=theme-color]")].find(
      ({ media }) => matchMedia(media).matches,
    );
    const swatch = document.createElement("i");
    swatch.style.color = bar?.content ?? "";
    document.body.append(swatch);
    const barColour = getComputedStyle(swatch).color;
    swatch.remove();
    return { ground: getComputedStyle(document.documentElement).backgroundColor, barColour };
  });

test("an open page follows the device's setting without a reload, and so does the browser's bar", async () => {
  const page = await openIn("light", "/week");
  const light = await groundAndBar(page);
  await page.type("[data-filter]", "soup");
  await setLook(page, "dark");
  const dark = await groundAndBar(page);
  assert.notEqual(dark.ground, light.ground);
  assert.equal(light.barColour, light.ground);
  assert.equal(dark.barColour, dark.ground);
  assert.equal(
    await page.$eval("[data-filter]", (field) => (field as HTMLInputElement).value),
    "soup",
  );
  await page.close();
});
