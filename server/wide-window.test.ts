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

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-wide-window-"));
const store = openLiveOrFixtureStore(undefined, join(temporaryDirectory, "fixture.sqlite"));
const curryPath = "/recipes/fixture-chicken-vegetable-curry";
let browser: Browser;
let server: Server;
before(async () => {
  store.planRecipe("fixture-chicken-vegetable-curry", new Date());
  store.planRecipe("fixture-ginger-pork-bowl", new Date());
  const backoffice = createBackoffice(
    store,
    () => new Date(),
    () => undefined,
    createRenderer(),
  );
  server = serve({ fetch: backoffice.fetch, hostname: "127.0.0.1", port: 0 }) as Server;
  await once(server, "listening");
  browser = await puppeteer.launch({
    executablePath: chromiumPath,
    headless: "shell",
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
  });
});
after(async () => {
  await browser.close();
  server.close();
  store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

async function open(path: string, width: number) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5_000);
  await page.setViewport({ width, height: 800 });
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
  return page;
}

test("a wide window has columns where a phone has one, and neither scrolls sideways", async () => {
  for (const path of ["/week", "/kitchen", "/shopping", curryPath]) {
    for (const width of [390, 1024, 1280, 1440]) {
      const page = await open(path, width);
      const { columnCount, sidewaysPx } = await page.evaluate(() => {
        const lefts = [...document.querySelectorAll("main h2")]
          .filter((heading) => !heading.closest("details, .ours"))
          .map((heading) => Math.round(heading.getBoundingClientRect().left));
        const { scrollWidth } = document.documentElement;
        return { columnCount: new Set(lefts).size, sidewaysPx: scrollWidth - innerWidth };
      });
      assert.equal(sidewaysPx, 0, `${path} at ${width}`);
      assert.equal(columnCount > 1, width > 390, `${path} at ${width}: ${columnCount} columns`);
      await page.close();
    }
  }
});

const focusedIn = (page: Page) =>
  page.evaluate(() => {
    const control = document.activeElement;
    const list = control?.closest("[id]")?.id;
    const name = control?.closest("li")?.querySelector(".name")?.textContent;
    return `${list}: ${name}, ${control?.getAttribute("aria-label") ?? control?.className}`;
  });

async function pressAndRedraw(page: Page, key: "Space" | "Enter") {
  await page.evaluate(() => document.querySelector("main")?.setAttribute("data-old", ""));
  await page.keyboard.press(key);
  await page.waitForSelector("main:not([data-old])");
}

test("a line pressed from the keyboard hands the focus to the one that takes its place", async () => {
  const kitchen = await open("/kitchen", 1280);
  await kitchen.keyboard.press("Tab");
  await kitchen.focus("#not-on-hand li:nth-child(3) .tick");
  assert.equal(await focusedIn(kitchen), "not-on-hand: cabbage, tick");
  await pressAndRedraw(kitchen, "Space");
  assert.equal(await focusedIn(kitchen), "not-on-hand: carrot, tick");
  assert.match(await kitchen.$eval("#on-hand", (list) => list.textContent ?? ""), /cabbage/);
  const outline = await kitchen.evaluate(
    () => getComputedStyle(document.activeElement as Element).outlineStyle,
  );
  assert.equal(outline, "solid");
  await kitchen.close();
});

test("a stepper keeps the focus on the button pressed, also as its other button changes", async () => {
  const recipe = await open("/recipes/fixture-miso-soup", 1280);
  await recipe.keyboard.press("Tab");
  await recipe.focus('[aria-label="Plan"]');
  await pressAndRedraw(recipe, "Enter");
  await pressAndRedraw(recipe, "Enter");
  assert.equal(await recipe.$eval("output", (output) => output.textContent), "×2");
  assert.match(await focusedIn(recipe), /Once more$/);
  await recipe.close();
});

test("a press leaves a column scrolled as it was", async () => {
  const kitchen = await open("/kitchen", 1280);
  await kitchen.evaluate(() => {
    for (const fold of document.querySelectorAll("details")) fold.open = true;
  });
  const setUpScroll = () => kitchen.$eval(".keeps-in-view", (column) => column.scrollTop);
  await kitchen.$eval(".keeps-in-view", (column) => column.scrollTo(0, 150));
  assert.equal(await setUpScroll(), 150);
  await kitchen.focus("#equipment li:nth-child(8) .tick");
  const scrolledTo = await setUpScroll();
  await pressAndRedraw(kitchen, "Space");
  assert.equal(await setUpScroll(), scrolledTo);
  await kitchen.close();
});
