// The phone is Chromium, which takes 127.0.0.1 for a secure context as Safari takes the Umbrel's
// https:// address. Leaving home is the server stopped, and beforeList slows or fails the list alone.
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

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-offline-list-"));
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

let homeCount = 0;
async function phoneAtHome(testContext: TestContext) {
  homeCount++;
  const store = openLiveOrFixtureStore(
    undefined,
    join(temporaryDirectory, `home-${homeCount}.sqlite`),
  );
  store.planRecipe("fixture-ginger-pork-bowl", new Date());
  let drawnAt: Date | undefined;
  const backoffice = createBackoffice(
    store,
    () => drawnAt ?? new Date(),
    () => undefined,
    createRenderer(),
  );
  const home = { beforeList: async () => {} };
  const fetch = async (request: Request) => {
    const isList = request.method === "GET" && new URL(request.url).pathname === "/shopping";
    if (isList) await home.beforeList();
    return backoffice.fetch(request);
  };
  let server: Server;
  let port = 0;
  const comeHome = async () => {
    server = serve({ fetch, hostname: "127.0.0.1", port }) as Server;
    await once(server, "listening");
    port = (server.address() as AddressInfo).port;
  };
  const leaveHome = async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  };
  await comeHome();
  const phone = await browser.createBrowserContext();
  testContext.after(async () => {
    await phone.close();
    if (server.listening) await leaveHome();
    store.close();
  });
  const open = async (path: string) => {
    const page = await phone.newPage();
    page.setDefaultTimeout(5_000);
    // Tall enough that no line sits under the section bar, which would take its click.
    await page.setViewport({ width: 390, height: 2000 });
    await page.goto(`http://127.0.0.1:${port}${path}`);
    return page;
  };
  const openListAtHome = async (at?: Date) => {
    drawnAt = at;
    const page = await open("/shopping");
    await page.waitForFunction("navigator.serviceWorker.controller !== null");
    drawnAt = undefined;
    return page;
  };
  return { home, store, comeHome, leaveHome, open, openListAtHome };
}

const stampShown = (page: Page) =>
  page.$eval(".as-of", (stamp) => (stamp.checkVisibility() ? stamp.textContent : undefined));

test("a list opened at home opens again away from home, and says when it is from", async (testContext) => {
  const { leaveHome, open, openListAtHome } = await phoneAtHome(testContext);
  const atHome = await openListAtHome(new Date("2026-12-05T10:12:00"));
  assert.equal(await stampShown(atHome), undefined);
  await atHome.close();
  await leaveHome();
  const away = await open("/shopping");
  assert.equal(await stampShown(away), "as of Sat 10:12");
  assert.match(await away.$eval("main", (main) => main.textContent ?? ""), /ginger/);
});

test("a list opened away from home follows the phone's dark mode", async (testContext) => {
  const { leaveHome, open, openListAtHome } = await phoneAtHome(testContext);
  await (await openListAtHome()).close();
  await leaveHome();
  const away = await open("/shopping");
  const groundIn = async (look: "light" | "dark") => {
    await away.emulateMediaFeatures([{ name: "prefers-color-scheme", value: look }]);
    return away.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  };
  assert.notEqual(await groundIn("dark"), await groundIn("light"));
});

const tickedLine = 'main form:not([action="/kitchen/equipment"]) [aria-pressed="true"]';
const linesTicked = (page: Page) =>
  page.$$eval(`${tickedLine} .name`, (names) => names.map((name) => name.textContent));

async function tapLine(page: Page, name: string) {
  for (const line of await page.$$("main [name=tap]")) {
    if ((await line.$eval(".name", (element) => element.textContent)) === name) return line.click();
  }
  assert.fail(`${name} is not on the list`);
}

const setPhoneClock = (page: Page, at: Date) =>
  page.evaluate((unixMs) => {
    Date.now = () => unixMs;
  }, at.getTime());

