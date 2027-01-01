import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, type TestContext, test } from "node:test";
import { serve } from "@hono/node-server";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { createBackoffice } from "./backoffice.ts";
import { chromiumPath, createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore } from "./store.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-wide-window-"));
const curry = "fixture-chicken-vegetable-curry";
const soup = "fixture-miso-soup";
let browser: Browser;
before(async () => {
  browser = await puppeteer.launch({
    executablePath: chromiumPath,
    headless: "shell",
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
  });
});
after(async () => {
  await browser.close();
  rmSync(temporaryDirectory, { recursive: true });
});

let storeCount = 0;
async function backofficeWith(testContext: TestContext, planned: Record<string, number>) {
  storeCount++;
  const store = openLiveOrFixtureStore(
    undefined,
    join(temporaryDirectory, `store-${storeCount}.sqlite`),
  );
  for (const [recipeId, multiplier] of Object.entries(planned)) {
    store.planRecipe(recipeId, new Date(), multiplier);
  }
  const { fetch } = createBackoffice(
    store,
    () => new Date(),
    () => undefined,
    createRenderer(),
  );
  const server = serve({ fetch, hostname: "127.0.0.1", port: 0 }) as Server;
  await once(server, "listening");
  const context = await browser.createBrowserContext();
  testContext.after(async () => {
    await context.close();
    server.close();
    store.close();
  });
  const { port } = server.address() as AddressInfo;
  const open = async (path: string, width = 1280) => {
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    await page.setViewport({ width, height: 800 });
    await page.goto(`http://127.0.0.1:${port}${path}`);
    // A script's focus counts as the keyboard's only once a key was pressed.
    await page.keyboard.press("Tab");
    return page;
  };
  return { store, open };
}

test("a wide window has columns where a phone has one, and neither scrolls sideways", async (testContext) => {
  const { open } = await backofficeWith(testContext, { [curry]: 1, "fixture-ginger-pork-bowl": 1 });
  for (const path of ["/week", "/kitchen", "/shopping", `/recipes/${curry}`]) {
    for (const width of [390, 1024, 1280, 1440]) {
      const page = await open(path, width);
      const { columnCount, sidewaysPx } = await page.evaluate(() => {
        const headingLeftsPx = [...document.querySelectorAll("main h2")]
          .filter((heading) => !heading.closest("details, .ours"))
          .map((heading) => Math.round(heading.getBoundingClientRect().left));
        const { scrollWidth } = document.documentElement;
        return { columnCount: new Set(headingLeftsPx).size, sidewaysPx: scrollWidth - innerWidth };
      });
      assert.equal(sidewaysPx, 0, `${path} at ${width}`);
      assert.equal(columnCount > 1, width > 390, `${path} at ${width}: ${columnCount} columns`);
      await page.close();
    }
  }
});

const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    const list = element.closest("[id]")?.id;
    const line = element.closest("li")?.querySelector(".name")?.textContent;
    const label = element.getAttribute("aria-label") ?? element.textContent?.trim();
    const control = element.matches("button, a, input") ? `${element.localName} ${label}` : "";
    return {
      list,
      line,
      control: control || element.localName,
      outline: getComputedStyle(element).outlineStyle,
    };
  });

async function redrawAfter(page: Page, act: () => Promise<unknown>) {
  await page.evaluate(() => document.querySelector("main > *")?.setAttribute("data-old", ""));
  await act();
  await page.waitForSelector("main > :first-child:not([data-old])");
}

async function press(page: Page, selector: string) {
  await page.focus(selector);
  await redrawAfter(page, () => page.keyboard.press("Enter"));
  const { outline, ...place } = await focused(page);
  assert.equal(outline, "solid", `focus shown after pressing ${selector}`);
  return place;
}

test("a stepper keeps the focus on the button pressed, until it can go no further", async (testContext) => {
  const { open } = await backofficeWith(testContext, { [curry]: 5 });
  const recipe = await open(`/recipes/${soup}`);
  assert.equal((await press(recipe, '[aria-label="Plan"]')).control, "button Once more");
  assert.equal((await press(recipe, '[aria-label="Once more"]')).control, "button Once more");
  assert.equal(
    (await press(recipe, '[aria-label="Once fewer"]')).control,
    "button Remove from the plan",
  );
  assert.equal((await press(recipe, '[aria-label="Remove from the plan"]')).control, "div");
  const week = await open("/week");
  assert.deepEqual(await press(week, '#plan [aria-label="Once more"]'), {
    list: "plan",
    line: "Chicken and vegetable curry",
    control: "form",
  });
});

test("a count keeps the focus on the button pressed, until there is none left to take away", async (testContext) => {
  const { store, open } = await backofficeWith(testContext, {});
  const kitchen = await open("/kitchen", 390);
  await kitchen.click("#equipment summary");
  const button = (label: string) => `#equipment li:nth-child(7) [aria-label="${label}"]`;
  const place = { list: "equipment", line: "pot" };
  assert.deepEqual(await press(kitchen, button("One more")), {
    ...place,
    control: "button One more",
  });
  for (const count of [1, 0]) {
    const { control, ...pressedAt } = await press(kitchen, button("One fewer"));
    assert.deepEqual(pressedAt, place);
    assert.equal(control, count > 0 ? "button One fewer" : "form");
    assert.equal(store.counts().pot, count);
  }
});

test("presses on a count made before the page is redrawn each count", async (testContext) => {
  const { store, open } = await backofficeWith(testContext, {});
  const kitchen = await open("/kitchen", 390);
  await kitchen.click("#equipment summary");
  const pressAtOnce = (...labels: string[]) =>
    redrawAfter(kitchen, () =>
      kitchen.evaluate((labelsPressed) => {
        for (const label of labelsPressed) {
          document
            .querySelector<HTMLElement>(`#equipment li:nth-child(7) [aria-label="${label}"]`)
            ?.click();
        }
      }, labels),
    );
  await pressAtOnce("One more", "One more");
  assert.equal(store.counts().pot, 3);
  await pressAtOnce("One more", "One fewer");
  assert.equal(store.counts().pot, 3);
  await pressAtOnce(...Array(5).fill("One fewer"));
  assert.equal(store.counts().pot, 0);
  assert.equal(await kitchen.$eval("h1", (heading) => heading.textContent), "Kitchen");
});

test("a line that leaves its list hands the focus to the line in its place, not to a control", async (testContext) => {
  const { open } = await backofficeWith(testContext, { [curry]: 1, [soup]: 1 });
  const kitchen = await open("/kitchen");
  assert.deepEqual(await press(kitchen, "#not-on-hand li:nth-child(3) .tick"), {
    list: "not-on-hand",
    line: "bay leaf",
    control: "li",
  });
  const week = await open("/week");
  assert.equal((await press(week, '#plan [aria-label="Remove from the plan"]')).control, "li");
  assert.equal((await press(week, '#plan [aria-label="Remove from the plan"]')).control, "h1");
});

test("a list left with nothing to show hands the focus to its heading", async (testContext) => {
  const { store, open } = await backofficeWith(testContext, { "fixture-cucumber-pickle": 1 });
  const shopping = await open("/shopping");
  const lineCount = await shopping.$$eval("#to-buy-market li", (lines) => lines.length);
  for (let left = lineCount; left > 1; left--) await press(shopping, "#to-buy-market .tick");
  assert.equal((await press(shopping, "#to-buy-market .tick")).control, "h2");
  const kitchen = await open("/kitchen");
  await kitchen.type("[data-filter]", "cabb");
  assert.equal(store.onHand("cabbage", new Date().toISOString().slice(0, 10)), false);
  assert.equal((await press(kitchen, "#not-on-hand li:not([hidden]) .tick")).control, "h2");
});

test("Week's way to Kitchen shows while no recipe can be cooked now, whatever the name filter hides", async (testContext) => {
  const { open } = await backofficeWith(testContext, {});
  const week = await open("/week", 390);
  const linkShows = () =>
    week.$eval('#picker a[href="/kitchen"]', (link) => link.checkVisibility());
  assert.ok(await linkShows());
  await week.type("[data-filter]", "no such recipe");
  assert.ok(await linkShows());
  const headingsShown = await week.$$eval("#picker h2", (headings) =>
    headings.filter((heading) => heading.checkVisibility()).map((heading) => heading.textContent),
  );
  assert.deepEqual(headingsShown, ["Can cook now"]);
});

test("a set-up form keeps the focus on what was pressed as its lines change", async (testContext) => {
  const { open } = await backofficeWith(testContext, {});
  const kitchen = await open("/kitchen");
  await kitchen.click("#diet summary");
  await kitchen.type("[name=exclude]", "abalone paste");
  assert.equal((await press(kitchen, "#diet .shown-last")).control, "button Add");
  await kitchen.click("#shops summary");
  const thirdShop = await kitchen.$eval(
    "#shops .shop-fields:nth-of-type(3) button",
    (button) => (button as HTMLButtonElement).value,
  );
  const moved = await press(kitchen, `#shops button[value="${thirdShop}"]`);
  assert.match(moved.control, /^button Move .* up$/);
  assert.equal(
    await kitchen.evaluate(() => (document.activeElement as HTMLButtonElement).value),
    thirdShop,
  );
  assert.equal((await press(kitchen, `#shops button[value="${thirdShop}"]`)).control, "div");
});