test("ticks made away from home show as ticked, survive closing the page, and reach the server from any page opened at home, dated when tapped", async (testContext) => {
  const { store, comeHome, leaveHome, open, openListAtHome } = await phoneAtHome(testContext);
  await (await openListAtHome()).close();
  await leaveHome();

  const tappedAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
  const away = await open("/shopping");
  await setPhoneClock(away, tappedAt);
  await tapLine(away, "ginger");
  await tapLine(away, "soy sauce");
  await tapLine(away, "mirin");
  await tapLine(away, "mirin");
  assert.deepEqual(await linesTicked(away), ["ginger", "soy sauce"]);
  await away.close();
  const reopened = await open("/shopping");
  assert.deepEqual(await linesTicked(reopened), ["ginger", "soy sauce"]);
  await reopened.close();

  await comeHome();
  const kitchen = await open("/kitchen");
  await kitchen.waitForFunction(
    (selector) => document.querySelectorAll(selector).length === 2,
    {},
    tickedLine,
  );
  assert.deepEqual(await linesTicked(kitchen), ["ginger", "soy sauce"]);
  assert.deepEqual(
    store.inputsSince(new Date(0)).filter(({ kind }) => kind !== "recipe planned"),
    ["tick", "tick", "tick", "untick"].map((kind) => ({ kind, at: tappedAt })),
  );
  await kitchen.close();

  await leaveHome();
  const awayAgain = await open("/shopping");
  assert.deepEqual(await linesTicked(awayAgain), ["ginger", "soy sauce"]);
  await awayAgain.close();

  await comeHome();
  store.applyTaps([{ kind: "flagged out", ingredientKey: "soy-sauce", at: new Date() }]);
  assert.deepEqual(await linesTicked(await open("/shopping")), ["ginger"]);
});

test("a list left open says when it is from once the server is out of reach, and sends its ticks when the Wi-Fi comes back", async (testContext) => {
  const { store, comeHome, leaveHome, openListAtHome } = await phoneAtHome(testContext);
  const list = await openListAtHome();
  await leaveHome();
  await list.evaluate(() => dispatchEvent(new Event("offline")));
  await list.waitForSelector(".as-of", { visible: true });
  await tapLine(list, "ginger");
  assert.deepEqual(await linesTicked(list), ["ginger"]);

  await comeHome();
  await list.evaluate(() => dispatchEvent(new Event("online")));
  await list.waitForSelector(".as-of", { hidden: true });
  assert.deepEqual(
    store.inputsSince(new Date(0)).map(({ kind }) => kind),
    ["recipe planned", "tick"],
  );
});

test("a list left open is read again when the phone is picked up", async (testContext) => {
  const { store, openListAtHome } = await phoneAtHome(testContext);
  const list = await openListAtHome();
  store.applyTaps([{ kind: "tick", ingredientKey: "ginger", at: new Date() }]);
  await list.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await list.waitForSelector('main [aria-pressed="true"]');
  assert.deepEqual(await linesTicked(list), ["ginger"]);
});

test("a tick made at home reaches the server at once and moves its line under On hand", async (testContext) => {
  const { store, openListAtHome } = await phoneAtHome(testContext);
  const list = await openListAtHome();
  await tapLine(list, "ginger");
  await list.waitForSelector("#on-hand-market");
  assert.deepEqual(await linesTicked(list), ["ginger"]);
  assert.deepEqual(
    store.inputsSince(new Date(0)).map(({ kind }) => kind),
    ["recipe planned", "tick"],
  );
});

const failing = async () => {
  throw new Error("the list is not answered");
};

test("a tick the server took stays shown when the list cannot be read after it", async (testContext) => {
  const { home, store, leaveHome, open, openListAtHome } = await phoneAtHome(testContext);
  const list = await openListAtHome();
  home.beforeList = failing;
  await tapLine(list, "ginger");
  await list.waitForSelector(".as-of", { visible: true });
  assert.deepEqual(
    store.inputsSince(new Date(0)).map(({ kind }) => kind),
    ["recipe planned", "tick"],
  );
  assert.deepEqual(await linesTicked(list), ["ginger"]);
  await list.close();
  await leaveHome();
  assert.deepEqual(await linesTicked(await open("/shopping")), ["ginger"]);
});

test("ticks sent from Kitchen leave what is being typed there", async (testContext) => {
  const { home, comeHome, leaveHome, open, openListAtHome } = await phoneAtHome(testContext);
  await (await openListAtHome()).close();
  await leaveHome();
  const away = await open("/shopping");
  await tapLine(away, "ginger");
  await away.close();
  await comeHome();

  const listAsked = Promise.withResolvers<void>();
  const listAnswered = Promise.withResolvers<void>();
  home.beforeList = () => {
    listAsked.resolve();
    return listAnswered.promise;
  };
  const kitchen = await open("/kitchen");
  await listAsked.promise;
  await kitchen.click("#shops summary");
  await kitchen.type('[name="new shop"]', "Corner shop");
  listAnswered.resolve();
  await kitchen.waitForNetworkIdle({ idleTime: 200 });
  assert.equal(
    await kitchen.$eval('[name="new shop"]', (field) => (field as HTMLInputElement).value),
    "Corner shop",
  );
});