test("an answer that arrives after the focus moved on leaves it where it is", async (testContext) => {
  const { open } = await backofficeWith(testContext, {});
  const kitchen = await open("/kitchen");
  await kitchen.focus("#not-on-hand li:nth-child(1) .tick");
  await redrawAfter(kitchen, () =>
    kitchen.evaluate(() => {
      (document.activeElement as HTMLElement).click();
      document.querySelector<HTMLElement>("#not-on-hand li:nth-child(2) .tick")?.focus();
    }),
  );
  const { line, control } = await focused(kitchen);
  assert.equal(line, "salt");
  assert.match(control, /^button/);
  const recipe = await open(`/recipes/${soup}`);
  await recipe.focus('[aria-label="Plan"]');
  await redrawAfter(recipe, () =>
    recipe.evaluate(() => {
      (document.activeElement as HTMLElement).click();
      document.querySelector<HTMLElement>("[tabindex]")?.focus();
    }),
  );
  assert.equal((await focused(recipe)).control, "section");
});

test("a press leaves a column scrolled as it was", async (testContext) => {
  const { open } = await backofficeWith(testContext, {});
  const kitchen = await open("/kitchen");
  await kitchen.evaluate(() => {
    for (const fold of document.querySelectorAll("details")) fold.open = true;
  });
  const setUpScrollPx = () => kitchen.$eval(".keeps-in-view", (column) => column.scrollTop);
  await kitchen.focus("#equipment li:nth-child(8) button:last-child");
  await kitchen.$eval(".keeps-in-view", (column) => column.scrollTo(0, 150));
  assert.equal(await setUpScrollPx(), 150);
  await redrawAfter(kitchen, () => kitchen.keyboard.press("Space"));
  assert.equal(await setUpScrollPx(), 150);
});

async function longListsWith(testContext: TestContext, planned: Record<string, number>) {
  const backoffice = await backofficeWith(testContext, planned);
  for (const recipe of backoffice.store.recipes()) {
    for (const copy of ["second", "third", "fourth"]) {
      const { name } = recipe.source;
      const english = `${name.english}, ${copy} copy`;
      const source = { ...recipe.source, name: { ...name, english } };
      const broken = backoffice.store.importRecipe({
        ...recipe,
        id: `${recipe.id}-${copy}`,
        source,
      });
      assert.deepEqual(broken, []);
    }
  }
  return backoffice;
}

const scrolledPx = (page: Page) => page.evaluate(() => scrollY);

async function scrollDownTo(
  page: Page,
  selector: string,
  linePlace: ScrollLogicalPosition = "center",
) {
  await page.$eval(selector, (element, block) => element.scrollIntoView({ block }), linePlace);
  const leftAtPx = await scrolledPx(page);
  assert.ok(leftAtPx > 200, `${selector} is far enough down: ${leftAtPx}`);
  return leftAtPx;
}

const clickOn = (page: Page, selector: string) =>
  page.$eval(selector, (control) => (control as HTMLElement).click());

// Puppeteer's waitForNavigation also ends at the page's own history.replaceState.
async function follow(page: Page, selector: string) {
  await page.evaluate(() => document.documentElement.setAttribute("data-left", ""));
  await clickOn(page, selector);
  await page.waitForFunction(
    () => document.readyState === "complete" && !document.querySelector("html[data-left]"),
  );
}

const lineShows = (page: Page, selector: string) =>
  page.$eval(selector, (element) => {
    const { top, bottom } = (element.closest("li") ?? element).getBoundingClientRect();
    const barTopPx = document.querySelector("nav")?.getBoundingClientRect().top ?? 0;
    const borderAndRoundingPx = 2;
    return element.checkVisibility() && top >= 0 && bottom <= barTopPx + borderAndRoundingPx;
  });

const pickerLine = "#picker section:last-child li:nth-child(12)";
const kitchenLine = "#not-on-hand li:nth-child(20)";

test("a press leaves the page scrolled as it was", async (testContext) => {
  const { open } = await longListsWith(testContext, { [curry]: 1, "fixture-ginger-pork-bowl": 1 });
  for (const [path, pressed] of [
    ["/kitchen", `${kitchenLine} .tick`],
    ["/week", `${pickerLine} [aria-label="Plan"]`],
    ["/shopping", "main section:last-child .lines li:last-child .tick"],
  ]) {
    const page = await open(path, 390);
    const leftAtPx = await scrollDownTo(page, pressed);
    const main = await page.$("main");
    await redrawAfter(page, () => clickOn(page, pressed));
    assert.equal(await scrolledPx(page), leftAtPx, path);
    const mainStays = await main?.evaluate((element) => element.isConnected);
    assert.ok(mainStays, `${path}: WebKit goes to the top when main is replaced`);
  }
});