test("a list kept because one answer failed is read again by itself", async (testContext) => {
  const { home, open, openListAtHome } = await phoneAtHome(testContext);
  await (await openListAtHome()).close();
  home.beforeList = async () => {
    home.beforeList = async () => {};
    await failing();
  };
  const list = await open("/shopping");
  await list.waitForSelector(".as-of", { hidden: true });
});

test("a list whose server never answers opens from the kept copy", async (testContext) => {
  const { home, open, openListAtHome } = await phoneAtHome(testContext);
  await (await openListAtHome(new Date("2026-12-05T10:12:00"))).close();
  home.beforeList = () => new Promise(() => {});
  assert.equal(await stampShown(await open("/shopping")), "as of Sat 10:12");
});

test("Kitchen's filter opens the fold that holds a match", async (testContext) => {
  const { open } = await phoneAtHome(testContext);
  const kitchen = await open("/kitchen");
  const waterShown = () => kitchen.$eval('[data-name="water"]', (line) => line.checkVisibility());
  assert.equal(await waterShown(), false);
  await kitchen.type("[data-filter]", "water");
  assert.equal(await waterShown(), true);
});

test("the delete button is off until a recipe is ticked, then says how many are", async (testContext) => {
  const { open } = await phoneAtHome(testContext);
  const deletePage = await open("/recipes/delete");
  const button = () =>
    deletePage.$eval(".deletes", (element) => {
      const { disabled, textContent } = element as HTMLButtonElement;
      return { disabled, textContent };
    });
  assert.deepEqual(await button(), { disabled: true, textContent: "Tick what to delete" });
  await deletePage.click('[value="fixture-plain-rice"]');
  assert.deepEqual(await button(), { disabled: false, textContent: "Delete 1 recipe" });
  await deletePage.click('[value="fixture-miso-soup"]');
  assert.deepEqual(await button(), { disabled: false, textContent: "Delete 2 recipes" });
});

test("a page that can't be reached away from home leads to the kept list", async (testContext) => {
  const { leaveHome, open, openListAtHome } = await phoneAtHome(testContext);
  await (await openListAtHome()).close();
  await leaveHome();
  const away = await open("/week");
  assert.equal(new URL(away.url()).pathname, "/shopping");
  assert.match(await away.$eval("main", (main) => main.textContent ?? ""), /ginger/);
});

test("two quick ticks in Kitchen both count, and both lines end on hand", async (testContext) => {
  const { open } = await phoneAtHome(testContext);
  const kitchen = await open("/kitchen");
  await kitchen.evaluate(() => {
    for (const key of ["butter", "cabbage"]) {
      document.querySelector<HTMLButtonElement>(`[value="put-on ${key}"]`)?.click();
    }
  });
  await kitchen.waitForSelector('[value="take-out butter"]');
  await kitchen.waitForSelector('[value="take-out cabbage"]');
  assert.deepEqual((await linesTicked(kitchen)).toSorted(), ["butter", "cabbage"]);
});

test("a line in Kitchen ticked and at once unticked ends as it was", async (testContext) => {
  const { store, open } = await phoneAtHome(testContext);
  const kitchen = await open("/kitchen");
  const kindsTapped = await kitchen.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>('[value="put-on butter"]');
    button?.click();
    const kindAfterOneTap = button?.value;
    button?.click();
    return [kindAfterOneTap, button?.value];
  });
  assert.deepEqual(kindsTapped, ["take-out butter", "put-on butter"]);
  await kitchen.waitForNetworkIdle({ idleTime: 200 });
  assert.deepEqual(await linesTicked(kitchen), []);
  assert.equal(store.lastDayOnHand("butter"), undefined);
});

test("a refusal stays on the page when another press is answered with it", async (testContext) => {
  const { open } = await phoneAtHome(testContext);
  const kitchen = await open("/kitchen");
  await kitchen.evaluate(() => {
    const shops = document.querySelector<HTMLFormElement>("#shops form");
    if (shops) shops.noValidate = true;
    for (const field of shops?.querySelectorAll("input") ?? []) field.value = "";
    shops?.requestSubmit();
    document.querySelector<HTMLButtonElement>('[value="put-on butter"]')?.click();
  });
  await kitchen.waitForNetworkIdle({ idleTime: 200 });
  assert.match(await kitchen.$eval("main", (main) => main.textContent ?? ""), /Not changed/);
});