test("the way back to a list, and a saved ingredient, show the line that was opened where it was", async (testContext) => {
  const { open } = await longListsWith(testContext, { [curry]: 1 });
  for (const [path, line, wayBack] of [
    ["/week", `${pickerLine} a`, ".back a"],
    ["/week?within=60", `${pickerLine} a`, ".back a"],
    ["/recipes", ".lines li:nth-child(16) a", ".back a"],
    ["/kitchen", `${kitchenLine} .chevron`, ".back a"],
    ["/kitchen", `${kitchenLine} .chevron`, "form.stacked > button"],
  ]) {
    const page = await open(path, 390);
    const leftAtPx = await scrollDownTo(page, line);
    await follow(page, line);
    await follow(page, wayBack);
    assert.equal(await scrolledPx(page), leftAtPx, `${path} by ${wayBack}`);
    assert.ok(await lineShows(page, line), `${path} by ${wayBack}`);
  }
});

test("the phone's own Back shows a list as it was left, its open fold included", async (testContext) => {
  const { store, open } = await longListsWith(testContext, {});
  for (let index = 0; index < 20; index++) {
    store.putIngredient({
      key: `unused-${index}`,
      name: `unused food ${index}`,
      owner: { shop: store.shops()[0].id, staple: true },
    });
  }
  const kitchen = await open("/kitchen", 390);
  await clickOn(kitchen, "#no-recipe summary");
  const line = "#no-recipe li:last-child .chevron";
  const leftAtPx = await scrollDownTo(kitchen, line);
  for (const leave of [line, 'nav a[href="/week"]']) {
    await follow(kitchen, leave);
    await kitchen.goBack();
    await kitchen.waitForNetworkIdle();
    assert.equal(await scrolledPx(kitchen), leftAtPx, leave);
    assert.ok(await lineShows(kitchen, line), leave);
  }
});

test("the way back shows the opened line after the list around it changed", async (testContext) => {
  const { store, open } = await longListsWith(testContext, {});
  const week = await open("/week", 390);
  await scrollDownTo(week, `${pickerLine} a`, "end");
  await follow(week, `${pickerLine} a`);
  await redrawAfter(week, () => clickOn(week, '[aria-label="Plan"]'));
  await follow(week, ".back a");
  assert.equal(store.plan(new Date()).length, 1);
  assert.ok(await lineShows(week, `${pickerLine} a`));

  const kitchen = await open("/kitchen", 390);
  await scrollDownTo(kitchen, `${kitchenLine} .chevron`);
  const editedHref = await kitchen.$eval(`${kitchenLine} .chevron`, (link) =>
    link.getAttribute("href"),
  );
  await follow(kitchen, `${kitchenLine} .chevron`);
  await kitchen.select('[name="shop"]', "");
  await follow(kitchen, "form.stacked > button");
  assert.ok(await lineShows(kitchen, `#no-shop [href="${editedHref}"]`));
});

test("a section opened from the bar starts at its top, and a time chip goes to the picker", async (testContext) => {
  const { open } = await longListsWith(testContext, { [curry]: 1 });
  const page = await open("/week", 390);
  await scrollDownTo(page, `${pickerLine} a`);
  await follow(page, `${pickerLine} a`);
  await follow(page, 'nav a[href="/week"]');
  assert.equal(await scrolledPx(page), 0);
  await scrollDownTo(page, `${pickerLine} a`);
  await follow(page, 'nav a[href="/kitchen"]');
  assert.equal(await scrolledPx(page), 0);
  await clickOn(page, "#equipment summary");
  await follow(page, 'nav a[href="/kitchen"]');
  assert.equal(await page.$eval("#equipment", (fold) => fold.hasAttribute("open")), false);
  await follow(page, 'nav a[href="/week"]');
  await follow(page, '.chips a[href="/week?within=60#pick"]');
  const headingTopPx = await page.$eval("#pick", (heading) => heading.getBoundingClientRect().top);
  assert.ok(Math.abs(headingTopPx) < 1, `the picker's heading is at ${headingTopPx}`);
});

test("an answer that is a page of its own shows from its top", async (testContext) => {
  const { open } = await backofficeWith(testContext, {});
  const page = await open("/recipes/add", 390);
  await page.setViewport({ width: 390, height: 400 });
  await scrollDownTo(page, "form.stacked > button");
  await page.$eval("form.stacked textarea", (field) => {
    (field as HTMLTextAreaElement).value = "no recipe";
  });
  await redrawAfter(page, () => clickOn(page, "form.stacked > button"));
  assert.ok(await page.$('[role="alert"]'));
  assert.equal(await scrolledPx(page), 0);
});
