import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { PNG } from "pngjs";
import { createApp } from "./app.ts";
import { equipmentKinds, type RecipeDocument } from "./recipe.ts";
import { createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore, openStore, type Store } from "./store.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-backoffice-"));
const store = openLiveOrFixtureStore(undefined, join(temporaryDirectory, "fixture.sqlite"));
const renderer = createRenderer();
const fixedNow = new Date("2026-12-06T18:30:00Z");
const dayMs = 24 * 60 * 60 * 1000;
let lastBackup: Date | undefined;
const { backoffice } = createApp(
  renderer,
  store,
  () => fixedNow,
  () => lastBackup,
);
after(async () => {
  await renderer.close();
  store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

function postPlan(fields: Record<string, string>) {
  return backoffice.request("/plan", {
    method: "POST",
    headers: { Origin: "http://localhost" },
    body: new URLSearchParams(fields),
  });
}

function planned() {
  return store
    .plan(fixedNow)
    .map(({ recipe, multiplier }) => ({ recipeId: recipe.id, multiplier }));
}

const plannedLine =
  /<li class="planned"[^>]*>.*?<span class="name">(.*?)<\/span>[\s\S]*?<output>×(\d)</g;

function planListed(page: string) {
  return [...page.matchAll(plannedLine)].map(([, name, multiplier]) => `${name} ×${multiplier}`);
}

const sectionPaths = ["/week", "/shopping", "/kitchen", "/recipes"];

test("every section shows the four sections in order, with its own marked as current", async () => {
  for (const path of sectionPaths) {
    const response = await backoffice.request(path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
    const [, bar] = (await response.text()).match(/<nav>(.*?)<\/nav>/) ?? [];
    assert.deepEqual(
      [...(bar ?? "").matchAll(/<a href="(.*?)"( aria-current="page")?>/g)].map(
        ([, href, current]) => (current ? `${href} current` : href),
      ),
      sectionPaths.map((sectionPath) => (sectionPath === path ? `${path} current` : sectionPath)),
      path,
    );
  }
});

test("every section names the tab icon and the home-screen icon, which is a PNG of the size an iPhone asks for", async () => {
  for (const path of sectionPaths) {
    const page = await (await backoffice.request(path)).text();
    assert.ok(page.includes('<link rel="apple-touch-icon" href="/icon.png">'), path);
    assert.ok(page.includes(`<link rel="icon" href="data:image/svg+xml,`), path);
    assert.ok(page.includes('<meta name="apple-mobile-web-app-capable" content="yes">'), path);
  }
  const response = await backoffice.request("/icon.png");
  assert.equal(response.headers.get("content-type"), "image/png");
  const { width, height } = PNG.sync.read(Buffer.from(await response.arrayBuffer()));
  assert.deepEqual([width, height], [180, 180]);
});

test("M1's address redirects to Week, and no leftovers route is left", async () => {
  for (const path of ["/", "/?filter=rice"]) {
    const response = await backoffice.request(path);
    assert.equal(response.status, 302, path);
    assert.equal(response.headers.get("location"), "/week", path);
  }
  for (const path of ["/leftovers", "/leftovers/1"]) {
    assert.equal((await backoffice.request(path)).status, 404, path);
    const headers = { Origin: "http://localhost" };
    assert.equal((await backoffice.request(path, { method: "POST", headers })).status, 404, path);
  }
  assert.ok(!(await (await backoffice.request("/week")).text()).toLowerCase().includes("leftover"));
});

test("GET /recipes lists every recipe by name, with its time to eating and batch rating", async () => {
  const page = await (await backoffice.request("/recipes")).text();
  assert.deepEqual(
    [...page.matchAll(/<span class="name">(.*?)<\/span><span class="quiet">(.*?)</g)].map(
      ([, name, detail]) => `${name}: ${detail}`,
    ),
    [
      "Chicken and cabbage pancake: about 20 min · 20 hands-on · cook fresh",
      "Chicken and vegetable curry: about 50 min · 30 hands-on · batch hero",
      "Ginger pork rice bowl: about 15 min · 15 hands-on · batch OK",
      "Plain rice: about 45 min · 5 hands-on · batch hero",
      "Quick cucumber pickle: about 5 min · 5 hands-on · batch OK",
      "Tofu miso soup: about 5 min · 5 hands-on · cook fresh",
    ],
  );
});

test("Recipes shows a planned recipe's multiplier on its line, and none on the others", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "3" });
  const lines = (await backofficeApp.page("/recipes")).split("<li ").slice(1);
  assert.deepEqual(
    lines.map((line) => line.match(/<b class="times">(×\d)<\/b>/)?.[1]),
    [undefined, undefined, undefined, "×3", undefined, undefined],
  );
});

test("Week's picker and Recipes each have the name filter, and every recipe's line carries its names in lower case for it", async () => {
  for (const path of ["/week", "/recipes"]) {
    const page = await (await backoffice.request(path)).text();
    assert.match(page, /<input type="search" data-filter /, path);
    for (const { source } of store.recipes()) {
      const names = `${source.name.english} ${source.name.romaji}`.toLowerCase();
      assert.ok(page.includes(`<li data-name="${names}">`), `${path} ${names}`);
    }
  }
});

function chipsShown(page: string) {
  return [
    ...page.matchAll(/<a class="control" href="(\/week[^"]*)"( aria-current="true")?>(.*?)</g),
  ].map(([, href, current, label]) => `${label} ${href}${current ? " current" : ""}`);
}

function pickerListed(page: string) {
  const [, picker] = page.split("Pick recipes");
  return [
    ...picker.matchAll(
      /<li data-name=.*?<span class="name">(.*?)<\/span><span class="quiet">(.*?)</g,
    ),
  ].map(([, name, estimate]) => `${name}: ${estimate}`);
}

function pickerGroups(page: string): Record<string, string[]> {
  const [, picker] = page.split('id="picker"');
  return Object.fromEntries(
    picker
      .split("<h2>")
      .map((group) => [
        group.split("</h2>")[0],
        [...group.matchAll(/<span class="name">(.*?)<\/span>([\s\S]*?)<\/a>/g)].map(
          ([, name, details]) =>
            [name, ...(details.match(/(?<=>)(?:needs|\d+ to buy).*?(?= ·|<)/g) ?? [])].join(" | "),
        ),
      ])
      .slice(1),
  );
}

test("Week's picker has the five time chips, and Any lists every recipe with its time to eating", async () => {
  const page = await (await backoffice.request("/week")).text();
  assert.deepEqual(chipsShown(page), [
    "20 min /week?within=20#pick",
    "30 min /week?within=30#pick",
    "45 min /week?within=45#pick",
    "60 min /week?within=60#pick",
    "Any /week#pick current",
  ]);
  assert.ok(page.includes('id="pick"'));
  assert.deepEqual(pickerListed(page), [
    "Quick cucumber pickle: about 5 min · 5 hands-on · batch OK",
    "Tofu miso soup: about 5 min · 5 hands-on · cook fresh",
    "Plain rice: about 45 min · 5 hands-on · batch hero",
    "Ginger pork rice bowl: about 15 min · 15 hands-on · batch OK",
    "Chicken and cabbage pancake: about 20 min · 20 hands-on · cook fresh",
    "Chicken and vegetable curry: about 50 min · 30 hands-on · batch hero",
  ]);
});

test("a chip lists exactly the recipes whose time to eating fits, marks itself current and logs nothing; a value that is no chip lists every recipe", async () => {
  const backofficeApp = freshBackoffice();
  const namesUnder = async (within: string) =>
    pickerListed(await backofficeApp.page(`/week?within=${within}`)).map(
      (line) => line.split(":")[0],
    );
  assert.deepEqual(pickerListed(await backofficeApp.page("/week?within=30")), [
    "Quick cucumber pickle: about 5 min · 5 hands-on · batch OK",
    "Tofu miso soup: about 5 min · 5 hands-on · cook fresh",
    "Ginger pork rice bowl: about 15 min · 15 hands-on · batch OK",
    "Chicken and cabbage pancake: about 20 min · 20 hands-on · cook fresh",
  ]);
  assert.deepEqual(await namesUnder("20"), [
    "Quick cucumber pickle",
    "Tofu miso soup",
    "Ginger pork rice bowl",
    "Chicken and cabbage pancake",
  ]);
  assert.deepEqual(await namesUnder("45"), [
    "Quick cucumber pickle",
    "Tofu miso soup",
    "Plain rice",
    "Ginger pork rice bowl",
    "Chicken and cabbage pancake",
  ]);
  assert.equal((await namesUnder("60")).length, 6);
  assert.equal((await namesUnder("25")).length, 6);
  assert.deepEqual(
    chipsShown(await backofficeApp.page("/week?within=30")).filter((chip) =>
      chip.endsWith(" current"),
    ),
    ["30 min /week?within=30#pick current"],
  );
  assert.deepEqual(inputKindsLogged(backofficeApp.store), []);
});

function weekWithWalkAwayTimer(recipeId: string, timer: { minutes: number; upToMinutes?: number }) {
  const { store: freshStore } = freshBackoffice();
  const recipe = freshStore.recipe(recipeId) ?? assert.fail(recipeId);
  const [firstStep, ...laterSteps] = recipe.source.steps;
  const timed = {
    ...recipe,
    source: {
      ...recipe.source,
      steps: [
        { ...firstStep, timer: { ...timer, attention: "walk-away" as const } },
        ...laterSteps,
      ],
    },
  };
  const app = createApp(renderer, { ...freshStore, recipes: () => [timed] }, () => fixedNow);
  return async (within: string) =>
    pickerListed(await (await app.backoffice.request(`/week?within=${within}`)).text());
}

test("a walk-away timer's range counts at its upper end, and the time to eating is rounded up to the next 5", async () => {
  const listedUnder = weekWithWalkAwayTimer("fixture-ginger-pork-bowl", {
    minutes: 8,
    upToMinutes: 11,
  });
  assert.deepEqual(await listedUnder("30"), [
    "Ginger pork rice bowl: about 30 min · 15 hands-on · batch OK",
  ]);
  assert.deepEqual(await listedUnder("20"), []);
});

test("a recipe with a walk-away timer of 2 hours or more shows its time to eating in whole hours, to the nearest, and is listed only under Any", async () => {
  const porkListedWaiting = (minutes: number) =>
    weekWithWalkAwayTimer("fixture-ginger-pork-bowl", { minutes });
  const listedAtTwoHours = porkListedWaiting(120);
  assert.deepEqual(await listedAtTwoHours("any"), [
    "Ginger pork rice bowl: about 2 h · 15 min hands-on · batch OK",
  ]);
  assert.deepEqual(await listedAtTwoHours("60"), []);
  assert.deepEqual(await porkListedWaiting(140)("any"), [
    "Ginger pork rice bowl: about 3 h · 15 min hands-on · batch OK",
  ]);
  assert.deepEqual(await porkListedWaiting(12 * 60 + 50)("any"), [
    "Ginger pork rice bowl: about 13 h · 15 min hands-on · batch OK",
  ]);
  const listedUnderTwoHours = porkListedWaiting(100);
  assert.deepEqual(await listedUnderTwoHours("any"), [
    "Ginger pork rice bowl: about 115 min · 15 hands-on · batch OK",
  ]);
  assert.deepEqual(await listedUnderTwoHours("60"), []);
});

test("each planned recipe on Week shows the estimate its picker line shows", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/plan", { recipe: "fixture-chicken-vegetable-curry", multiplier: "3" });
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "1" });
  const page = await backofficeApp.page("/week?within=20");
  assert.deepEqual(
    [
      ...page.matchAll(
        /<li class="planned"[^>]*>.*?<span class="name">(.*?)<\/span><span class="quiet">(.*?)</g,
      ),
    ].map(([, name, estimate]) => `${name}: ${estimate}`),
    [
      "Chicken and vegetable curry: about 50 min · 30 hands-on",
      "Plain rice: about 45 min · 5 hands-on",
    ],
  );
});

test("a chip leaves the name filter on the page, over the lines the chip lists", async () => {
  const page = await (await backoffice.request("/week?within=30")).text();
  assert.match(page, /<input type="search" data-filter /);
  assert.deepEqual(
    [...page.matchAll(/<li data-name="(.*?)">/g)].map(([, names]) => names),
    [
      "quick cucumber pickle kyūri no asazuke",
      "tofu miso soup tōfu no misoshiru",
      "ginger pork rice bowl shōga-yaki don",
      "chicken and cabbage pancake chikin okonomiyaki",
    ],
  );
});

test("Week's picker offers + alone on a recipe that is not planned and ×N + on a planned one, and the plan − ×N +; − at ×1 removes it and + stops at ×6", async () => {
  const backofficeApp = freshBackoffice();
  const stepperOf = async (recipeId: string, list: "plan" | "picker" = "picker") => {
    const [plan, picker] = (await backofficeApp.page("/week")).split("Pick recipes");
    const stepper = (list === "plan" ? plan : picker)
      .split("</form>")
      .find((form) => form.includes(`name="recipe" value="${recipeId}"`));
    return [...(stepper ?? "").matchAll(/<(?:button|output)[^>]*>[^<]*/g)].map(([control]) =>
      control.replace(/ aria-label="[^"]*"/, ""),
    );
  };
  const plus = (multiplier: number) => `<button name="multiplier" value="${multiplier}">+`;
  assert.deepEqual(await stepperOf("fixture-plain-rice"), [plus(1)]);
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "1" });
  assert.deepEqual(await stepperOf("fixture-plain-rice"), ["<output>×1", plus(2)]);
  assert.deepEqual(await stepperOf("fixture-plain-rice", "plan"), [
    '<button formaction="/plan/remove">',
    "<output>×1",
    plus(2),
  ]);
  assert.deepEqual(await stepperOf("fixture-ginger-pork-bowl"), [plus(1)]);
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "6" });
  const stopped = ["<output>×6", '<button name="multiplier" value="7" disabled>+'];
  assert.deepEqual(await stepperOf("fixture-plain-rice"), stopped);
  assert.deepEqual(await stepperOf("fixture-plain-rice", "plan"), [
    '<button name="multiplier" value="5">−',
    ...stopped,
  ]);
});

test("a multiplier outside 1–6, a fractional one or an unknown recipe is refused and leaves the plan as it was", async () => {
  assert.equal(store.planRecipe("fixture-plain-rice", fixedNow, 3), true);
  const plannedBefore = planned();
  const refused: Record<string, string>[] = [
    { recipe: "fixture-ginger-pork-bowl", multiplier: "0" },
    { recipe: "fixture-ginger-pork-bowl", multiplier: "7" },
    { recipe: "fixture-ginger-pork-bowl", multiplier: "1.5" },
    { recipe: "fixture-ginger-pork-bowl", multiplier: "two" },
    { recipe: "fixture-ginger-pork-bowl" },
    { recipe: "no-such-recipe", multiplier: "2" },
  ];
  for (const fields of refused) {
    const response = await postPlan(fields);
    assert.equal(response.status, 400, JSON.stringify(fields));
    assert.match(await response.text(), /<nav>.*<a href="\/week" aria-current="page">/);
    assert.deepEqual(planned(), plannedBefore);
  }
});

test("a plan or a removal posted from another site is refused", async () => {
  assert.equal(store.planRecipe("fixture-plain-rice", fixedNow), true);
  const plannedBefore = planned();
  for (const path of ["/plan", "/plan/remove"]) {
    const response = await backoffice.request(path, {
      method: "POST",
      headers: { Origin: "https://elsewhere.example" },
      body: new URLSearchParams({ recipe: "fixture-plain-rice", multiplier: "2" }),
    });
    assert.equal(response.status, 403, path);
    assert.deepEqual(planned(), plannedBefore);
  }
});

test("a plan posted from the same host over the Umbrel's HTTPS is saved", async () => {
  const response = await backoffice.request("http://umbrel.local:8023/plan", {
    method: "POST",
    headers: { Origin: "https://umbrel.local:8023" },
    body: new URLSearchParams({ recipe: "fixture-ginger-pork-bowl", multiplier: "2" }),
  });
  assert.equal(response.status, 303);
  assert.deepEqual(
    planned().find(({ recipeId }) => recipeId === "fixture-ginger-pork-bowl"),
    { recipeId: "fixture-ginger-pork-bowl", multiplier: 2 },
  );
});

test("the backoffice app answers 404 for /terminal", async () => {
  const sameHostPost = { method: "POST", headers: { Origin: "http://localhost" } };
  assert.equal((await backoffice.request("/terminal", sameHostPost)).status, 404);
  assert.equal((await backoffice.request("/terminal")).status, 404);
});

test("Week warns once the last backup is 3 days old", async () => {
  const warned = async (ageMs: number | undefined) => {
    lastBackup = ageMs === undefined ? undefined : new Date(fixedNow.getTime() - ageMs);
    return (await (await backoffice.request("/week")).text()).includes('<p role="alert"');
  };
  assert.equal(await warned(2 * dayMs), false);
  assert.equal(await warned(3 * dayMs), true);
  assert.equal(await warned(undefined), true);
});

let freshStoreCount = 0;
function freshStorePath() {
  freshStoreCount++;
  return join(temporaryDirectory, `fresh-${freshStoreCount}.sqlite`);
}

function freshBackoffice(clock: () => Date = () => fixedNow, storePath = freshStorePath()) {
  const freshStore = openLiveOrFixtureStore(undefined, storePath);
  const app = createApp(renderer, freshStore, clock).backoffice;
  const post = (path: string, fields: Record<string, string> | URLSearchParams) =>
    app.request(path, {
      method: "POST",
      headers: { Origin: "http://localhost" },
      body: new URLSearchParams(fields),
    });
  const postTaps = (...taps: string[]) =>
    app.request("/shopping/taps", {
      method: "POST",
      headers: { Origin: "http://localhost" },
      body: new URLSearchParams(taps.map((tap) => ["tap", tap])),
    });
  const page = async (path: string) => (await app.request(path)).text();
  const tapOnKitchen = async (ingredientKey: string) => {
    const buttonPattern = new RegExp(`<button [^>]*name="tap" value="([^"]* ${ingredientKey})"`);
    const [, tap] = (await page("/kitchen")).match(buttonPattern) ?? assert.fail(ingredientKey);
    return post("/kitchen/taps", { tap });
  };
  const tapOnEquipment = async (name: string) => {
    const buttonPattern = new RegExp(`<button [^>]*name="tap" value="((?:not-)?owned ${name})"`);
    const [, tap] = (await page("/kitchen")).match(buttonPattern) ?? assert.fail(name);
    return post("/kitchen/equipment", { tap });
  };
  const pressOnCount = async (counted: string, label: "One more" | "One fewer") => {
    const [, stepper] = (await page("/kitchen")).split(`name="counted" value="${counted}"`);
    const buttonPattern = new RegExp(`<button name="count" value="(\\d+)" aria-label="${label}">`);
    const [, count] = stepper.split("</form>")[0].match(buttonPattern) ?? assert.fail(counted);
    return post("/kitchen/counts", { counted, count });
  };
  return { store: freshStore, post, postTaps, page, tapOnKitchen, tapOnEquipment, pressOnCount };
}

test("three recipes planned from the backoffice are listed in the order planned, each with its multiplier; planning one again changes only its multiplier, and removing one takes it out", async () => {
  const backofficeApp = freshBackoffice();
  assert.deepEqual(planListed(await backofficeApp.page("/week")), []);
  const plans = [
    { recipe: "fixture-plain-rice", multiplier: "1" },
    { recipe: "fixture-ginger-pork-bowl", multiplier: "2" },
    { recipe: "fixture-chicken-vegetable-curry", multiplier: "3" },
  ];
  for (const fields of plans) {
    const response = await backofficeApp.post("/plan", fields);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/week");
  }
  assert.deepEqual(planListed(await backofficeApp.page("/week")), [
    "Plain rice ×1",
    "Ginger pork rice bowl ×2",
    "Chicken and vegetable curry ×3",
  ]);
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "4" });
  assert.deepEqual(planListed(await backofficeApp.page("/week")), [
    "Plain rice ×4",
    "Ginger pork rice bowl ×2",
    "Chicken and vegetable curry ×3",
  ]);
  const removal = await backofficeApp.post("/plan/remove", { recipe: "fixture-ginger-pork-bowl" });
  assert.equal(removal.status, 303);
  assert.equal(removal.headers.get("location"), "/week");
  assert.deepEqual(planListed(await backofficeApp.page("/week")), [
    "Plain rice ×4",
    "Chicken and vegetable curry ×3",
  ]);
  await backofficeApp.post("/plan/remove", { recipe: "fixture-ginger-pork-bowl" });
  assert.deepEqual(inputKindsLogged(backofficeApp.store), [
    "recipe planned",
    "recipe planned",
    "recipe planned",
    "recipe planned",
    "recipe removed",
  ]);
});

test("a recipe leaves the plan 7 days after it was planned; planning it again restarts its 7 days", async () => {
  let now = fixedNow;
  const backofficeApp = freshBackoffice(() => now);
  const listedAfter = (elapsedMs: number) => {
    now = new Date(fixedNow.getTime() + elapsedMs);
    return backofficeApp.page("/week").then(planListed);
  };
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "1" });
  now = new Date(fixedNow.getTime() + dayMs);
  await backofficeApp.post("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "1" });
  assert.deepEqual(await listedAfter(7 * dayMs - 1), ["Plain rice ×1", "Ginger pork rice bowl ×1"]);
  assert.deepEqual(await listedAfter(7 * dayMs), ["Ginger pork rice bowl ×1"]);
  await backofficeApp.post("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "1" });
  assert.deepEqual(await listedAfter(14 * dayMs - 1), ["Ginger pork rice bowl ×1"]);
  assert.deepEqual(await listedAfter(14 * dayMs), []);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), [
    "recipe planned",
    "recipe planned",
    "recipe planned",
  ]);
});

function inputKindsLogged(freshStore: Store) {
  return freshStore.inputsSince(new Date(0)).map((input) => input.kind);
}

test("a plan age and a shelf life changed on Kitchen change when a recipe leaves the plan and fresh food leaves the pantry", async () => {
  let now = fixedNow;
  const backofficeApp = freshBackoffice(() => now);
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "1" });
  backofficeApp.store.putOnHand("cabbage", new Date("2026-12-06T10:00:00"));
  const changed = await backofficeApp.post("/defaults", {
    "plan age days": "3",
    "fresh shelf life days": "2",
  });
  assert.equal(changed.status, 303);
  assert.equal(changed.headers.get("location"), "/kitchen");
  assert.match(await backofficeApp.page("/kitchen"), /name="plan age days"[^>]*value="3"/);
  assert.equal(backofficeApp.store.onHand("cabbage", "2026-12-08"), true);
  assert.equal(backofficeApp.store.onHand("cabbage", "2026-12-09"), false);
  now = new Date(fixedNow.getTime() + 3 * dayMs - 1);
  assert.deepEqual(planListed(await backofficeApp.page("/week")), ["Plain rice ×1"]);
  now = new Date(fixedNow.getTime() + 3 * dayMs);
  assert.deepEqual(planListed(await backofficeApp.page("/week")), []);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), [
    "recipe planned",
    "default changed",
    "default changed",
  ]);
});

test("the terminal's second name is chosen and taken off on Kitchen, and anything else is refused", async () => {
  const { store, page, post } = freshBackoffice();
  const chosen = async () =>
    (await page("/kitchen")).match(
      /<select name="second name">.*?<option value="(\w*)" selected>/s,
    )?.[1];
  assert.equal(store.secondNameField(), undefined);
  assert.equal(await chosen(), "");
  for (const secondName of ["catalanName", "spanishName", "spanishName"]) {
    const response = await post("/kitchen/second-name", { "second name": secondName });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/kitchen");
    assert.equal(store.secondNameField(), secondName);
    assert.equal(await chosen(), secondName);
  }
  for (const refused of ["name", "toString", "catalan"]) {
    const response = await post("/kitchen/second-name", { "second name": refused });
    assert.equal(response.status, 400, refused);
  }
  assert.equal((await post("/kitchen/second-name", {})).status, 400, "none given");
  assert.equal(store.secondNameField(), "spanishName");
  await post("/kitchen/second-name", { "second name": "" });
  assert.equal(store.secondNameField(), undefined);
  assert.equal(await chosen(), "");
  assert.deepEqual(inputKindsLogged(store), Array(3).fill("second name changed"));
});

const startingDefaults = { "plan age days": 7, "fresh shelf life days": 5 };

test("a default that isn't a whole number from 1 to 365 is refused and leaves every default as it was", async () => {
  const backofficeApp = freshBackoffice();
  for (const value of ["0", "1.5", "two", "", "366"]) {
    const response = await backofficeApp.post("/defaults", {
      "plan age days": "4",
      "fresh shelf life days": value,
    });
    assert.equal(response.status, 400, value);
  }
  assert.deepEqual(backofficeApp.store.defaults(), startingDefaults);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), []);
});

test("posting the defaults unchanged logs nothing", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/defaults", { "plan age days": "7", "fresh shelf life days": "5" });
  assert.deepEqual(inputKindsLogged(backofficeApp.store), []);
});

test("a default posted from another site is refused", async () => {
  const backofficeApp = freshBackoffice();
  const app = createApp(renderer, backofficeApp.store, () => fixedNow).backoffice;
  const response = await app.request("/defaults", {
    method: "POST",
    headers: { Origin: "https://elsewhere.example" },
    body: new URLSearchParams({ "plan age days": "4", "fresh shelf life days": "4" }),
  });
  assert.equal(response.status, 403);
  assert.deepEqual(backofficeApp.store.defaults(), startingDefaults);
});

// What a page shows as text: a line per list item, paragraph or form, and "# " before a heading.
function linesShown(page: string) {
  const [, main] = page.match(/<main>([\s\S]*)<\/main>/) ?? [];
  return (main ?? "")
    .replaceAll("\n", " ")
    .replaceAll(/<h[12][^>]*>/g, "\n# ")
    .replaceAll(/<\/(?:li|h1|h2|p|form)>/g, "\n")
    .replaceAll(/<[^>]*>/g, " ")
    .split("\n")
    .map((line) => line.replaceAll(/\s+/g, " ").trim())
    .filter((line) => line !== "");
}

function linesUnder(heading: string, page: string) {
  const lines = linesShown(page);
  const start = lines.indexOf(`# ${heading}`) + 1;
  assert.ok(start > 0, `no heading ${heading}`);
  const end = lines.findIndex((line, index) => index >= start && line.startsWith("# "));
  return lines.slice(start, end < 0 ? undefined : end);
}

test("a recipe's page lists each ingredient by name with its amount, at ×1 when it is not planned and at the plan's multiplier when it is", async () => {
  const backofficeApp = freshBackoffice();
  const ingredients = async (heading: string) =>
    linesUnder(heading, await backofficeApp.page("/recipes/fixture-ginger-pork-bowl"));
  assert.deepEqual(await ingredients("Ingredients"), [
    "250 g pork shoulder thinly sliced",
    "1 knob ginger",
    "2 tbsp soy sauce",
    "2 tbsp mirin",
    "1 tsp neutral oil",
    "salt to taste",
    "300 g cooked rice ✓ on hand",
  ]);
  await backofficeApp.post("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "2" });
  assert.deepEqual(await ingredients("Ingredients for ×2"), [
    "500 g pork shoulder thinly sliced",
    "2 knob ginger",
    "4 tbsp soy sauce",
    "4 tbsp mirin",
    "2 tsp neutral oil",
    "salt to taste",
    "600 g cooked rice ✓ on hand",
  ]);
});

test("on a recipe's page a fixed line and a line with no amount read as written at any multiplier", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "3" });
  assert.deepEqual(
    linesUnder("Ingredients for ×3", await backofficeApp.page("/recipes/fixture-plain-rice")),
    ["900 ml raw short-grain rice", "990 ml water ✓ on hand", "1 piece kombu"],
  );
  await backofficeApp.post("/plan", {
    recipe: "fixture-chicken-cabbage-pancake",
    multiplier: "6",
  });
  assert.equal(
    linesUnder(
      "Ingredients for ×6",
      await backofficeApp.page("/recipes/fixture-chicken-cabbage-pancake"),
    ).at(-1),
    "mayonnaise to finish",
  );
});

test("an ingredient put on hand carries the on-hand mark on a recipe's page through its shelf life, and loses it the day after", async () => {
  let now = new Date("2026-12-05T18:30:00Z");
  const backofficeApp = freshBackoffice(() => now);
  const cabbageLine = async () =>
    linesUnder(
      "Ingredients",
      await backofficeApp.page("/recipes/fixture-chicken-cabbage-pancake"),
    ).find((line) => line.includes("cabbage"));
  assert.equal(await cabbageLine(), "200 g cabbage finely shredded");
  backofficeApp.store.putOnHand("cabbage", new Date("2026-12-05T10:00:00"));
  assert.equal(await cabbageLine(), "200 g cabbage finely shredded ✓ on hand");
  now = new Date("2026-12-10T18:30:00Z");
  assert.equal(await cabbageLine(), "200 g cabbage finely shredded ✓ on hand");
  now = new Date("2026-12-11T18:30:00Z");
  assert.equal(await cabbageLine(), "200 g cabbage finely shredded");
});

test("a recipe's page lists the steps in display order, each with the timer, done-cue and equipment it has", async () => {
  const backofficeApp = freshBackoffice();
  assert.deepEqual(
    linesUnder("Steps", await backofficeApp.page("/recipes/fixture-ginger-pork-bowl")),
    [
      "1 Grate the ginger into the soy sauce and mirin",
      "2 Fry the pork in the oil over high heat 3–4 min hands-on · until no pink remains · frying pan, high heat",
      "3 Pour in the ginger sauce and toss 1 min hands-on · until the sauce clings · frying pan, medium heat",
      "4 Season with salt and spoon over the rice",
    ],
  );
  const rice = backofficeApp.store.recipe("fixture-plain-rice") ?? assert.fail("no rice");
  backofficeApp.store.importRecipe({
    ...rice,
    source: { ...rice.source, steps: rice.source.steps.toReversed() },
  });
  assert.deepEqual(linesUnder("Steps", await backofficeApp.page("/recipes/fixture-plain-rice")), [
    "1 Rinse the rice until the water runs clear",
    "2 Soak the rice in the water 30 min",
    "3 Lay the kombu on top and cook 40 min walk-away · rice cooker",
    "4 Lift out the kombu and fluff the rice",
  ]);
});

test("a recipe's page shows the dish's names, its source link, its adaptation and the source's notes, and no heading for notes it lacks", async () => {
  const pork = await (await backoffice.request("/recipes/fixture-ginger-pork-bowl")).text();
  assert.deepEqual(linesShown(pork).slice(0, 3), [
    "‹ Recipes",
    "# Ginger pork rice bowl",
    "Shōga-yaki don about 15 min · 15 hands-on · batch OK From Fixture Kitchen, day 1 by Fixture Cook",
  ]);
  assert.ok(pork.includes('href="https://example.com/fixture-kitchen/1"'));
  assert.deepEqual(linesUnder("Notes from the source", pork), ["Half-frozen pork slices thinner."]);
  const pancake = await (
    await backoffice.request("/recipes/fixture-chicken-cabbage-pancake")
  ).text();
  assert.ok(
    linesShown(pancake).includes(
      "Adapted: Prawns swapped for chicken thigh, keeping the no-shellfish rule.",
    ),
  );
  assert.ok(!pancake.includes("Notes from the source"));
  assert.ok(!pork.includes("Adapted:"));
});

function creditShown(page: string) {
  return page.match(/<br>(From [\s\S]*?)<\/p>/)?.[1];
}

test("a recipe is credited by its place in the series when it has one and by its author when it has none, as a link when it has one", async () => {
  const backofficeApp = freshBackoffice();
  const rice = backofficeApp.store.recipe("fixture-plain-rice") ?? assert.fail("no rice");
  const reference = { author: "Fixture Site", link: "https://example.com/plain-rice" };
  const creditOf = async (sourceReference: RecipeDocument["source"]["reference"]) => {
    const recipe = { ...rice, source: { ...rice.source, reference: sourceReference } };
    assert.deepEqual(backofficeApp.store.importRecipe(recipe), []);
    return creditShown(await backofficeApp.page("/recipes/fixture-plain-rice"));
  };
  const opening =
    'From <a class="text-link" href="https://example.com/plain-rice" target="_blank">';
  assert.equal(await creditOf(reference), `${opening}Fixture Site</a>`);
  assert.equal(
    await creditOf({ ...reference, series: "Fixture Kitchen", day: 4 }),
    `${opening}Fixture Kitchen, day 4</a> by Fixture Site`,
  );
  assert.equal(
    await creditOf({ author: "Fixture Site", series: "Fixture Kitchen", day: 4 }),
    "From Fixture Kitchen, day 4 by Fixture Site",
  );
});

function additionsShown(page: string) {
  const [, ours] = page.match(/<section class="ours">([\s\S]*?)<\/section>/) ?? [];
  return linesUnder("Added by evey, not the source", `<main>${ours}</main>`);
}

test("a recipe's page shows our additions under a heading that says they are ours", async () => {
  const oursOn = async (recipeId: string) =>
    additionsShown(await (await backoffice.request(`/recipes/${recipeId}`)).text());
  const italics = "Above, what is in italics is evey's too.";
  assert.deepEqual(await oursOn("fixture-chicken-vegetable-curry"), [
    "Change",
    "Batch rating: batch hero",
    "Keeps: 4 days. Freezes well in portions.",
    "Servings: 4 at ×1",
    "Traditional version: Grate in half an apple instead of the honey.",
    "Utensils: wooden spatula, grater",
    italics,
  ]);
  assert.deepEqual(await oursOn("fixture-chicken-cabbage-pancake"), [
    "Change",
    "Batch rating: cook fresh",
    "Servings: 2 at ×1",
    "Air fryer: Reheat at 180 °C for 4 minutes.",
    italics,
  ]);
  assert.deepEqual(await oursOn("fixture-plain-rice"), [
    "Change",
    "Batch rating: batch hero",
    "Keeps: 1 day.",
    italics,
  ]);
  assert.ok(
    (await oursOn("fixture-ginger-pork-bowl")).includes(
      "Tip: Let the pan smoke before the pork goes in.",
    ),
  );
});

function toastDocument() {
  return {
    schemaVersion: 2,
    source: {
      name: { romaji: "Tamago tōsuto", english: "Egg on toast" },
      reference: { author: "Fixture Site", link: "https://example.com/egg-on-toast" },
      ingredients: [
        { id: "egg", ingredientKey: "egg", quantity: 2, unit: "pc" },
        { id: "butter", ingredientKey: "butter", quantity: 10, unit: "g", note: "soft" },
      ],
      steps: [
        {
          id: "fry",
          text: "Fry the egg in the butter",
          inputs: ["egg", "butter"],
          equipment: ["frying-pan"],
          heat: "medium",
          timer: { minutes: 3, attention: "hands-on" },
          doneCue: "until the white sets",
        },
        { id: "serve", text: "Lift onto a plate", inputs: ["fry"] },
      ],
      displayOrder: ["fry", "serve"],
    },
    additions: { handsOnMinutes: 5, tip: "Warm the plate." },
  };
}
type ToastDocument = ReturnType<typeof toastDocument>;

const unescaped = (text: string) =>
  text.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");

function promptShown(page: string) {
  const [, prompt = ""] = page.match(/<textarea id="prompt"[^>]*>([\s\S]*?)<\/textarea>/) ?? [];
  return unescaped(prompt);
}

test("Add a recipe shows a prompt that names every equipment kind, every ingredient by key and name, and the document's types", async () => {
  const backofficeApp = freshBackoffice();
  backofficeApp.store.putIngredient({ key: "sumac", name: "sumac" });
  const prompt = promptShown(await backofficeApp.page("/recipes/add"));
  for (const kind of Object.keys(equipmentKinds)) assert.ok(prompt.includes(kind), kind);
  for (const { key, name } of backofficeApp.store.ingredients()) {
    assert.ok(prompt.includes(`\n${key}: ${name}\n`), key);
  }
  assert.ok(prompt.includes("\nsumac: sumac\n"));
  for (const type of ["IngredientLine", "Timer", "Step", "RecipeDocument"]) {
    assert.ok(prompt.includes(`export type ${type} = {`), type);
  }
  const typesText = prompt.slice(prompt.indexOf("export type"), prompt.indexOf("AN EXAMPLE"));
  const outermostLines = typesText.split("\n").filter((line) => /^\S/.test(line));
  assert.deepEqual(
    outermostLines.filter((line) => !/^(export type \w+ = \{|\};)$/.test(line)),
    [],
  );
  assert.ok(!prompt.includes("export type OwnerHalf"));
});

test("the prompt has the assistant ask for a missing link, and leave it out only when told there is none", async () => {
  const prompt = promptShown(await freshBackoffice().page("/recipes/add"));
  assert.ok(prompt.includes("If I gave no link, ask me for it and stop."));
  assert.ok(prompt.includes("Leave link out only when I say there is none"));
  assert.ok(prompt.includes("link?: string"));
});

test("the prompt names the heat levels and the equipment that needs a heat", async () => {
  const prompt = promptShown(await freshBackoffice().page("/recipes/add"));
  const [heatRule = assert.fail("no heat rule")] = prompt.match(/^- heat .*$/m) ?? [];
  assert.ok(heatRule.includes("low, medium-low, medium, medium-high, high or off"));
  assert.ok(heatRule.includes("frying-pan, pot, small-pot, fryer, oven, microwave, air-fryer"));
  assert.ok(!heatRule.includes("rice-cooker"));
  assert.ok(prompt.includes("heat?: string"));
});

test("the prompt says when an ingredient line is optional", async () => {
  const prompt = promptShown(await freshBackoffice().page("/recipes/add"));
  assert.match(prompt, /^- optional is true when the source says so, or when the dish is whole/m);
  assert.ok(prompt.includes("optional?: boolean"));
});

test("the prompt holds no shop or on-hand state", async () => {
  const backofficeApp = freshBackoffice();
  const before = promptShown(await backofficeApp.page("/recipes/add"));
  for (const { id, name } of backofficeApp.store.shops()) {
    assert.ok(!before.includes(id) && !before.includes(name), id);
  }
  await backofficeApp.tapOnKitchen("cabbage");
  assert.equal(promptShown(await backofficeApp.page("/recipes/add")), before);
});

test("the example in the prompt reaches review when it is pasted", async () => {
  const backofficeApp = freshBackoffice();
  const prompt = promptShown(await backofficeApp.page("/recipes/add"));
  const [, example = ""] = prompt.match(/AN EXAMPLE\n([\s\S]*?)\n\nTHE RECIPE/) ?? [];
  const response = await backofficeApp.post("/recipes/review", { pasted: example });
  assert.equal(response.status, 200, await response.text());
});

test("a document pasted with an assistant's words and a code fence around it reaches review as its page will show it, and nothing joins the corpus", async () => {
  const backofficeApp = freshBackoffice();
  const pasted = `Here is your recipe:\n\`\`\`json\n${JSON.stringify(toastDocument(), null, 2)}\n\`\`\`\nEnjoy!`;
  const recipesBefore = backofficeApp.store.recipes();
  const response = await backofficeApp.post("/recipes/review", { pasted });
  assert.equal(response.status, 200);
  const review = await response.text();
  assert.deepEqual(linesUnder("Ingredients", review), ["2 egg", "10 g butter soft"]);
  assert.deepEqual(linesUnder("Steps", review), [
    "1 Fry the egg in the butter 3 min hands-on · until the white sets · frying pan, medium heat",
    "2 Lift onto a plate",
  ]);
  assert.ok(linesShown(review).some((line) => line.endsWith("From Fixture Site")));
  assert.ok(linesUnder("Added by evey, not the source", review).includes("Tip: Warm the plate."));
  assert.deepEqual(backofficeApp.store.recipes(), recipesBefore);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), []);
});

test("approving a pasted document whose id evey doesn't hold adds it under an id evey made, logs it once and opens its page, where it can be planned", async () => {
  const backofficeApp = freshBackoffice();
  const pasted = JSON.stringify({ ...toastDocument(), id: "from-elsewhere", rating: 5 });
  const response = await backofficeApp.post("/recipes/approve", { pasted });
  assert.equal(response.status, 303);
  const [, id = ""] = (response.headers.get("location") ?? "").match(/^\/recipes\/(.+)$/) ?? [];
  assert.notEqual(id, "from-elsewhere");
  assert.deepEqual(backofficeApp.store.recipe(id), { ...toastDocument(), id });
  assert.deepEqual(inputKindsLogged(backofficeApp.store), ["recipe imported"]);
  assert.ok((await backofficeApp.page("/recipes")).includes("Egg on toast"));
  assert.equal((await backofficeApp.post("/plan", { recipe: id, multiplier: "2" })).status, 303);
});

test("a pasted document that still holds a dish category and a session ordering reaches review, and joins without them", async () => {
  const backofficeApp = freshBackoffice();
  const { additions, ...document } = toastDocument();
  const olderAdditions = { ...additions, category: "side", sessionOrdering: "Start it first." };
  const pasted = JSON.stringify({ ...document, additions: olderAdditions });
  assert.equal((await backofficeApp.post("/recipes/review", { pasted })).status, 200);
  const approval = await backofficeApp.post("/recipes/approve", { pasted });
  assert.equal(approval.status, 303);
  const id = (approval.headers.get("location") ?? "").replace("/recipes/", "");
  assert.deepEqual(backofficeApp.store.recipe(id), { ...toastDocument(), id });
});

test("a pasted step needs a heat in a pan, pot, fryer, oven, air fryer or microwave, and none in a rice cooker or with no equipment", async () => {
  const backofficeApp = freshBackoffice();
  const statusOf = async (fields: { equipment?: string[]; heat?: string }) => {
    const document = toastDocument();
    const { equipment: _equipment, heat: _heat, ...fry } = document.source.steps[0];
    Object.assign(document.source, { steps: [{ ...fry, ...fields }, document.source.steps[1]] });
    const pasted = JSON.stringify(document);
    return (await backofficeApp.post("/recipes/review", { pasted })).status;
  };
  for (const [kind, heat] of [
    ["frying-pan", "medium-high"],
    ["pot", "low"],
    ["small-pot", "off"],
    ["fryer", "170 °C"],
    ["oven", "180 °C"],
    ["air-fryer", "200 °C"],
    ["microwave", "600 W"],
  ]) {
    assert.equal(await statusOf({ equipment: [kind] }), 400, `${kind} with no heat`);
    assert.equal(await statusOf({ equipment: [kind], heat }), 200, `${kind} at ${heat}`);
  }
  assert.equal(await statusOf({ equipment: ["rice-cooker"] }), 200);
  assert.equal(await statusOf({}), 200);
});

test("a pasted document with an author and no link reaches review, is approved, and credits the author as plain text", async () => {
  const backofficeApp = freshBackoffice();
  const document = toastDocument();
  Reflect.deleteProperty(document.source.reference, "link");
  const pasted = JSON.stringify(document);
  const review = await backofficeApp.post("/recipes/review", { pasted });
  const reviewed = await review.text();
  assert.equal(review.status, 200, reviewed);
  assert.equal(creditShown(reviewed), "From Fixture Site");
  const approval = await backofficeApp.post("/recipes/approve", { pasted });
  assert.equal(approval.status, 303);
  const page = await backofficeApp.page(approval.headers.get("location") ?? "");
  assert.equal(creditShown(page), "From Fixture Site");
  const [main = assert.fail("no main")] = page.match(/<main>[\s\S]*<\/main>/) ?? [];
  assert.ok(!main.includes("undefined"));
});

const refusedPastes: [string, string, (document: ToastDocument) => void][] = [
  [
    "an ingredient line no step uses",
    "each ingredient line used once: butter",
    ({ source }) => source.steps[0].inputs.pop(),
  ],
  [
    "a new ingredient whose key isn't one",
    "new ingredient key: Goose egg should be lower-case words joined by dashes",
    ({ source }) => Object.assign(source.ingredients[0], { ingredientKey: "Goose egg" }),
  ],
  [
    "an equipment kind evey doesn't know",
    "known equipment kinds: wok in fry",
    ({ source }) => Object.assign(source.steps[0], { equipment: ["wok"] }),
  ],
  [
    "an excluded food as an ingredient",
    "no excluded food: prawn in ingredient line egg",
    ({ source }) => Object.assign(source.ingredients[0], { ingredientKey: "raw-prawns" }),
  ],
  [
    "an excluded food on an optional line",
    "no excluded food: prawn in ingredient line egg",
    ({ source }) =>
      Object.assign(source.ingredients[0], { ingredientKey: "raw-prawns", optional: true }),
  ],
  [
    "an excluded food in a line's note",
    "no excluded food: crab in ingredient line egg",
    ({ source }) => Object.assign(source.ingredients[0], { note: "or a dressed Crab" }),
  ],
  [
    "an excluded food named only in a step",
    "no excluded food: shrimp in step fry",
    ({ source }) => Object.assign(source.steps[0], { text: "Fry the egg with the shrimps" }),
  ],
  [
    "an empty place in a list",
    "source.steps[0].equipment[0]: missing",
    ({ source }) => Object.assign(source.steps[0], { equipment: [null] }),
  ],
  [
    "an empty place among the steps",
    "source.steps[2]: missing",
    ({ source }) => source.steps.push(null as never),
  ],
  [
    "an input that names nothing",
    "known inputs: jam in serve",
    ({ source }) => source.steps[1].inputs.push("jam"),
  ],
  [
    "two last steps",
    "one root: serve, garnish",
    ({ source }) => {
      source.steps.push({
        id: "garnish",
        text: "Garnish",
        inputs: [],
        equipment: ["oven"],
        heat: "180 °C",
      } as never);
      source.displayOrder.push("garnish");
    },
  ],
  [
    "an amount written as text",
    "source.ingredients[0].quantity: should be a number above 0",
    ({ source }) => Object.assign(source.ingredients[0], { quantity: "2" }),
  ],
  [
    "a step with no text",
    "source.steps[1].text: missing",
    ({ source }) => Reflect.deleteProperty(source.steps[1], "text"),
  ],
  [
    "steps that aren't a list",
    "source.steps: should be a list",
    ({ source }) => Object.assign(source, { steps: "fry it" }),
  ],
  [
    "no author",
    "source.reference.author: missing",
    ({ source }) => Reflect.deleteProperty(source.reference, "author"),
  ],
  [
    "an empty link",
    "source.reference.link: should be an http or https link",
    ({ source }) => Object.assign(source.reference, { link: "" }),
  ],
  [
    "a link that runs a script",
    "source.reference.link: should be an http or https link",
    ({ source }) => Object.assign(source.reference, { link: "javascript:alert(1)" }),
  ],
  [
    "no hands-on minutes",
    "additions.handsOnMinutes: missing",
    ({ additions }) => Reflect.deleteProperty(additions, "handsOnMinutes"),
  ],
  [
    "a timer with no attention mark",
    "source.steps[0].timer.attention: missing",
    ({ source }) => Object.assign(source.steps[0], { timer: { minutes: 3, attention: null } }),
  ],
  [
    "a frying-pan step with no heat",
    "source.steps[0].heat: missing",
    ({ source }) => Reflect.deleteProperty(source.steps[0], "heat"),
  ],
  ...["hot", "180", "180°F", "medium heat", "0 °C"].map(
    (heat): [string, string, (document: ToastDocument) => void] => [
      `the heat "${heat}"`,
      "source.steps[0].heat: should be low, medium-low, medium, medium-high, high, off, a temperature such as 180 °C or a power such as 600 W",
      ({ source }) => Object.assign(source.steps[0], { heat }),
    ],
  ),
  [
    "a sub-recipe evey doesn't hold",
    "source.ingredients[1].subRecipeId: evey holds no such other recipe",
    ({ source }) => Object.assign(source.ingredients[1], { subRecipeId: "fixture-missing" }),
  ],
  [
    "another schema version",
    "schemaVersion: should be 2",
    (document) => Object.assign(document, { schemaVersion: 1 }),
  ],
];

for (const [breakage, reason, breakDocument] of refusedPastes) {
  test(`a pasted document with ${breakage} is refused in review and at approval as "${reason}", with the text still in the box`, async () => {
    const backofficeApp = freshBackoffice();
    const recipesBefore = backofficeApp.store.recipes();
    const document = toastDocument();
    breakDocument(document);
    const pasted = JSON.stringify(document);
    for (const path of ["/recipes/review", "/recipes/approve"]) {
      const response = await backofficeApp.post(path, { pasted });
      assert.equal(response.status, 400, path);
      const page = await response.text();
      const [, alert = ""] = page.match(/<div role="alert">([\s\S]*?)<\/div>/) ?? [];
      const reasons = [...alert.matchAll(/<li>(.*?)<\/li>/g)].map(([, shown]) => shown);
      assert.deepEqual(reasons, [reason], path);
      assert.ok(page.includes(pasted.replaceAll('"', "&quot;")), path);
    }
    assert.deepEqual(backofficeApp.store.recipes(), recipesBefore);
    assert.deepEqual(inputKindsLogged(backofficeApp.store), []);
  });
}

test("a document pasted among words that hold braces and quotes of their own is read", async () => {
  const document = toastDocument();
  document.source.steps[1].text = 'Lift onto a "warm" plate }';
  const pasted = `Here is {your} "recipe": ${JSON.stringify(document)} Enjoy :} {"or not"}`;
  const response = await freshBackoffice().post("/recipes/review", { pasted });
  assert.equal(response.status, 200);
});

function pastedWithTwoNewIngredients() {
  const document = toastDocument();
  document.source.ingredients[0].ingredientKey = "goose-egg";
  document.source.ingredients[1].ingredientKey = "nut-butter";
  return JSON.stringify(document);
}

// What a browser posts when the owner presses Approve without touching a field.
function approvalAsShown(review: string): Record<string, string> {
  const [, form = ""] =
    review.match(/<form [^>]*action="\/recipes\/approve"[^>]*>([\s\S]*?)<\/form>/) ?? [];
  const pasted = form.match(/<textarea name="pasted"[^>]*>([\s\S]*?)<\/textarea>/)?.[1] ?? "";
  const inputs = [...form.matchAll(/<input [^>]*name="([^"]+)" value="([^"]*)"/g)];
  const selects = [...form.matchAll(/<select name="([^"]+)">([\s\S]*?)<\/select>/g)];
  return Object.fromEntries([
    ["pasted", unescaped(pasted)],
    ...inputs.map(([, name, value]) => [name, unescaped(value)]),
    ...selects.map(([, name, options]) => [
      name,
      (options.match(/value="([^"]*)" selected/) ?? options.match(/value="([^"]*)"/))?.[1],
    ]),
  ]);
}

async function reviewOfTwoNewIngredients() {
  const backofficeApp = freshBackoffice();
  const response = await backofficeApp.post("/recipes/review", {
    pasted: pastedWithTwoNewIngredients(),
  });
  assert.equal(response.status, 200);
  const review = await response.text();
  const approve = (answers: Record<string, string> = {}) =>
    backofficeApp.post("/recipes/approve", { ...approvalAsShown(review), ...answers });
  return { ...backofficeApp, review, approve };
}

test("a pasted document with two ingredients evey doesn't know reaches review, which lists both and marks neither on hand", async () => {
  const { store, review } = await reviewOfTwoNewIngredients();
  const listed = [...review.matchAll(/<legend>(.*?)<\/legend>\n<label>Does evey know it/g)].map(
    ([, name]) => name,
  );
  assert.deepEqual(listed, ["goose egg", "nut butter"]);
  assert.deepEqual(linesUnder("Ingredients", review), ["2 goose egg", "10 g nut butter soft"]);
  assert.ok(review.includes(`Each joins as fresh food from ${store.shops()[0].name}`));
  assert.equal(store.ingredient("goose-egg"), undefined);
});

test("new ingredients approved with nothing answered join as fresh from the first shop, and are on Shopping once the recipe is planned", async () => {
  const { store, approve, post, page } = await reviewOfTwoNewIngredients();
  const response = await approve();
  assert.equal(response.status, 303);
  const owner = { staple: false, shop: store.shops()[0].id };
  assert.deepEqual(store.ingredient("goose-egg"), { key: "goose-egg", name: "goose egg", owner });
  assert.deepEqual(store.ingredient("nut-butter"), {
    key: "nut-butter",
    name: "nut butter",
    owner,
  });
  const id = response.headers.get("location")?.split("/").at(-1) ?? "";
  await post("/plan", { recipe: id, multiplier: "1" });
  const shopping = await page("/shopping");
  assert.ok(shopping.includes("goose egg") && shopping.includes("nut butter"));
});

test("a new ingredient joins with the name, kind and shop the owner gives it", async () => {
  const { store, approve } = await reviewOfTwoNewIngredients();
  const shop = store.shops()[1].id;
  await approve({
    "goose-egg.name": "goose egg, large",
    "goose-egg.kind": "staple",
    "goose-egg.shop": shop,
  });
  assert.deepEqual(store.ingredient("goose-egg"), {
    key: "goose-egg",
    name: "goose egg, large",
    owner: { staple: true, shop },
  });
});

test("a new ingredient matched to one evey knows makes the recipe use that one, and only the other joins", async () => {
  const { store, approve } = await reviewOfTwoNewIngredients();
  const ingredientsBefore = store.ingredients().length;
  const response = await approve({ "goose-egg.sameAs": "egg" });
  const id = response.headers.get("location")?.split("/").at(-1) ?? "";
  assert.deepEqual(
    store.recipe(id)?.source.ingredients.map(({ ingredientKey }) => ingredientKey),
    ["egg", "nut-butter"],
  );
  assert.equal(store.ingredient("goose-egg"), undefined);
  assert.equal(store.ingredients().length, ingredientsBefore + 1);
});

for (const [answer, answers] of [
  ["named as one", { "goose-egg.name": "prawns" }],
  ["matched to one", { "goose-egg.sameAs": "sea-snack" }],
] as const) {
  test(`a new ingredient that turns out to be an excluded food, ${answer}, stops the approval`, async () => {
    const { store, approve } = await reviewOfTwoNewIngredients();
    store.putIngredient({ key: "sea-snack", name: "shrimp crackers" });
    const before = [store.recipes(), store.ingredients()];
    const response = await approve(answers);
    assert.equal(response.status, 400);
    assert.match(await response.text(), /<li>no excluded food: \w+ in ingredient line egg<\/li>/);
    assert.deepEqual([store.recipes(), store.ingredients()], before);
  });
}

test("an adapted recipe joins although its adaptation and the source's notes name the food", async () => {
  const document = toastDocument();
  const adaptation = "Egg instead of prawns, to avoid shellfish.";
  Object.assign(document.additions, { adaptation });
  Object.assign(document.source, { notes: ["Best with fresh prawns."] });
  const pasted = JSON.stringify(document);
  assert.equal((await freshBackoffice().post("/recipes/approve", { pasted })).status, 303);
});

const excludedOnKitchen = (kitchen: string) =>
  [...kitchen.matchAll(/name="allow" value="([^"]*)"/g)].map(([, food]) => food);

test("Kitchen lists the starting excluded foods, and one added and one removed stay so after the store opens again", async () => {
  const path = join(temporaryDirectory, "diet.sqlite");
  const firstStore = openLiveOrFixtureStore(undefined, path);
  const { backoffice: app } = createApp(renderer, firstStore, () => fixedNow);
  const post = (fields: Record<string, string>) =>
    app.request("/kitchen/diet-rules", {
      method: "POST",
      headers: { Origin: "http://localhost" },
      body: new URLSearchParams(fields),
    });
  const starting = excludedOnKitchen(await (await app.request("/kitchen")).text());
  for (const food of ["shellfish", "surimi", "prawn"]) assert.ok(starting.includes(food), food);
  await post({ exclude: "  Blue   Cheese " });
  await post({ exclude: "blue cheese, Celery" });
  await post({ exclude: " " });
  await post({ allow: "whelk", exclude: "" });
  firstStore.close();
  const reopened = openLiveOrFixtureStore(undefined, path);
  assert.deepEqual(
    reopened.excludedFoods(),
    [...starting.filter((food) => food !== "whelk"), "blue cheese", "celery"].sort(),
  );
  reopened.close();
});

test("a food excluded on Kitchen stops the next recipe that names it, and leaves the held ones", async () => {
  const backofficeApp = freshBackoffice();
  const recipesBefore = backofficeApp.store.recipes();
  await backofficeApp.post("/kitchen/diet-rules", { exclude: "eggs" });
  const pasted = JSON.stringify(toastDocument());
  const response = await backofficeApp.post("/recipes/review", { pasted });
  assert.ok((await response.text()).includes("no excluded food: eggs in ingredient line egg"));
  assert.deepEqual(backofficeApp.store.recipes(), recipesBefore);
});

test("the prompt names the excluded foods, and says nothing of them once there are none", async () => {
  const backofficeApp = freshBackoffice();
  const heading = "FOODS I DON'T EAT";
  const prompt = promptShown(await backofficeApp.page("/recipes/add"));
  assert.ok(prompt.includes(`${heading}\n${backofficeApp.store.excludedFoods().join(", ")}.`));
  for (const food of backofficeApp.store.excludedFoods()) backofficeApp.store.allowFood(food);
  assert.ok(!promptShown(await backofficeApp.page("/recipes/add")).includes(heading));
});

const wordsOfText = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => ["stir", "gently", "while", "it", "browns"][index % 5],
  ).join(" ");

test("a step too long for the terminal stops the recipe in review and at approval, which name it, and split in two it can be approved", async () => {
  const backofficeApp = freshBackoffice();
  const recipesBefore = backofficeApp.store.recipes();
  const document = toastDocument();
  document.source.steps[0].text = wordsOfText(200);
  for (const path of ["/recipes/review", "/recipes/approve"]) {
    const response = await backofficeApp.post(path, { pasted: JSON.stringify(document) });
    assert.equal(response.status, 400, path);
    assert.ok(
      (await response.text()).includes(
        "<li>too long for the terminal, split it in two: step fry</li>",
      ),
    );
  }
  assert.deepEqual(backofficeApp.store.recipes(), recipesBefore);
  const [fry, serve] = document.source.steps;
  document.source.steps = [
    { ...fry, text: wordsOfText(100) },
    { id: "fry-on", text: wordsOfText(100), inputs: ["fry"] },
    { ...serve, inputs: ["fry-on"] },
  ];
  document.source.displayOrder = ["fry", "fry-on", "serve"];
  const response = await backofficeApp.post("/recipes/approve", {
    pasted: JSON.stringify(document),
  });
  assert.equal(response.status, 303);
});

test("a step that fits for one batch and not for six, where its amounts are longer, stops the recipe", async () => {
  const ingredientKeys = ["egg", "butter", "carrot", "potato", "onion", "honey", "ketchup"];
  const documentWith = (scaling: { fixed?: true }) => {
    const document = toastDocument();
    const ingredients = ingredientKeys.map((key) => ({
      id: key,
      ingredientKey: key,
      quantity: 9,
      unit: "slice",
      note: "cut cut cut cut cut",
      ...scaling,
    }));
    const fry = {
      id: "fry",
      text: wordsOfText(73),
      inputs: ingredientKeys,
      equipment: ["frying-pan"],
      heat: "medium",
    };
    const source = { ...document.source, ingredients, steps: [fry], displayOrder: ["fry"] };
    return JSON.stringify({ ...document, source });
  };
  const backofficeApp = freshBackoffice();
  const scaled = await backofficeApp.post("/recipes/review", { pasted: documentWith({}) });
  assert.ok((await scaled.text()).includes("split it in two: step fry"));
  const fixed = await backofficeApp.post("/recipes/review", {
    pasted: documentWith({ fixed: true }),
  });
  assert.equal(fixed.status, 200);
});

test("a new ingredient's key may hold accented letters", async () => {
  const document = toastDocument();
  document.source.ingredients[1].ingredientKey = "crème-fraîche";
  const response = await freshBackoffice().post("/recipes/review", {
    pasted: JSON.stringify(document),
  });
  assert.ok((await response.text()).includes("<legend>crème fraîche</legend>"));
});

test("with no shops, review says a new ingredient will count as always on hand", async () => {
  const emptyStore = openStore(join(temporaryDirectory, "empty.sqlite"));
  const response = await createApp(renderer, emptyStore, () => fixedNow).backoffice.request(
    "/recipes/review",
    {
      method: "POST",
      headers: { Origin: "http://localhost" },
      body: new URLSearchParams({ pasted: pastedWithTwoNewIngredients() }),
    },
  );
  assert.ok((await response.text()).includes("so each joins as always on hand"));
  emptyStore.close();
});

test("a recipe the store refuses leaves none of its new ingredients behind", () => {
  const { store } = freshBackoffice();
  const document = { ...toastDocument(), id: "fixture-broken" } as RecipeDocument;
  document.source.steps[0].inputs.pop();
  const sumac = { key: "sumac", name: "sumac" };
  assert.throws(() => store.approveRecipe({ recipe: document, newIngredients: [sumac] }, fixedNow));
  assert.equal(store.ingredient("sumac"), undefined);
});

for (const [field, answer] of [
  ["nut-butter.sameAs", "no-such-ingredient"],
  ["nut-butter.shop", "no-such-shop"],
  ["nut-butter.kind", "frozen"],
]) {
  test(`an approval that answers ${field} with "${answer}" adds neither the recipe nor an ingredient`, async () => {
    const { store, approve } = await reviewOfTwoNewIngredients();
    const before = [store.recipes(), store.ingredients(), store.shops()];
    assert.equal((await approve({ [field]: answer })).status, 400);
    assert.deepEqual([store.recipes(), store.ingredients(), store.shops()], before);
    assert.deepEqual(inputKindsLogged(store), []);
  });
}

test("review asks nothing about a recipe's new words or its ingredients with no amount, and the recipe joins", async () => {
  const { store, post } = freshBackoffice();
  const document = toastDocument();
  document.source.steps[1].text = "Flambe\u0301 it, then lift onto a plate with cress";
  document.source.ingredients.push({ id: "cress", ingredientKey: "garden-cress" } as never);
  document.source.steps[1].inputs.push("cress");
  const recipesBefore = store.recipes().length;
  const response = await post("/recipes/review", { pasted: JSON.stringify(document) });
  const review = await response.text();
  assert.equal(response.status, 200);
  const legends = [...review.matchAll(/<legend>(.*?)<\/legend>/g)].map(([, legend]) => legend);
  assert.deepEqual(legends, ["garden cress"]);
  assert.equal((await post("/recipes/approve", approvalAsShown(review))).status, 303);
  assert.equal(store.recipes().length, recipesBefore + 1);
});

test("a dish whose two names are the same shows its name once on its page, and one with two names shows both", async () => {
  const { page, post } = freshBackoffice();
  const document = toastDocument();
  for (const [romaji, timesShown] of [
    ["Egg on toast", 1],
    ["Tamago tōsuto", 2],
  ] as const) {
    document.source.name.romaji = romaji;
    const response = await post("/recipes/approve", { pasted: JSON.stringify(document) });
    const recipePage = await page(response.headers.get("location") ?? "");
    const names = recipePage.match(
      /<(h1|p class="quiet under-title")>(Egg on toast|Tamago tōsuto)</g,
    );
    assert.equal(names?.length, timesShown, romaji);
  }
});

const documentOnPage = (page: string) =>
  unescaped(page.match(/<textarea id="document"[^>]*>([\s\S]*?)<\/textarea>/)?.[1] ?? "");

async function correctionOf(
  { page, post }: ReturnType<typeof freshBackoffice>,
  id: string,
  change: (document: RecipeDocument) => void,
) {
  const document = JSON.parse(documentOnPage(await page(`/recipes/${id}`)));
  change(document);
  const response = await post("/recipes/review", { pasted: JSON.stringify(document) });
  const review = await response.text();
  return { review, approve: () => post("/recipes/approve", approvalAsShown(review)) };
}
const porkId = "fixture-ginger-pork-bowl";

test("a recipe's document, taken from its page and pasted unchanged, reaches review, which says what it replaces, and approving it changes nothing", async () => {
  const backofficeApp = freshBackoffice();
  const { store } = backofficeApp;
  const recipesBefore = store.recipes();
  const { review, approve } = await correctionOf(backofficeApp, porkId, () => {});
  assert.ok(review.includes("This replaces Ginger pork rice bowl"));
  assert.equal((await approve()).headers.get("location"), `/recipes/${porkId}`);
  assert.deepEqual(store.recipes(), recipesBefore);
  assert.deepEqual(inputKindsLogged(store), []);
});

test("a pasted document's optional line is marked in review and on the recipe's page, and still is once taken from there and approved again", async () => {
  const backofficeApp = freshBackoffice();
  const document = toastDocument();
  Object.assign(document.source.ingredients[1], { optional: true });
  const pasted = JSON.stringify(document);
  const marked = ["2 egg", "10 g butter (optional) soft"];
  const review = await (await backofficeApp.post("/recipes/review", { pasted })).text();
  assert.deepEqual(linesUnder("Ingredients", review), marked);
  const approval = await backofficeApp.post("/recipes/approve", { pasted });
  const path = approval.headers.get("location") ?? assert.fail("not approved");
  const id = path.replace("/recipes/", "");
  assert.deepEqual(linesUnder("Ingredients", await backofficeApp.page(path)), marked);
  const correction = await correctionOf(backofficeApp, id, ({ source }) => {
    source.notes = ["Use a hot pan."];
  });
  assert.deepEqual(linesUnder("Ingredients", correction.review), marked);
  assert.equal((await correction.approve()).status, 303);
  const page = await backofficeApp.page(path);
  assert.ok(page.includes("Use a hot pan."));
  assert.deepEqual(linesUnder("Ingredients", page), marked);
});

test("review says when a correction takes away the recipe's link to its source, and only then", async () => {
  const backofficeApp = freshBackoffice();
  const warning = "It no longer links to its source.";
  const kept = await correctionOf(backofficeApp, porkId, () => {});
  assert.ok(!kept.review.includes(warning));
  const dropped = await correctionOf(backofficeApp, porkId, ({ source }) => {
    delete source.reference.link;
  });
  assert.ok(dropped.review.includes(warning));
});

const additionsNamed = (review: string) => review.match(/This also changes [^.]*\./)?.[0];

test("review names each addition a correction changes, adds or leaves out", async () => {
  const backofficeApp = freshBackoffice();
  const mixed = await correctionOf(backofficeApp, porkId, ({ additions }) => {
    additions.batchRating = "cook fresh";
    additions.airFryerNote = "Crisp it at 200 °C.";
    delete additions.tip;
  });
  assert.equal(
    additionsNamed(mixed.review),
    "This also changes the batch rating, the air-fryer note and the tip.",
  );
  const others = await correctionOf(backofficeApp, porkId, ({ additions }) => {
    additions.handsOnMinutes = 25;
    additions.adaptation = "Pork in place of beef.";
    additions.keepTime = { days: 3 };
    additions.servings = 3;
    additions.traditionalVersion = "Fry it in lard.";
    additions.utensils = ["grater", "mortar"];
  });
  assert.equal(
    additionsNamed(others.review),
    "This also changes the hands-on minutes, the adaptation, how long it keeps, the servings, the traditional version and the utensils.",
  );
});

test("review says nothing about additions when a correction changes only a step, or when the recipe is new", async () => {
  const backofficeApp = freshBackoffice();
  const { review } = await correctionOf(backofficeApp, porkId, ({ source }) => {
    source.steps[0].text = "Grate the ginger finely";
  });
  assert.ok(review.includes("This replaces Ginger pork rice bowl"));
  assert.equal(additionsNamed(review), undefined);
  const pasted = JSON.stringify(toastDocument());
  const newRecipe = await (await backofficeApp.post("/recipes/review", { pasted })).text();
  assert.ok(newRecipe.includes("Not in evey yet."));
  assert.equal(additionsNamed(newRecipe), undefined);
});

test("a document copied before the owner changed the batch rating has it named in review, and approving it brings back the document's rating", async () => {
  const backofficeApp = freshBackoffice();
  const { store, page } = backofficeApp;
  const copied = JSON.parse(documentOnPage(await page(`/recipes/${porkId}`)));
  await changeAdditions(backofficeApp, porkId, { batchRating: "cook fresh" });
  const { review, approve } = await correctionOf(backofficeApp, porkId, (document) => {
    Object.assign(document, copied);
    document.source.steps[0].text = "Grate the ginger finely";
  });
  assert.equal(additionsNamed(review), "This also changes the batch rating.");
  assert.equal(store.recipe(porkId)?.additions.batchRating, "cook fresh");
  assert.equal((await approve()).status, 303);
  assert.equal(store.recipe(porkId)?.additions.batchRating, "batch OK");
  assert.equal(store.recipe(porkId)?.source.steps[0].text, "Grate the ginger finely");
});

test("a corrected recipe replaces the held one under its id, logs it once, and stays planned at its multiplier", async () => {
  const backofficeApp = freshBackoffice();
  const { store, page } = backofficeApp;
  const recipeCount = store.recipes().length;
  store.planRecipe(porkId, fixedNow, 3);
  const { approve } = await correctionOf(backofficeApp, porkId, ({ source }) => {
    source.steps[0].text = "Grate the ginger finely";
  });
  assert.equal((await approve()).status, 303);
  assert.equal((await approve()).status, 303);
  const steps = linesUnder("Steps", await page(`/recipes/${porkId}`));
  assert.ok(steps.some((line) => line.includes("Grate the ginger finely")));
  assert.equal(store.recipes().length, recipeCount);
  assert.deepEqual(
    store.plan(fixedNow).map(({ recipe, multiplier }) => [recipe.id, multiplier]),
    [[porkId, 3]],
  );
  assert.deepEqual(inputKindsLogged(store), ["recipe planned", "recipe corrected"]);
});

test("a correction reviewed before another one was approved is refused, and the other one stays", async () => {
  const backofficeApp = freshBackoffice();
  const first = await correctionOf(backofficeApp, porkId, ({ source }) => {
    source.notes = ["First."];
  });
  const second = await correctionOf(backofficeApp, porkId, ({ source }) => {
    source.notes = ["Second."];
  });
  assert.equal((await first.approve()).status, 303);
  const refused = await second.approve();
  assert.equal(refused.status, 409);
  assert.ok((await refused.text()).includes("it was corrected since you reviewed this"));
  assert.deepEqual(backofficeApp.store.recipe(porkId)?.source.notes, ["First."]);
});

test("the first paste of a recipe, pasted again after a correction, changes nothing, and review says so", async () => {
  const backofficeApp = freshBackoffice();
  const { store, post } = backofficeApp;
  const pasted = JSON.stringify(toastDocument());
  const response = await post("/recipes/approve", { pasted });
  const id = response.headers.get("location")?.split("/").at(-1) ?? "";
  const { approve } = await correctionOf(backofficeApp, id, ({ source }) => {
    source.steps[1].text = "Lift onto a warm plate";
  });
  await approve();
  const review = await (await post("/recipes/review", { pasted })).text();
  assert.ok(review.includes("evey already has this as Egg on toast"));
  await post("/recipes/approve", { pasted });
  assert.equal(store.recipe(id)?.source.steps[1].text, "Lift onto a warm plate");
});

test("a recipe can't be corrected while it is being cooked, and can once its session ends", async () => {
  const backofficeApp = freshBackoffice();
  const { store } = backofficeApp;
  const notes = ["Slice it thinner."];
  const { approve } = await correctionOf(backofficeApp, porkId, ({ source }) => {
    source.notes = notes;
  });
  store.planRecipe(porkId, fixedNow);
  store.saveSession({
    recipeId: porkId,
    stepsDone: ["grate"],
    roundsDone: 0,
    idleFrom: fixedNow,
  });
  const refused = await approve();
  assert.equal(refused.status, 409);
  assert.ok((await refused.text()).includes("it is being cooked"));
  assert.notDeepEqual(store.recipe(porkId)?.source.notes, notes);
  store.endSession(fixedNow);
  assert.equal((await approve()).status, 303);
  assert.deepEqual(store.recipe(porkId)?.source.notes, notes);
});

const cucumberId = "fixture-cucumber-pickle";

function postDelete({ post }: ReturnType<typeof freshBackoffice>, ...ids: string[]) {
  return post("/recipes/delete", new URLSearchParams(ids.map((id) => ["recipe", id])));
}

test("recipes deleted together leave Recipes and Week's picker, their pages answer 404, and each is logged once", async () => {
  const backofficeApp = freshBackoffice();
  const { store, page } = backofficeApp;
  const ids = store.recipes().map(({ id }) => id);
  const response = await postDelete(backofficeApp, ...ids);
  assert.equal(response.headers.get("location"), "/recipes");
  assert.deepEqual(store.recipes(), []);
  for (const path of ["/recipes", "/week"]) {
    assert.ok(!(await page(path)).includes("Ginger pork rice bowl"), path);
  }
  assert.ok((await page(`/recipes/${porkId}`)).includes("No such recipe"));
  await postDelete(backofficeApp, ...ids);
  assert.deepEqual(
    inputKindsLogged(store),
    ids.map(() => "recipe deleted"),
  );
});

test("an ingredient that no recipe uses is on Kitchen, under On hand while it is on hand and in the In no recipe fold while it isn't", async () => {
  const backofficeApp = freshBackoffice();
  const { store, page, tapOnKitchen } = backofficeApp;
  const inNoRecipe = async () => foldShown("no-recipe", await page("/kitchen"));
  assert.deepEqual(await inNoRecipe(), { count: 0, lines: [] });
  await tapOnKitchen("ginger");
  await postDelete(backofficeApp, ...store.recipes().map(({ id }) => id));

  const { onHand, notOnHand } = kitchenGroups(await page("/kitchen"));
  assert.deepEqual(onHand, ["✓ ginger market until Fri"]);
  assert.deepEqual(notOnHand, []);
  const fold = await inNoRecipe();
  assert.equal(fold.count, 32);
  assert.deepEqual(fold.lines.slice(0, 2), ["bay leaf supermarket ›", "butter supermarket ›"]);
  assert.equal(foldShown("no-shop", await page("/kitchen")).count, 2);

  await tapOnKitchen("butter");
  assert.equal((await inNoRecipe()).count, 31);
  await tapOnKitchen("ginger");
  assert.ok((await inNoRecipe()).lines.includes("ginger market ›"));
  assert.deepEqual(kitchenGroups(await page("/kitchen")).onHand, ["✓ butter supermarket"]);
});

test("fresh food that no recipe uses leaves after its shelf life, and a staple that no recipe uses is to buy once it is flagged out", async () => {
  let now = fixedNow;
  const backofficeApp = freshBackoffice(() => now);
  const { store, page, tapOnKitchen } = backofficeApp;
  await postDelete(backofficeApp, ...store.recipes().map(({ id }) => id));
  await tapOnKitchen("cabbage");
  await tapOnKitchen("butter");
  now = new Date(fixedNow.getTime() + 5 * dayMs);
  assert.equal(kitchenGroups(await page("/kitchen")).onHand.length, 2);
  now = new Date(fixedNow.getTime() + 6 * dayMs);
  assert.deepEqual(kitchenGroups(await page("/kitchen")).onHand, ["✓ butter supermarket"]);

  assert.deepEqual(shopsShown(await page("/shopping")), []);
  await tapOnKitchen("butter");
  assert.deepEqual(shopsShown(await page("/shopping")), [
    { shop: "supermarket 1 to buy", toBuy: ["butter"], onHand: [] },
  ]);
  const { lines } = foldShown("no-recipe", await page("/kitchen"));
  assert.ok(lines.includes("butter on the shopping list · supermarket ›"));
});

test("the delete page ticks the recipes its link names, and offers no tick on a planned one or the one being cooked", async () => {
  const { store, page } = freshBackoffice();
  const plainRiceId = "fixture-plain-rice";
  store.planRecipe(porkId, fixedNow);
  store.planRecipe(plainRiceId, fixedNow);
  store.saveSession({ recipeId: plainRiceId, stepsDone: [], roundsDone: 0, idleFrom: fixedNow });
  const deletePage = await page(`/recipes/delete?recipe=${cucumberId}&recipe=${porkId}`);
  assert.match(deletePage, new RegExp(`value="${cucumberId}" checked>`));
  assert.match(deletePage, new RegExp(`value="${porkId}" disabled>.*planned`));
  assert.match(deletePage, new RegExp(`value="${plainRiceId}" disabled>.*being cooked`));
  assert.equal(deletePage.match(/ checked>/g)?.length, 1);
});

test("a planned recipe, the one being cooked, or one a staying recipe uses stops the whole deletion, which says why", async () => {
  const backofficeApp = freshBackoffice();
  const { store } = backofficeApp;
  const before = store.recipes();
  const usedId = "fixture-plain-rice";
  const users = before.filter(({ source }) =>
    source.ingredients.some(({ subRecipeId }) => subRecipeId === usedId),
  );
  const refusalOf = async (...ids: string[]) => {
    const response = await postDelete(backofficeApp, cucumberId, ...ids);
    assert.equal(response.status, 303, "a page Back can return to without posting again");
    assert.deepEqual(store.recipes(), before);
    const refused = await backofficeApp.page(response.headers.get("location") ?? "");
    assert.match(refused, new RegExp(`value="${cucumberId}" checked>`));
    return refused.match(/Nothing deleted yet: [^<]*/)?.[0] ?? "";
  };
  assert.ok((await refusalOf(usedId)).includes(`${users[0].source.name.english} uses`));
  store.planRecipe(porkId, fixedNow);
  assert.ok((await refusalOf(porkId)).includes("is planned"));
  store.saveSession({ recipeId: porkId, stepsDone: [], roundsDone: 0, idleFrom: fixedNow });
  assert.ok((await refusalOf(porkId)).includes("is being cooked"));
  store.removeFromPlan(porkId, fixedNow);
  const allowed = await postDelete(backofficeApp, usedId, ...users.map(({ id }) => id));
  assert.equal(allowed.headers.get("location"), "/recipes");
  assert.equal(store.recipes().length, before.length - 1 - users.length);
});

test("a session's other dish is protected as the one on screen is: it stays planned past its 7 days, and can't be corrected or deleted", async () => {
  let now = fixedNow;
  const backofficeApp = freshBackoffice(() => now);
  const { store, page } = backofficeApp;
  const { approve } = await correctionOf(backofficeApp, porkId, ({ source }) => {
    source.notes = ["Slice it thinner."];
  });
  const planned = [cucumberId, porkId];
  for (const id of planned) store.planRecipe(id, fixedNow);
  now = new Date(fixedNow.getTime() + 8 * 24 * 60 * 60 * 1000);
  store.saveSession({
    recipeId: cucumberId,
    stepsDone: [],
    roundsDone: 0,
    otherDishes: [{ recipeId: porkId, stepsDone: ["grate"], roundsDone: 0 }],
    idleFrom: now,
  });
  assert.deepEqual(
    store.plan(now).map(({ recipe }) => recipe.id),
    planned,
  );
  const refused = await approve();
  assert.ok((await refused.text()).includes("it is being cooked"));
  await postDelete(backofficeApp, porkId);
  assert.notEqual(store.recipe(porkId), undefined);
  assert.match(
    await page("/recipes/delete"),
    new RegExp(`value="${porkId}" disabled>.*being cooked`),
  );
});

test("a recipe deleted after its dish ended beside another leaves no session to undo", () => {
  const { store } = freshBackoffice();
  store.saveSession({
    recipeId: cucumberId,
    stepsDone: [],
    roundsDone: 0,
    otherDishes: [{ recipeId: porkId, stepsDone: ["grate"], roundsDone: 0 }],
    idleFrom: fixedNow,
  });
  store.endSession(fixedNow);
  assert.equal(store.deleteRecipes([porkId], fixedNow), true);
  assert.equal(store.popTrail(), undefined);
});

test("a deleted recipe's steps and session end leave the undo trail", async () => {
  const backofficeApp = freshBackoffice();
  const { store } = backofficeApp;
  store.planRecipe(porkId, fixedNow);
  store.saveSession({ recipeId: porkId, stepsDone: [], roundsDone: 0, idleFrom: fixedNow });
  store.endSession(fixedNow);
  assert.equal((await postDelete(backofficeApp, porkId)).status, 303);
  assert.equal(store.popTrail(), undefined);
});

test("a correction reviewed before its recipe was deleted is refused, and the recipe stays deleted", async () => {
  const backofficeApp = freshBackoffice();
  const { approve } = await correctionOf(backofficeApp, porkId, ({ source }) => {
    source.notes = ["Slice it thinner."];
  });
  await postDelete(backofficeApp, porkId);
  const recipesLeft = backofficeApp.store.recipes();
  const refused = await approve();
  assert.equal(refused.status, 409);
  assert.ok((await refused.text()).includes("was deleted"));
  assert.deepEqual(backofficeApp.store.recipes(), recipesLeft);
});

test("a deletion posted from another site is refused", async () => {
  const response = await backoffice.request("/recipes/delete", {
    method: "POST",
    headers: { Origin: "http://elsewhere.example" },
    body: new URLSearchParams({ recipe: porkId }),
  });
  assert.equal(response.status, 403);
  assert.notEqual(store.recipe(porkId), undefined);
});

test("a correction can't make a recipe its own sub-recipe", async () => {
  const { review } = await correctionOf(freshBackoffice(), porkId, ({ source }) => {
    source.ingredients[0].subRecipeId = porkId;
  });
  assert.ok(review.includes("source.ingredients[0].subRecipeId: evey holds no such other recipe"));
});

test("a pasted id that isn't text is ignored", async () => {
  const { store, post } = freshBackoffice();
  const porkBefore = store.recipe(porkId);
  for (const id of [{ toString: 1 }, [porkId], 7]) {
    const pasted = JSON.stringify({ ...toastDocument(), id });
    const response = await post("/recipes/approve", { pasted });
    assert.equal(response.status, 303, JSON.stringify(id));
  }
  assert.deepEqual(store.recipe(porkId), porkBefore);
});

test("a document approved twice joins once", async () => {
  const backofficeApp = freshBackoffice();
  const recipeCount = backofficeApp.store.recipes().length;
  const pasted = JSON.stringify(toastDocument());
  const first = await backofficeApp.post("/recipes/approve", { pasted });
  const second = await backofficeApp.post("/recipes/approve", { pasted });
  assert.equal(second.headers.get("location"), first.headers.get("location"));
  assert.equal(backofficeApp.store.recipes().length, recipeCount + 1);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), ["recipe imported"]);
});

test("a pasted document that breaks a rule and lacks an estimate is refused with both reasons at once", async () => {
  const document = toastDocument();
  document.source.steps[0].inputs.pop();
  Reflect.deleteProperty(document.additions, "handsOnMinutes");
  const response = await freshBackoffice().post("/recipes/review", {
    pasted: JSON.stringify(document),
  });
  const page = await response.text();
  assert.ok(page.includes("<li>each ingredient line used once: butter</li>"));
  assert.ok(page.includes("<li>additions.handsOnMinutes: missing</li>"));
});

test("a paste with no document in it, or one cut short, is refused", async () => {
  const backofficeApp = freshBackoffice();
  for (const pasted of [
    "",
    "Sorry, I can't read that recipe.",
    '{"schemaVersion": 2, "source"',
    "}{",
  ]) {
    const response = await backofficeApp.post("/recipes/review", { pasted });
    assert.equal(response.status, 400, pasted);
    assert.match(await response.text(), /<li>no JSON document that can be read: /, pasted);
  }
});

test("markup in a pasted document is shown as text", async () => {
  const backofficeApp = freshBackoffice();
  const document = toastDocument();
  const markup = "</textarea><script>alert(1)</script>";
  document.source.name.english = markup;
  document.source.steps[1].text = markup;
  document.source.reference.author = markup;
  document.additions.tip = markup;
  const response = await backofficeApp.post("/recipes/review", {
    pasted: JSON.stringify(document),
  });
  assert.equal(response.status, 200);
  assert.ok(!(await response.text()).includes("<script>alert"));
});

test("every fixture recipe that has its estimates keeps every field when it is pasted", async () => {
  const backofficeApp = freshBackoffice();
  for (const recipe of backofficeApp.store.recipes()) {
    const document = structuredClone(recipe);
    document.additions.handsOnMinutes ??= 5;
    for (const { timer } of document.source.steps) if (timer) timer.attention ??= "walk-away";
    const response = await backofficeApp.post("/recipes/approve", {
      pasted: JSON.stringify({ ...document, id: undefined }),
    });
    assert.equal(response.status, 303, recipe.id);
    const id = (response.headers.get("location") ?? "").replace("/recipes/", "");
    assert.deepEqual(backofficeApp.store.recipe(id), { ...document, id });
  }
});

test("a recipe approved from another site is refused", async () => {
  const recipesBefore = store.recipes();
  const response = await backoffice.request("/recipes/approve", {
    method: "POST",
    headers: { Origin: "https://elsewhere.example" },
    body: new URLSearchParams({ pasted: JSON.stringify(toastDocument()) }),
  });
  assert.equal(response.status, 403);
  assert.deepEqual(store.recipes(), recipesBefore);
});

test("a recipe's page sets in italics its time to eating, batch rating, equipment and attention marks, which are ours, and nothing of the source's", async () => {
  const page = await (await backoffice.request("/recipes/fixture-plain-rice")).text();
  assert.deepEqual(
    [...page.matchAll(/<i>(.*?)<\/i>/g)].map(([, text]) => text),
    ["about 45 min · 5 hands-on · batch hero", "walk-away", "rice cooker"],
  );
});

test("a recipe's page shows each step's heat beside its equipment, in italics", async () => {
  const backofficeApp = freshBackoffice();
  const curry = backofficeApp.store.recipe("fixture-chicken-vegetable-curry");
  assert.ok(curry);
  const italicsWith = async (fields: Partial<RecipeDocument["source"]["steps"][0]>) => {
    const steps = curry.source.steps.map((step) =>
      step.id === "simmer" ? { ...step, ...fields } : step,
    );
    const recipe = { ...curry, source: { ...curry.source, steps } };
    assert.deepEqual(backofficeApp.store.importRecipe(recipe), []);
    const page = await backofficeApp.page("/recipes/fixture-chicken-vegetable-curry");
    return [...page.matchAll(/<i>(.*?)<\/i>/g)].map(([, text]) => text);
  };
  const asHeld = await italicsWith({});
  for (const shown of ["pot, medium-high heat", "pot, low heat", "pot, heat off"]) {
    assert.ok(asHeld.includes(shown), shown);
  }
  for (const [equipment, heat, shown] of [
    ["oven", "180 °C", "oven, 180 °C"],
    ["microwave", "600 W", "microwave, 600 W"],
    ["pot", undefined, "pot"],
  ] as const) {
    assert.ok((await italicsWith({ equipment: [equipment], heat })).includes(shown), shown);
  }
});

test("the Plan control on a recipe's page plans it, changes its multiplier and takes it off the plan", async () => {
  const backofficeApp = freshBackoffice();
  const planLine = async () =>
    linesShown(await backofficeApp.page("/recipes/fixture-plain-rice")).find((line) =>
      line.endsWith("+"),
    );
  assert.equal(await planLine(), "Not planned +");
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "1" });
  assert.equal(await planLine(), "Planned ×1 +");
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "2" });
  assert.equal(await planLine(), "Planned − ×2 +");
  assert.match(
    await backofficeApp.page("/recipes/fixture-plain-rice"),
    /<form method="post" action="\/plan" class="stepper"><input type="hidden" name="recipe" value="fixture-plain-rice">/,
  );
  await backofficeApp.post("/plan/remove", { recipe: "fixture-plain-rice" });
  assert.equal(await planLine(), "Not planned +");
});

test("a recipe's page has no process grid", async () => {
  const page = await (await backoffice.request("/recipes/fixture-chicken-cabbage-pancake")).text();
  assert.ok(!page.includes("<table"));
});

test("a recipe opens on its page from Recipes, from Week's picker and from the plan, and its way back keeps the time chip", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "1" });
  const opened = async (listPath: string) => {
    const hrefs = [
      ...(await backofficeApp.page(listPath)).matchAll(
        /<a [^>]*href="(\/recipes\/fixture-ginger-pork-bowl[^"]*)"/g,
      ),
    ].map(([, href]) => href.replaceAll("&amp;", "&"));
    const pages = await Promise.all(hrefs.map(backofficeApp.page));
    return pages.map((page) => {
      const [, current] = page.match(/<a href="([^"]*)" aria-current="page">/) ?? [];
      const [, back] = page.match(/<main>\s*<p class="back"><a [^>]*href="([^"]*)"/) ?? [];
      assert.ok(page.includes("<h1>Ginger pork rice bowl</h1>"));
      return { current, back };
    });
  };
  assert.deepEqual(await opened("/recipes"), [{ current: "/recipes", back: "/recipes" }]);
  const fromWeek = { current: "/week", back: "/week#pick" };
  assert.deepEqual(await opened("/week"), [fromWeek, fromWeek]);
  const fromChip = { current: "/week", back: "/week?within=30#pick" };
  assert.deepEqual(await opened("/week?within=30"), [fromChip, fromChip]);
});

test("a recipe evey doesn't know answers 404 with the way back to Recipes", async () => {
  const response = await backoffice.request("/recipes/no-such-recipe");
  assert.equal(response.status, 404);
  assert.match(await response.text(), /<a class="control" href="\/recipes">Back to Recipes</);
});

function shopsShown(page: string) {
  const lineTexts = (list: string) =>
    list
      .split("</li>")
      .map((line) =>
        line
          .replaceAll(/<[^>]*>/g, " ")
          .replaceAll(/\s+/g, " ")
          .trim(),
      )
      .filter((line) => line !== "");
  return page
    .split('<h2 class="shop">')
    .slice(1)
    .map((group) => {
      const [heading, lines] = group.split("</h2>");
      const [toBuy, onHand] = lines.split("</main>")[0].split("<details");
      const [, onHandLines] = (onHand ?? "").split("</summary>");
      return {
        shop: heading.replaceAll(/<[^>]*>/g, ""),
        toBuy: lineTexts(toBuy.replace(/<p[\s\S]*?<\/p>/, "")),
        onHand: lineTexts(onHandLines ?? ""),
      };
    });
}

test("Shopping shows each shop in order, with its lines to buy in name order, each with its amount, and what is on hand below, closed", async () => {
  const backofficeApp = freshBackoffice();
  backofficeApp.store.putOnHand("ginger", new Date("2026-12-06T10:00:00"));
  await backofficeApp.post("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "3" });
  assert.deepEqual(shopsShown(await backofficeApp.page("/shopping")), [
    {
      shop: "supermarket 2 to buy",
      toBuy: ["neutral oil 3 tsp", "salt"],
      onHand: [],
    },
    {
      shop: "market 1 to buy",
      toBuy: ["pork shoulder 750 g"],
      onHand: ["✓ ginger 3 knob"],
    },
    {
      shop: "asian-grocer 2 to buy",
      toBuy: ["mirin 6 tbsp", "soy sauce 6 tbsp"],
      onHand: [],
    },
  ]);
  await backofficeApp.post("/plan", { recipe: "fixture-chicken-vegetable-curry", multiplier: "1" });
  const page = await backofficeApp.page("/shopping");
  assert.ok(shopsShown(page)[2].toBuy.includes("soy sauce 6 tbsp + 1 tsp"));
  assert.match(
    page,
    /<details id="on-hand-market"><summary>On hand <span class="count">1<\/span><\/summary>/,
  );
});

test("with nothing planned and nothing flagged out, Shopping says there is nothing to buy", async () => {
  const page = await freshBackoffice().page("/shopping");
  assert.deepEqual(shopsShown(page), []);
  assert.deepEqual(linesUnder("Shopping", page), [
    "as of Sun 18:30",
    "Nothing to buy. What the recipes planned on Week need shows here, and any staple flagged out.",
  ]);
});

function linesOf(page: string, shop: string) {
  const { toBuy, onHand } =
    shopsShown(page).find((group) => group.shop.startsWith(`${shop} `)) ?? assert.fail(shop);
  return { toBuy, onHand };
}

test("a tap on a line to buy moves it to on hand, and a tap on it there moves it back; each is logged once", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "1" });
  const market = async () => linesOf(await backofficeApp.page("/shopping"), "market");
  const tapGinger = async () => {
    const page = await backofficeApp.page("/shopping");
    const [, tap] = page.match(/<button [^>]*name="tap" value="(\w+ ginger)"/) ?? [];
    return backofficeApp.post("/shopping/taps", { tap });
  };
  const response = await tapGinger();
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/shopping");
  const ticked = {
    toBuy: ["pork shoulder 250 g"],
    onHand: ["✓ ginger 1 knob"],
  };
  assert.deepEqual(await market(), ticked);
  assert.deepEqual(await market(), ticked, "after a reload");
  await tapGinger();
  assert.deepEqual(await market(), {
    toBuy: ["ginger 1 knob", "pork shoulder 250 g"],
    onHand: [],
  });
  assert.deepEqual(backofficeApp.store.inputsSince(fixedNow), [
    { kind: "recipe planned", at: fixedNow },
    { kind: "tick", at: fixedNow },
    { kind: "untick", at: fixedNow },
  ]);
});

test("a tap on an on-hand staple flags it out: it is to buy, and stays so after its recipe leaves the plan", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "1" });
  await backofficeApp.post("/shopping/taps", { tap: "tick soy-sauce" });
  await backofficeApp.post("/shopping/taps", { tap: "untick soy-sauce" });
  assert.deepEqual(linesOf(await backofficeApp.page("/shopping"), "asian-grocer"), {
    toBuy: ["mirin 2 tbsp", "soy sauce 2 tbsp"],
    onHand: [],
  });
  await backofficeApp.post("/plan/remove", { recipe: "fixture-ginger-pork-bowl" });
  assert.deepEqual(shopsShown(await backofficeApp.page("/shopping")), [
    { shop: "asian-grocer 1 to buy", toBuy: ["soy sauce"], onHand: [] },
  ]);
});

const hoursAgo = (hours: number) => new Date(fixedNow.getTime() - hours * 60 * 60 * 1000);
const tapAt = (tap: string, at: Date) => `${tap} ${at.getTime()}`;

test("a fresh ingredient ticked with a tap time two days ago leaves two days sooner than one ticked now, and is logged at the tap's time", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.postTaps(tapAt("tick cabbage", hoursAgo(48)), "tick carrot");
  const lastDays = ["2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"].map((day) => [
    backofficeApp.store.onHand("cabbage", day),
    backofficeApp.store.onHand("carrot", day),
  ]);
  assert.deepEqual(lastDays, [
    [true, true],
    [false, true],
    [false, true],
    [false, false],
  ]);
  assert.deepEqual(backofficeApp.store.inputsSince(new Date(0)), [
    { kind: "tick", at: hoursAgo(48) },
    { kind: "tick", at: fixedNow },
  ]);
});

test("taps posted together are applied in the order tapped, and posting them again changes and logs nothing", async () => {
  const backofficeApp = freshBackoffice();
  const taps = [
    tapAt("untick cabbage", hoursAgo(2)),
    tapAt("tick soy-sauce", hoursAgo(1)),
    tapAt("tick cabbage", hoursAgo(3)),
    tapAt("untick soy-sauce", hoursAgo(4)),
  ];
  const kindsLogged = ["tick", "untick", "tick"];
  for (const attempt of ["first", "again"]) {
    await backofficeApp.postTaps(...taps);
    assert.equal(backofficeApp.store.onHand("cabbage", "2026-12-06"), false, attempt);
    assert.equal(backofficeApp.store.onHand("soy-sauce", "2026-12-06"), true, attempt);
    assert.deepEqual(inputKindsLogged(backofficeApp.store), kindsLogged, attempt);
  }
});

test("a tap older than the ingredient's latest change changes and logs nothing", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.postTaps(tapAt("tick cabbage", hoursAgo(2)));
  await backofficeApp.postTaps(tapAt("untick cabbage", hoursAgo(3)));
  assert.equal(backofficeApp.store.onHand("cabbage", "2026-12-06"), true);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), ["tick"]);
});

test("a tick made before a session used the ingredient does not put it back when it is sent after the session's end", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "1" });
  await backofficeApp.postTaps(tapAt("tick ginger", hoursAgo(3)));
  backofficeApp.store.saveSession({
    recipeId: "fixture-ginger-pork-bowl",
    stepsDone: [],
    roundsDone: 0,
    idleFrom: hoursAgo(1),
  });
  await backofficeApp.post("/session/end", {});
  await backofficeApp.postTaps(
    tapAt("tick ginger", hoursAgo(3)),
    tapAt("tick pork-shoulder", hoursAgo(2)),
  );
  assert.equal(backofficeApp.store.onHand("ginger", "2026-12-06"), false, "sent twice");
  assert.equal(backofficeApp.store.onHand("pork-shoulder", "2026-12-06"), false, "sent late");
});

test("a session that lapsed before a tick leaves what was ticked since, whether the tick arrives before or after the lapse is noticed", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "1" });
  backofficeApp.store.saveSession({
    recipeId: "fixture-ginger-pork-bowl",
    stepsDone: [],
    roundsDone: 0,
    idleFrom: hoursAgo(14),
  });
  await backofficeApp.postTaps(tapAt("tick ginger", hoursAgo(1)));
  await backofficeApp.page("/week");
  await backofficeApp.postTaps(tapAt("tick pork-shoulder", hoursAgo(1)));
  assert.equal(backofficeApp.store.onHand("ginger", "2026-12-06"), true, "before");
  assert.equal(backofficeApp.store.onHand("pork-shoulder", "2026-12-06"), true, "after");
});

test("a tap time in the future, over 30 days old or unreadable counts as the time it arrived", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.postTaps(
    tapAt("tick cabbage", hoursAgo(-1)),
    tapAt("tick carrot", hoursAgo(30 * 24)),
    "tick potato yesterday",
  );
  assert.deepEqual(backofficeApp.store.inputsSince(new Date(0)), [
    { kind: "tick", at: fixedNow },
    { kind: "tick", at: fixedNow },
    { kind: "tick", at: fixedNow },
  ]);
});

test("a tap evey can't use changes and logs nothing, and the taps sent with it still count", async () => {
  const backofficeApp = freshBackoffice();
  const response = await backofficeApp.postTaps(
    "tick no-such-ingredient",
    "untick no-such-ingredient",
    "untick water",
    "untick",
    "toggle cabbage",
    "",
    "tick cabbage",
  );
  assert.equal(response.status, 303);
  assert.equal(backofficeApp.store.onHand("cabbage", "2026-12-06"), true);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), ["tick"]);
  assert.equal((await backofficeApp.postTaps()).status, 303);
});

test("a tap posted from another site is refused", async () => {
  const response = await backoffice.request("/shopping/taps", {
    method: "POST",
    headers: { Origin: "https://elsewhere.example" },
    body: new URLSearchParams({ tap: "tick cabbage" }),
  });
  assert.equal(response.status, 403);
  assert.equal(store.onHand("cabbage", "2026-12-06"), false);
});

test("in a new store Kitchen lists every fixture ingredient that has a shop as not on hand, with its shop", async () => {
  const page = await freshBackoffice().page("/kitchen");
  const { onHand, notOnHand } = kitchenGroups(page);
  assert.deepEqual(onHand, []);
  assert.equal(notOnHand.length, 33);
  assert.deepEqual(notOnHand.slice(0, 4), [
    "neutral oil supermarket",
    "salt supermarket",
    "soy sauce asian-grocer",
    "bay leaf supermarket",
  ]);
  assert.ok(!notOnHand.some((line) => /^(water|cooked rice) /.test(line)), "no shop");
});

function importWithLineTwice(
  { store: freshStore }: { store: Store },
  recipeId: string,
  ingredientKey: string,
) {
  const recipe = freshStore.recipe(recipeId) ?? assert.fail(recipeId);
  const { ingredients, steps } = recipe.source;
  const line =
    ingredients.find((candidate) => candidate.ingredientKey === ingredientKey) ??
    assert.fail(ingredientKey);
  const secondLine = { ...line, id: `second-${line.id}` };
  const problems = freshStore.importRecipe({
    ...recipe,
    source: {
      ...recipe.source,
      ingredients: [...ingredients, secondLine],
      steps: steps.map((step) =>
        step.inputs.includes(line.id) ? { ...step, inputs: [...step.inputs, secondLine.id] } : step,
      ),
    },
  });
  assert.deepEqual(problems, []);
}

test("Kitchen lists the staples not on hand first, by how many recipes use them and then by name, then the fresh ingredients by name", async () => {
  const backofficeApp = freshBackoffice();
  importWithLineTwice(backofficeApp, porkId, "soy-sauce");
  const [, notOnHandList] = (await backofficeApp.page("/kitchen")).split('id="not-on-hand"');
  const names = [...notOnHandList.split("</ul>")[0].matchAll(/<span class="name">(.*?)</g)].map(
    ([, name]) => name,
  );
  const inSeveralRecipes = ["neutral oil", "salt", "soy sauce"];
  const inOneRecipe =
    "bay leaf|butter|chicken stock granules|curry roux|dark chocolate, 70% cocoa|frozen peas|fukujinzuke, pickled vegetable relish|garam masala|garlic|honey|ketchup|kombu|mayonnaise|mirin|miso|okonomi sauce|onion|plain flour|short-grain rice|Worcestershire sauce";
  const fresh =
    "cabbage|carrot|chestnut mushrooms|chicken thigh|cucumber|egg|firm tofu|ginger|pork shoulder|potato";
  assert.deepEqual(names, [...inSeveralRecipes, ...inOneRecipe.split("|"), ...fresh.split("|")]);
});

test("Kitchen lists what is on hand by name, staple or fresh", async () => {
  const backofficeApp = freshBackoffice();
  for (const key of ["neutral-oil", "potato", "bay-leaf", "cabbage"]) {
    await backofficeApp.tapOnKitchen(key);
  }
  const { onHand } = kitchenGroups(await backofficeApp.page("/kitchen"));
  assert.deepEqual(
    onHand.map((line) => line.match(/^✓ (bay leaf|cabbage|neutral oil|potato) /)?.[1]),
    ["bay leaf", "cabbage", "neutral oil", "potato"],
  );
});

function kitchenGroups(kitchenPage: string) {
  const page = kitchenPage.replace(/<details id="no-recipe">[\s\S]*?<\/details>/, "");
  const [onHand, notOnHand] = [/^# (On hand \d+)$/, /^# (Not on hand \d+)$/].map(
    (headingPattern) => {
      const [, title] =
        linesShown(page)
          .map((line) => line.match(headingPattern))
          .find(Boolean) ?? assert.fail(String(headingPattern));
      return linesUnder(title, page).map((line) => line.replace(/ ›$/, ""));
    },
  );
  return { onHand, notOnHand };
}

test("a tap on Kitchen puts a fresh ingredient on hand from today until its last day, and it is back in the other group the day after", async () => {
  let now = new Date("2026-12-05T18:30:00Z");
  const backofficeApp = freshBackoffice(() => now);
  const response = await backofficeApp.tapOnKitchen("cabbage");
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/kitchen");
  await backofficeApp.tapOnKitchen("egg");
  const { onHand, notOnHand } = kitchenGroups(await backofficeApp.page("/kitchen"));
  assert.deepEqual(onHand, ["✓ cabbage market until Thu", "✓ egg supermarket until Sat 19 Dec"]);
  assert.equal(notOnHand.length, 31);
  now = new Date("2026-12-10T18:30:00Z");
  assert.equal(kitchenGroups(await backofficeApp.page("/kitchen")).onHand.length, 2, "Thursday");
  now = new Date("2026-12-11T18:30:00Z");
  const friday = kitchenGroups(await backofficeApp.page("/kitchen"));
  assert.equal(friday.onHand.length, 1);
  assert.ok(friday.notOnHand.includes("cabbage market"));
});

test("a tap on a fresh ingredient that is on hand moves it back, and each tap is logged once", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.tapOnKitchen("cabbage");
  await backofficeApp.tapOnKitchen("cabbage");
  const { onHand, notOnHand } = kitchenGroups(await backofficeApp.page("/kitchen"));
  assert.deepEqual(onHand, []);
  assert.ok(notOnHand.includes("cabbage market"));
  assert.deepEqual(backofficeApp.store.inputsSince(new Date(0)), [
    { kind: "marked on hand", at: fixedNow },
    { kind: "marked not on hand", at: fixedNow },
  ]);
});

test("a tap on a staple that is on hand flags it out: Kitchen says it is on the shopping list, and Shopping has it to buy with nothing planned", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.tapOnKitchen("soy-sauce");
  assert.deepEqual(kitchenGroups(await backofficeApp.page("/kitchen")).onHand, [
    "✓ soy sauce asian-grocer",
  ]);
  await backofficeApp.tapOnKitchen("soy-sauce");
  const { onHand, notOnHand } = kitchenGroups(await backofficeApp.page("/kitchen"));
  assert.deepEqual(onHand, []);
  assert.deepEqual(
    notOnHand.filter((line) => line.includes("on the shopping list")),
    ["soy sauce on the shopping list · asian-grocer"],
  );
  assert.deepEqual(shopsShown(await backofficeApp.page("/shopping")), [
    { shop: "asian-grocer 1 to buy", toBuy: ["soy sauce"], onHand: [] },
  ]);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), ["marked on hand", "flagged out"]);
});

test("Kitchen has the name filter outside its forms, and every line in its groups carries its name in lower case for it", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.tapOnKitchen("cabbage");
  const page = await backofficeApp.page("/kitchen");
  assert.match(
    page.split("<form")[0],
    /<input type="search" data-filter aria-label="Filter ingredients by name"/,
  );
  const names = [...page.matchAll(/<li data-name="([^"]*)"[^>]*>/g)].map(([, name]) => name);
  assert.equal(names.length, 35);
  assert.equal(names[0], "cabbage", "on hand");
  assert.ok(names.includes("mayonnaise"), "not on hand");
  assert.ok(names.includes("water"), "no shop");
});

test("a tap on Kitchen that changes nothing, or that evey can't use, logs nothing", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/kitchen/taps", { tap: "put-on cabbage" });
  for (const tap of [
    "put-on cabbage",
    "take-out soy-sauce",
    "take-out water",
    "put-on no-such-ingredient",
    "put-on",
    "toggle cabbage",
    "",
  ]) {
    assert.equal((await backofficeApp.post("/kitchen/taps", { tap })).status, 303, tap);
  }
  assert.equal((await backofficeApp.post("/kitchen/taps", {})).status, 303);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), ["marked on hand"]);
  assert.deepEqual(backofficeApp.store.flaggedOut(), []);
});

test("a tick made at the shop before a tap on Kitchen does not override it when it is sent after", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.tapOnKitchen("cabbage");
  await backofficeApp.tapOnKitchen("cabbage");
  await backofficeApp.postTaps(tapAt("tick cabbage", hoursAgo(1)));
  assert.equal(backofficeApp.store.onHand("cabbage", "2026-12-06"), false);
});

test("a tap on Kitchen that changes nothing still outdates an older tap sent later from the shop", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.postTaps(tapAt("tick cabbage", hoursAgo(3)));
  await backofficeApp.post("/kitchen/taps", { tap: "put-on cabbage" });
  await backofficeApp.postTaps(tapAt("untick cabbage", hoursAgo(1)));
  assert.equal(backofficeApp.store.onHand("cabbage", "2026-12-06"), true);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), ["tick"]);
});

test("Kitchen and Shopping no longer have on hand what a session used that lapsed with no one looking", async () => {
  for (const path of ["/kitchen", "/shopping"]) {
    const backofficeApp = freshBackoffice();
    await backofficeApp.post("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "1" });
    await backofficeApp.postTaps(tapAt("tick ginger", hoursAgo(20)));
    backofficeApp.store.saveSession({
      recipeId: "fixture-ginger-pork-bowl",
      stepsDone: [],
      roundsDone: 0,
      idleFrom: hoursAgo(14),
    });
    const page = await backofficeApp.page(path);
    assert.doesNotMatch(page, /On hand \([1-9]/, path);
  }
});

test("a tap on Kitchen posted from another site is refused", async () => {
  const response = await backoffice.request("/kitchen/taps", {
    method: "POST",
    headers: { Origin: "https://elsewhere.example" },
    body: new URLSearchParams({ tap: "put-on cabbage" }),
  });
  assert.equal(response.status, 403);
  assert.equal(store.onHand("cabbage", "2026-12-06"), false);
});

function equipmentGroup(page: string) {
  const { count, lines } = foldShown("equipment", page);
  assert.equal(count, 11);
  assert.equal(lines.length, 11);
  return lines;
}

function foldShown(id: string, page: string) {
  const [, count, content] =
    page.match(
      new RegExp(
        `<details id="${id}"><summary>[^<]*<span class="count">(\\d+)<[\\s\\S]*?</summary>([\\s\\S]*?)</details>`,
      ),
    ) ?? assert.fail(`no fold ${id}`);
  return { count: Number(count), lines: linesShown(`<main>${content}</main>`) };
}

const untouchedCounts = [
  "air fryer − 1 +",
  "burners − 4 +",
  "fryer − 1 +",
  "frying pan − 1 +",
  "microwave − 1 +",
  "oven − 1 +",
  "pot − 1 +",
  "rice cooker − 1 +",
  "small pot − 1 +",
];
const withCounts = (changed: Record<string, number>) =>
  untouchedCounts.map((line) => {
    const [name] = line.split(" − ");
    return name in changed ? `${name} − ${changed[name]} +` : line;
  });

test("in a new store Kitchen has 1 of each equipment kind and 4 burners, and every utensil a recipe names as owned, each once and by name", async () => {
  assert.deepEqual(equipmentGroup(await freshBackoffice().page("/kitchen")), [
    ...untouchedCounts,
    "✓ grater",
    "✓ wooden spatula",
  ]);
});

test("a store from before the counts opens with each kind it had as not owned at 0 and the rest at 1, its utensils as they were, and opens again as it was left", async () => {
  const storePath = freshStorePath();
  openLiveOrFixtureStore(undefined, storePath).close();
  execFileSync("sqlite3", [
    storePath,
    `DROP TABLE kitchen_counts;
    INSERT INTO not_owned (name) VALUES ('small pot'), ('oven'), ('grater');`,
  ]);
  const withSmallPots = (count: number) => [
    ...withCounts({ oven: 0, "small pot": count }),
    "grater",
    "✓ wooden spatula",
  ];
  const firstOpening = freshBackoffice(() => fixedNow, storePath);
  assert.deepEqual(equipmentGroup(await firstOpening.page("/kitchen")), withSmallPots(0));
  assert.deepEqual(inputKindsLogged(firstOpening.store), []);
  await firstOpening.pressOnCount("small-pot", "One more");
  firstOpening.store.close();
  const secondOpening = freshBackoffice(() => fixedNow, storePath);
  assert.deepEqual(equipmentGroup(await secondOpening.page("/kitchen")), withSmallPots(1));
});

test("a press on a count changes that one by 1, each logged once, and none goes below 0", async () => {
  const backofficeApp = freshBackoffice();
  const countsShown = async () =>
    equipmentGroup(await backofficeApp.page("/kitchen")).slice(0, untouchedCounts.length);
  const response = await backofficeApp.pressOnCount("small-pot", "One more");
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/kitchen");
  assert.deepEqual(await countsShown(), withCounts({ "small pot": 2 }));
  await backofficeApp.pressOnCount("burners", "One fewer");
  await backofficeApp.pressOnCount("oven", "One fewer");
  assert.deepEqual(await countsShown(), withCounts({ "small pot": 2, burners: 3, oven: 0 }));
  await assert.rejects(backofficeApp.pressOnCount("oven", "One fewer"), /oven/);
  assert.deepEqual(
    backofficeApp.store.inputsSince(new Date(0)),
    Array(3).fill({ kind: "count changed", at: fixedNow }),
  );
});

test("a count evey can't use is refused, one saved unchanged is not, and neither changes nor logs anything", async () => {
  const backofficeApp = freshBackoffice();
  const refusedFields: Record<string, string>[] = [
    ...["-1", "1.5", "two", "", " ", "1e1", "0x2", "9".repeat(20)].map((count) => ({
      counted: "pot",
      count,
    })),
    { counted: "pot" },
    { counted: "small pot", count: "2" },
    { counted: "grater", count: "2" },
    { counted: "constructor", count: "2" },
    { count: "2" },
  ];
  for (const fields of refusedFields) {
    const response = await backofficeApp.post("/kitchen/counts", fields);
    assert.equal(response.status, 400, JSON.stringify(fields));
  }
  for (const [counted, count] of [
    ["pot", "1"],
    ["burners", "4"],
  ]) {
    assert.equal((await backofficeApp.post("/kitchen/counts", { counted, count })).status, 303);
  }
  const shown = equipmentGroup(await backofficeApp.page("/kitchen"));
  assert.deepEqual(shown.slice(0, untouchedCounts.length), untouchedCounts);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), []);
});

test("a tap marks a utensil not owned and a second tap marks it owned again, each logged once", async () => {
  const backofficeApp = freshBackoffice();
  const utensilsShown = async () =>
    equipmentGroup(await backofficeApp.page("/kitchen")).slice(untouchedCounts.length);
  const response = await backofficeApp.tapOnEquipment("grater");
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/kitchen");
  assert.deepEqual(await utensilsShown(), ["grater", "✓ wooden spatula"]);
  await backofficeApp.tapOnEquipment("grater");
  assert.deepEqual(await utensilsShown(), ["✓ grater", "✓ wooden spatula"]);
  assert.deepEqual(backofficeApp.store.inputsSince(new Date(0)), [
    { kind: "marked not owned", at: fixedNow },
    { kind: "marked owned", at: fixedNow },
  ]);
});

const cucumberPickle = ["cucumber", "salt"];
const plainRice = ["rice", "kombu"];
const misoSoup = ["tofu", "miso"];
const porkBowl = ["pork-shoulder", "ginger", "soy-sauce", "mirin", "neutral-oil", "salt"];
const pancake = [
  "flour",
  "egg",
  "cabbage",
  "chicken-thigh",
  "neutral-oil",
  "okonomi-sauce",
  "mayonnaise",
];

async function weekWithOnHand(...ingredientKeys: string[]) {
  const backofficeApp = freshBackoffice();
  for (const key of new Set(ingredientKeys)) await backofficeApp.tapOnKitchen(key);
  return backofficeApp;
}

test("a recipe that needs something not owned is in neither of the first two groups with everything on hand, and comes after the recipes that need nothing", async () => {
  const backofficeApp = await weekWithOnHand(...porkBowl, ...plainRice);
  await backofficeApp.tapOnEquipment("grater");
  await backofficeApp.pressOnCount("rice-cooker", "One fewer");
  assert.deepEqual(pickerGroups(await backofficeApp.page("/week")), {
    "Can cook now": [],
    "One item away": ["Quick cucumber pickle | needs cucumber"],
    "The rest": [
      "Tofu miso soup | 2 to buy",
      "Chicken and cabbage pancake | 6 to buy",
      "Ginger pork rice bowl | needs: grater",
      "Plain rice | needs: rice cooker",
      "Chicken and vegetable curry | 17 to buy | needs: grater",
    ],
  });
});

test("an ingredient on two lines counts once, and one with no shop is never missing", async () => {
  const backofficeApp = await weekWithOnHand("salt", ...misoSoup);
  importWithLineTwice(backofficeApp, cucumberId, "cucumber");
  const groups = pickerGroups(await backofficeApp.page("/week"));
  assert.deepEqual(groups["One item away"], ["Quick cucumber pickle | needs cucumber"]);
  assert.deepEqual(groups["Can cook now"], ["Tofu miso soup"], "its water has no shop");
});

function markOptional(
  { store: freshStore }: { store: Store },
  recipeId: string,
  ...lineIds: string[]
) {
  const recipe = freshStore.recipe(recipeId) ?? assert.fail(recipeId);
  const ingredients = recipe.source.ingredients.map((line) =>
    lineIds.includes(line.id) ? { ...line, optional: true } : line,
  );
  const marked = { ...recipe, source: { ...recipe.source, ingredients } };
  assert.deepEqual(freshStore.importRecipe(marked), []);
}

test("a dish that lacks only optional ingredients can be cooked now, and its picker row and planned line name what it goes without", async () => {
  const [cucumber] = cucumberPickle;
  const backofficeApp = await weekWithOnHand(cucumber, ...misoSoup);
  markOptional(backofficeApp, cucumberId, "salt");
  await backofficeApp.post("/plan", { recipe: cucumberId, multiplier: "1" });
  const week = await backofficeApp.page("/week");
  assert.deepEqual(pickerGroups(week)["Can cook now"], ["Quick cucumber pickle", "Tofu miso soup"]);
  assert.match(week, /<span class="quiet">without salt · 2 steps<\/span>/);
  assert.deepEqual(await planNeeds(backofficeApp), [
    "Quick cucumber pickle | can cook now · without salt",
  ]);
  await backofficeApp.tapOnKitchen(cucumber);
  assert.match(
    await backofficeApp.page("/week"),
    /<span class="quiet">needs cucumber · without salt · 2 steps<\/span>/,
  );
  assert.deepEqual(await planNeeds(backofficeApp), [
    "Quick cucumber pickle | needs cucumber · without salt",
  ]);
});

test("an ingredient on two lines of a recipe, one of them optional, counts as needed", async () => {
  const backofficeApp = await weekWithOnHand("salt");
  importWithLineTwice(backofficeApp, cucumberId, "cucumber");
  markOptional(backofficeApp, cucumberId, "second-cucumber");
  const week = await backofficeApp.page("/week");
  assert.deepEqual(pickerGroups(week)["One item away"], ["Quick cucumber pickle | needs cucumber"]);
  assert.doesNotMatch(week, /without cucumber/);
});

test("Shopping marks an optional ingredient, and no longer once another planned recipe needs it", async () => {
  const backofficeApp = freshBackoffice();
  markOptional(backofficeApp, cucumberId, "salt");
  await backofficeApp.post("/plan", { recipe: cucumberId, multiplier: "1" });
  const saltLine = async () =>
    linesOf(await backofficeApp.page("/shopping"), "supermarket").toBuy.find((line) =>
      line.startsWith("salt"),
    );
  assert.equal(await saltLine(), "salt optional 1 tsp");
  await backofficeApp.post("/plan", { recipe: porkId, multiplier: "1" });
  assert.equal(await saltLine(), "salt 1 tsp");
});

test("a sub-recipe's dish is never missing, even one a shop sells", async () => {
  const backofficeApp = await weekWithOnHand(...porkBowl);
  backofficeApp.store.putIngredient({
    key: "cooked-rice",
    name: "cooked rice",
    owner: { shop: "supermarket", staple: false },
  });
  assert.deepEqual(pickerGroups(await backofficeApp.page("/week"))["Can cook now"], [
    "Ginger pork rice bowl",
  ]);
});

test("food a planned recipe uses still counts for the others", async () => {
  const backofficeApp = await weekWithOnHand(...porkBowl, ...cucumberPickle);
  const bothRecipes = ["Quick cucumber pickle", "Ginger pork rice bowl"];
  assert.deepEqual(pickerGroups(await backofficeApp.page("/week"))["Can cook now"], bothRecipes);
  await backofficeApp.post("/plan", { recipe: porkId, multiplier: "6" });
  const pageWithPlan = await backofficeApp.page("/week");
  assert.deepEqual(planListed(pageWithPlan), ["Ginger pork rice bowl ×6"]);
  assert.deepEqual(pickerGroups(pageWithPlan)["Can cook now"], bothRecipes);
});

test("each chip filters all three groups, a group after the first with no recipe that fits is left out, and + plans from each group", async () => {
  const backofficeApp = await weekWithOnHand(
    ...cucumberPickle,
    ...plainRice,
    ...porkBowl.filter((key) => key !== "mirin"),
    ...pancake.filter((key) => key !== "egg"),
  );
  const pancakeRecipe =
    backofficeApp.store.recipe("fixture-chicken-cabbage-pancake") ?? assert.fail("no pancake");
  backofficeApp.store.importRecipe({
    ...pancakeRecipe,
    additions: { ...pancakeRecipe.additions, handsOnMinutes: 35 },
  });
  const [pickle, rice] = ["Quick cucumber pickle", "Plain rice"];
  const [porkAway, pancakeAway] = [
    "Ginger pork rice bowl | needs mirin",
    "Chicken and cabbage pancake | needs egg",
  ];
  const [soup, curry] = ["Tofu miso soup | 2 to buy", "Chicken and vegetable curry | 16 to buy"];
  const groupsUpTo30Min = {
    "Can cook now": [pickle],
    "One item away": [porkAway],
    "The rest": [soup],
  };
  const allGroups = {
    "Can cook now": [pickle, rice],
    "One item away": [porkAway, pancakeAway],
    "The rest": [soup, curry],
  };
  const groupsWithin = async (within: string) =>
    pickerGroups(await backofficeApp.page(`/week?within=${within}`));
  assert.deepEqual(await groupsWithin("20"), groupsUpTo30Min);
  assert.deepEqual(await groupsWithin("30"), groupsUpTo30Min);
  assert.deepEqual(await groupsWithin("45"), { ...allGroups, "The rest": [soup] });
  assert.deepEqual(await groupsWithin("60"), allGroups);
  assert.deepEqual(pickerGroups(await backofficeApp.page("/week")), allGroups);

  const [, picker] = (await backofficeApp.page("/week?within=20")).split('id="picker"');
  for (const [, recipe, multiplier] of picker.matchAll(
    /name="recipe" value="(.*?)">[\s\S]*?name="multiplier" value="(\d)"/g,
  )) {
    await backofficeApp.post("/plan", { recipe, multiplier });
  }
  assert.deepEqual(planListed(await backofficeApp.page("/week")), [
    "Quick cucumber pickle ×1",
    "Ginger pork rice bowl ×1",
    "Tofu miso soup ×1",
  ]);

  for (const key of ["egg", "mirin"]) await backofficeApp.tapOnKitchen(key);
  assert.deepEqual(Object.keys(await groupsWithin("20")), ["Can cook now", "The rest"]);
});

test("while no recipe can be cooked now Week's first group links to Kitchen; once one can the link is gone, and under a chip that hides it the group says nothing fits the time", async () => {
  const backofficeApp = freshBackoffice();
  const firstGroup = async (path: string) => {
    const [, picker] = (await backofficeApp.page(path)).split('id="picker"');
    const [group] = picker.split("</section>");
    return { group, linksToKitchen: group.includes('href="/kitchen"') };
  };
  for (const path of ["/week", "/week?within=20"]) {
    const { group, linksToKitchen } = await firstGroup(path);
    assert.match(group, /<h2>Can cook now<\/h2>\s*<p[^>]*>No recipe has everything it needs/, path);
    assert.ok(linksToKitchen, path);
  }

  for (const key of plainRice) await backofficeApp.tapOnKitchen(key);
  const withRice = await firstGroup("/week");
  assert.match(withRice.group, /Plain rice/);
  assert.doesNotMatch(withRice.group, /No recipe has/);
  assert.equal(withRice.linksToKitchen, false);

  const underChip = await firstGroup("/week?within=20");
  assert.match(
    underChip.group,
    /<h2>Can cook now<\/h2>\s*<p[^>]*>Nothing you can cook now fits 20 min\./,
  );
  assert.doesNotMatch(underChip.group, /No recipe has/);
  assert.equal(underChip.linksToKitchen, false);
});

async function planNeeds(app: { page: (path: string) => Promise<string> }, within = "any") {
  const [plan] = (await app.page(`/week?within=${within}`)).split("Pick recipes");
  return [...plan.matchAll(/<li class="planned"[\s\S]*?<\/a>/g)].map(([line]) => {
    const [name, _estimate, ...needs] = [...line.matchAll(/<span[^>]*>(.*?)</g)].map(
      ([, shown]) => shown,
    );
    return [name, ...needs].join(" | ");
  });
}

test("a planned dish goes from what is to buy to can cook now as food is ticked, whatever chip is chosen", async () => {
  const [flour, egg, cabbage, ...otherKeys] = pancake;
  const backofficeApp = await weekWithOnHand(...otherKeys);
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "1" });
  await backofficeApp.post("/plan", {
    recipe: "fixture-chicken-cabbage-pancake",
    multiplier: "2",
  });
  const assertPlanNeeds = async (riceNeeds: string, pancakeNeeds: string) => {
    for (const within of ["20", "60", "any"]) {
      assert.deepEqual(
        await planNeeds(backofficeApp, within),
        [`Plain rice | ${riceNeeds}`, `Chicken and cabbage pancake | ${pancakeNeeds}`],
        within,
      );
    }
  };
  await assertPlanNeeds("2 to buy", "3 to buy");
  await backofficeApp.tapOnKitchen(flour);
  await backofficeApp.tapOnKitchen(egg);
  await assertPlanNeeds("2 to buy", "needs cabbage");
  await backofficeApp.tapOnKitchen(cabbage);
  await assertPlanNeeds("2 to buy", "can cook now");
  for (const key of plainRice) await backofficeApp.tapOnKitchen(key);
  await assertPlanNeeds("can cook now", "can cook now");
});

test("a planned dish that needs something not owned says what, with what is to buy if anything is, and never can cook now", async () => {
  const backofficeApp = await weekWithOnHand(...porkBowl);
  await backofficeApp.post("/plan", { recipe: porkId, multiplier: "1" });
  assert.deepEqual(await planNeeds(backofficeApp), ["Ginger pork rice bowl | can cook now"]);
  await backofficeApp.tapOnEquipment("grater");
  assert.deepEqual(await planNeeds(backofficeApp), ["Ginger pork rice bowl | needs: grater"]);
  await backofficeApp.tapOnKitchen("mirin");
  assert.deepEqual(await planNeeds(backofficeApp), [
    "Ginger pork rice bowl | 1 to buy | needs: grater",
  ]);
});

async function needsShown(app: { page: (path: string) => Promise<string> }, freshStore: Store) {
  const [, picker] = (await app.page("/week")).split("Pick recipes");
  const onPicker = picker.split("<li ").flatMap((line) => {
    const [, name] = line.match(/<span class="name">(.*?)</) ?? [];
    const [, needs] = line.match(/>needs: (.*?)</) ?? [];
    return needs === undefined ? [] : [`${name}: ${needs}`];
  });
  const onPages: string[] = [];
  for (const { id, source } of freshStore.recipes()) {
    const needsLine = linesShown(await app.page(`/recipes/${id}`)).find((line) =>
      line.startsWith("needs: "),
    );
    if (needsLine) onPages.push(`${source.name.english}: ${needsLine.slice("needs: ".length)}`);
  }
  return { onPicker: onPicker.sort(), onPages: onPages.sort() };
}

test("every recipe that names an item not owned, and no other, says it needs it on Week's picker and on its page", async () => {
  const backofficeApp = freshBackoffice();
  const { store: freshStore } = backofficeApp;
  assert.deepEqual(await needsShown(backofficeApp, freshStore), { onPicker: [], onPages: [] });

  await backofficeApp.tapOnEquipment("grater");
  const needGrater = ["Chicken and vegetable curry: grater", "Ginger pork rice bowl: grater"];
  assert.deepEqual(await needsShown(backofficeApp, freshStore), {
    onPicker: needGrater,
    onPages: needGrater,
  });

  await backofficeApp.pressOnCount("pot", "One fewer");
  await backofficeApp.pressOnCount("small-pot", "One fewer");
  const needMore = [
    "Chicken and vegetable curry: pot · grater",
    "Ginger pork rice bowl: grater",
    "Tofu miso soup: small pot",
  ];
  assert.deepEqual(await needsShown(backofficeApp, freshStore), {
    onPicker: needMore,
    onPages: needMore,
  });

  await backofficeApp.pressOnCount("pot", "One more");
  await backofficeApp.post("/kitchen/counts", { counted: "small-pot", count: "2" });
  assert.deepEqual(await needsShown(backofficeApp, freshStore), {
    onPicker: needGrater,
    onPages: needGrater,
  });
});

test("a recipe that fries needs the fryer, unless it carries an air-fryer note and the air fryer is owned", async () => {
  const backofficeApp = freshBackoffice();
  const { store: freshStore } = backofficeApp;
  for (const id of ["fixture-chicken-cabbage-pancake", "fixture-ginger-pork-bowl"]) {
    const recipe = freshStore.recipe(id) ?? assert.fail(id);
    const steps = recipe.source.steps.map((step) =>
      step.equipment ? { ...step, equipment: ["fryer"] } : step,
    );
    assert.deepEqual(
      freshStore.importRecipe({ ...recipe, source: { ...recipe.source, steps } }),
      [],
    );
  }
  const withNote = "Chicken and cabbage pancake: fryer";
  const withoutNote = "Ginger pork rice bowl: fryer";
  const shownOnBoth = (...needs: string[]) => ({ onPicker: needs, onPages: needs });

  await backofficeApp.pressOnCount("air-fryer", "One fewer");
  assert.deepEqual(await needsShown(backofficeApp, freshStore), shownOnBoth());
  await backofficeApp.pressOnCount("fryer", "One fewer");
  assert.deepEqual(await needsShown(backofficeApp, freshStore), shownOnBoth(withNote, withoutNote));
  await backofficeApp.pressOnCount("air-fryer", "One more");
  assert.deepEqual(await needsShown(backofficeApp, freshStore), shownOnBoth(withoutNote));
});

test("a tap on a utensil that changes nothing, or that evey can't use, logs nothing", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/kitchen/equipment", { tap: "not-owned grater" });
  for (const tap of [
    "not-owned grater",
    "owned wooden spatula",
    "not-owned oven",
    "not-owned no such item",
    "not-owned",
    "toggle grater",
    "",
  ]) {
    assert.equal((await backofficeApp.post("/kitchen/equipment", { tap })).status, 303, tap);
  }
  assert.equal((await backofficeApp.post("/kitchen/equipment", {})).status, 303);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), ["marked not owned"]);
});

test("a tap on a utensil or a count posted from another site is refused", async () => {
  const equipmentBefore = equipmentGroup(await (await backoffice.request("/kitchen")).text());
  for (const [path, fields] of [
    ["/kitchen/equipment", "tap=not-owned+grater"],
    ["/kitchen/counts", "counted=pot&count=2"],
  ]) {
    const response = await backoffice.request(path, {
      method: "POST",
      headers: { Origin: "https://elsewhere.example" },
      body: new URLSearchParams(fields),
    });
    assert.equal(response.status, 403, path);
  }
  assert.deepEqual(
    equipmentGroup(await (await backoffice.request("/kitchen")).text()),
    equipmentBefore,
  );
});

// An ingredient's form as a browser would post it, with the given fields changed.
async function editOnKitchen(
  { page, post }: ReturnType<typeof freshBackoffice>,
  ingredientKey: string,
  changes: Record<string, string> = {},
) {
  const [, path] =
    (await page("/kitchen")).match(
      new RegExp(`<a [^>]*href="(/kitchen/ingredients/${ingredientKey})"`),
    ) ?? assert.fail(`no way to edit ${ingredientKey}`);
  return post(path, { ...formFields(await page(path)), ...changes });
}

function formFields(page: string) {
  const inputs = [...page.matchAll(/<input type="(?:text|number)" name="([\w.]+)" value="(.*?)"/g)];
  const selects = [...page.matchAll(/<select name="(\w+)">(.*?)<\/select>/g)].map(
    ([, name, options]) => [name, name, options.match(/value="([^"]*)" selected/)?.[1] ?? ""],
  );
  const longTexts = [...page.matchAll(/<textarea name="([\w.]+)"[^>]*>([^<]*)</g)];
  return Object.fromEntries(
    [...inputs, ...selects, ...longTexts].map(([, name, value]) => [name, value]),
  );
}

test("an ingredient's form saves its kind, shelf life and shop, and Kitchen and Shopping show them", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "1" });
  const page = await backofficeApp.page("/kitchen/ingredients/ginger");
  assert.deepEqual(formFields(page), {
    catalanName: "",
    spanishName: "",
    kind: "fresh",
    shelfLifeDays: "",
    shop: "market",
  });
  const response = await editOnKitchen(backofficeApp, "ginger", {
    kind: "staple",
    shelfLifeDays: "20",
    shop: "asian-grocer",
  });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/kitchen");
  assert.deepEqual(formFields(await backofficeApp.page("/kitchen/ingredients/ginger")), {
    catalanName: "",
    spanishName: "",
    kind: "staple",
    shelfLifeDays: "20",
    shop: "asian-grocer",
  });
  assert.ok(
    kitchenGroups(await backofficeApp.page("/kitchen")).notOnHand.includes("ginger asian-grocer"),
  );
  const shoppingPage = await backofficeApp.page("/shopping");
  assert.deepEqual(linesOf(shoppingPage, "asian-grocer").toBuy, [
    "ginger 1 knob",
    "mirin 2 tbsp",
    "soy sauce 2 tbsp",
  ]);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), ["recipe planned", "ingredient edited"]);
});

// Stands in for an older store, whose owner halves hold a shelf name.
function keepShelfNames(keptIn: Store) {
  for (const ingredient of keptIn.ingredients()) {
    if (ingredient.owner === undefined) continue;
    const owner = { ...ingredient.owner, shelfName: `Shelf label ${ingredient.key}` };
    keptIn.putIngredient({ ...ingredient, owner });
  }
}

test("no page shows a shelf name an older store holds", async () => {
  const backofficeApp = freshBackoffice();
  keepShelfNames(backofficeApp.store);
  const recipeIds = backofficeApp.store.recipes().map(({ id }) => id);
  for (const recipeId of recipeIds) {
    await backofficeApp.post("/plan", { recipe: recipeId, multiplier: "1" });
  }
  await backofficeApp.tapOnKitchen("ginger");
  const paths = [
    ...sectionPaths,
    "/recipes/add",
    ...recipeIds.map((id) => `/recipes/${id}`),
    ...backofficeApp.store.ingredients().map(({ key }) => `/kitchen/ingredients/${key}`),
  ];
  for (const path of paths) {
    const shown = await backofficeApp.page(path);
    assert.match(shown, /<nav>/, path);
    assert.doesNotMatch(shown, /shelf (label|name)/i, path);
  }
  for (const [pasted, shownInReview] of [
    [JSON.stringify(toastDocument()), "<span>butter "],
    [pastedWithTwoNewIngredients(), "New to evey"],
  ]) {
    const review = await (await backofficeApp.post("/recipes/review", { pasted })).text();
    assert.ok(review.includes(shownInReview), shownInReview);
    assert.doesNotMatch(review, /shelf (label|name)/i);
  }
});

test("saving an ingredient leaves a shelf name an older store holds where it is, and saving it unchanged logs nothing", async () => {
  const backofficeApp = freshBackoffice();
  keepShelfNames(backofficeApp.store);
  await editOnKitchen(backofficeApp, "egg");
  assert.deepEqual(inputKindsLogged(backofficeApp.store), []);
  await editOnKitchen(backofficeApp, "egg", { kind: "staple", shelfLifeDays: "", shop: "" });
  assert.deepEqual(inputKindsLogged(backofficeApp.store), ["ingredient edited"]);
  assert.deepEqual(backofficeApp.store.ingredient("egg")?.owner, {
    staple: true,
    shelfName: "Shelf label egg",
  });
});

test("an ingredient's form saved unchanged logs nothing", async () => {
  const backofficeApp = freshBackoffice();
  for (const ingredientKey of ["egg", "water"]) {
    const path = `/kitchen/ingredients/${ingredientKey}`;
    await backofficeApp.post(path, formFields(await backofficeApp.page(path)));
  }
  assert.deepEqual(inputKindsLogged(backofficeApp.store), []);
});

test("a shelf life of 14 days keeps a fresh ingredient on hand through the fourteenth day, and one left empty takes the default", async () => {
  let now = new Date("2026-12-05T18:30:00Z");
  const backofficeApp = freshBackoffice(() => now);
  const onHandLines = async () => kitchenGroups(await backofficeApp.page("/kitchen")).onHand;
  await backofficeApp.tapOnKitchen("cabbage");
  await editOnKitchen(backofficeApp, "cabbage", { shelfLifeDays: "14" });
  now = new Date("2026-12-19T18:30:00Z");
  assert.deepEqual(await onHandLines(), ["✓ cabbage market until Sat"]);
  now = new Date("2026-12-20T18:30:00Z");
  assert.deepEqual(await onHandLines(), []);
  await editOnKitchen(backofficeApp, "cabbage", { shelfLifeDays: "" });
  await backofficeApp.tapOnKitchen("cabbage");
  assert.deepEqual(await onHandLines(), ["✓ cabbage market until Fri"]);
});

test("an ingredient's form evey can't use is refused, and changes and logs nothing", async () => {
  const backofficeApp = freshBackoffice();
  const held = backofficeApp.store.ingredient("cabbage");
  const refusedChanges: Record<string, string>[] = [
    { shelfLifeDays: "0" },
    { shelfLifeDays: "1.5" },
    { shelfLifeDays: "366" },
    { shelfLifeDays: "two" },
    { shop: "no-such-shop" },
    { kind: "frozen" },
  ];
  for (const changes of refusedChanges) {
    const response = await editOnKitchen(backofficeApp, "cabbage", changes);
    assert.equal(response.status, 400, JSON.stringify(changes));
  }
  assert.equal((await backofficeApp.post("/kitchen/ingredients/cabbage", {})).status, 400);
  assert.deepEqual(backofficeApp.store.ingredient("cabbage"), held);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), []);
});

// The form behind Kitchen's Add an ingredient as a browser would post it, with the given fields changed.
async function addOnKitchen(
  { page, post }: ReturnType<typeof freshBackoffice>,
  changes: Record<string, string>,
) {
  const [, formPath] =
    (await page("/kitchen")).match(/<a [^>]*href="([^"]*)">Add an ingredient</) ??
    assert.fail("no way to add an ingredient");
  const form = await page(formPath);
  const [, action] = form.match(/<form method="post" action="([^"]*)"/) ?? assert.fail("no form");
  return post(action, { ...formFields(form), ...changes });
}

test("Add an ingredient adds a food with the kind and shop given, on hand from that day", async () => {
  let now = fixedNow;
  const backofficeApp = freshBackoffice(() => now);
  const { store, page } = backofficeApp;
  const response = await addOnKitchen(backofficeApp, {
    name: " Black  Olives ",
    kind: "fresh",
    shop: "market",
  });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/kitchen");
  await addOnKitchen(backofficeApp, { name: "crème fraîche", kind: "staple", shop: "supermarket" });
  await addOnKitchen(backofficeApp, { name: "tap ice", shop: "" });
  assert.deepEqual(kitchenGroups(await page("/kitchen")).onHand, [
    "✓ Black Olives market until Fri",
    "✓ crème fraîche supermarket",
  ]);
  assert.ok(foldShown("no-shop", await page("/kitchen")).lines.includes("tap ice ›"));
  assert.deepEqual(store.ingredient("black-olives"), {
    key: "black-olives",
    name: "Black Olives",
    owner: { staple: false, shop: "market" },
  });
  now = new Date(fixedNow.getTime() + 6 * dayMs);
  assert.deepEqual(kitchenGroups(await page("/kitchen")).onHand, ["✓ crème fraîche supermarket"]);
  assert.ok(foldShown("no-recipe", await page("/kitchen")).lines.includes("Black Olives market ›"));
  assert.deepEqual(inputKindsLogged(store), Array(3).fill("ingredient added"));
});

test("Add an ingredient opens as fresh food from the first shop, and as always on hand with no shops", async () => {
  const form = await freshBackoffice().page("/kitchen/add");
  assert.deepEqual(formFields(form), { kind: "fresh", shop: "supermarket" });
  const emptyStore = openStore(freshStorePath());
  const { backoffice: withNoShops } = createApp(renderer, emptyStore, () => fixedNow);
  const formWithNoShops = await (await withNoShops.request("/kitchen/add")).text();
  assert.deepEqual(formFields(formWithNoShops), { kind: "fresh", shop: "" });
  emptyStore.close();
});

test("a name evey has, added on Kitchen in any letter case and with or without its dashes, puts that ingredient on hand and adds none", async () => {
  const backofficeApp = freshBackoffice();
  const { store, page } = backofficeApp;
  const held = store.ingredients();
  const namesTyped = ["CABBAGE", "neutral  Oil", "Chicken stock", "Short grain rice", "water"];
  for (const name of [...namesTyped, "cabbage"]) {
    const response = await addOnKitchen(backofficeApp, { name, kind: "staple" });
    assert.equal(response.status, 303, name);
  }
  assert.deepEqual(kitchenGroups(await page("/kitchen")).onHand, [
    "✓ cabbage market until Fri",
    "✓ chicken stock granules supermarket",
    "✓ neutral oil supermarket",
    "✓ short-grain rice asian-grocer",
  ]);
  assert.deepEqual(store.ingredients(), held);
  assert.deepEqual(inputKindsLogged(store), Array(4).fill("marked on hand"));
});

test("Add an ingredient with no name, or a kind or shop it doesn't offer, changes and logs nothing", async () => {
  const backofficeApp = freshBackoffice();
  const { store } = backofficeApp;
  const held = store.ingredients();
  const refusedChanges: Record<string, string>[] = [
    { name: "" },
    { name: "  " },
    { name: "?!" },
    { name: "miso 白" },
    { name: "olives", kind: "frozen" },
    { name: "olives", shop: "no-such-shop" },
    { name: "cabbage", shop: "no-such-shop" },
  ];
  for (const changes of refusedChanges) {
    const response = await addOnKitchen(backofficeApp, changes);
    assert.equal(response.status, 400, JSON.stringify(changes));
    assert.match(await response.text(), /href="\/kitchen">Back to Kitchen</);
  }
  assert.deepEqual(store.ingredients(), held);
  for (const key of ["cabbage", "miso"]) assert.equal(store.onHand(key, "2026-12-06"), false, key);
  assert.deepEqual(inputKindsLogged(store), []);
});

test("an ingredient evey doesn't know answers 404 with the way back to Kitchen", async () => {
  const backofficeApp = freshBackoffice();
  const path = "/kitchen/ingredients/no-such-ingredient";
  assert.match(await backofficeApp.page(path), /href="\/kitchen">Back to Kitchen</);
  assert.equal((await backofficeApp.post(path, { kind: "fresh" })).status, 404);
});

test("an ingredient whose shop is cleared leaves Shopping, counts as on hand and is among what Kitchen has as always on hand, until it is given one again", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "1" });
  const withNoShop = async () => foldShown("no-shop", await backofficeApp.page("/kitchen"));
  const others = ["cooked rice ›", "water ›"];
  assert.deepEqual(await withNoShop(), { count: 2, lines: others });
  await editOnKitchen(backofficeApp, "ginger", { shop: "" });
  assert.deepEqual(await withNoShop(), {
    count: 3,
    lines: [others[0], "ginger ›", others[1]],
  });
  const { onHand, notOnHand } = kitchenGroups(await backofficeApp.page("/kitchen"));
  assert.ok(![...onHand, ...notOnHand].some((line) => line.includes("ginger")));
  assert.doesNotMatch(await backofficeApp.page("/shopping"), /ginger/);
  assert.match(
    await backofficeApp.page("/recipes/fixture-ginger-pork-bowl"),
    /<span>ginger<\/span><span class="on-hand">/,
  );
  await editOnKitchen(backofficeApp, "ginger", { shop: "market" });
  assert.deepEqual(await withNoShop(), { count: 2, lines: others });
  assert.ok(
    kitchenGroups(await backofficeApp.page("/kitchen")).notOnHand.includes("ginger market"),
  );
  assert.match(await backofficeApp.page("/shopping"), /ginger/);
});

test("a fresh ingredient on hand that is made a staple is still on hand after its old shelf life, and made fresh again it leaves by the day it came in", async () => {
  let now = fixedNow;
  const backofficeApp = freshBackoffice(() => now);
  const onHandLines = async () => kitchenGroups(await backofficeApp.page("/kitchen")).onHand;
  await backofficeApp.tapOnKitchen("cabbage");
  await editOnKitchen(backofficeApp, "cabbage", { kind: "staple" });
  now = new Date(fixedNow.getTime() + 30 * dayMs);
  assert.deepEqual(await onHandLines(), ["✓ cabbage market"]);
  await editOnKitchen(backofficeApp, "cabbage", { kind: "fresh" });
  assert.deepEqual(await onHandLines(), []);
});

test("a fresh ingredient made a staple once its shelf life has run, or once taken out, is neither on hand nor on the shopping list", async () => {
  let now = fixedNow;
  const backofficeApp = freshBackoffice(() => now);
  await backofficeApp.tapOnKitchen("cabbage");
  await backofficeApp.tapOnKitchen("carrot");
  await backofficeApp.tapOnKitchen("carrot");
  await backofficeApp.tapOnKitchen("potato");
  await backofficeApp.tapOnKitchen("tofu");
  await backofficeApp.tapOnKitchen("tofu");
  now = new Date(fixedNow.getTime() + 30 * dayMs);
  await editOnKitchen(backofficeApp, "cabbage", { kind: "staple" });
  await editOnKitchen(backofficeApp, "carrot", { kind: "staple" });
  for (const ingredientKey of ["potato", "tofu"]) {
    await editOnKitchen(backofficeApp, ingredientKey, { shop: "" });
    await editOnKitchen(backofficeApp, ingredientKey, { kind: "staple", shop: "market" });
  }
  const { onHand, notOnHand } = kitchenGroups(await backofficeApp.page("/kitchen"));
  assert.deepEqual(onHand, []);
  assert.ok(notOnHand.includes("cabbage market"));
  assert.ok(notOnHand.includes("carrot market"));
  assert.deepEqual(shopsShown(await backofficeApp.page("/shopping")), []);
});

function shopFields(page: string) {
  return Object.fromEntries(
    [...page.matchAll(/<input type="text" name="(name [^"]+)" value="(.*?)"/g)].map(
      ([, field, name]) => [field, name],
    ),
  );
}

test("a shop is renamed, moved up and added on Kitchen, and Shopping and an ingredient's form follow", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "1" });
  const saveShops = async (changes: Record<string, string>) =>
    backofficeApp.post("/shops", {
      ...shopFields(await backofficeApp.page("/kitchen")),
      ...changes,
    });
  const shopsListed = async () =>
    shopsShown(await backofficeApp.page("/shopping")).map(({ shop }) => shop);
  const response = await saveShops({ "name market": " Fixture stall ", "new shop": "" });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/kitchen");
  assert.deepEqual(await shopsListed(), [
    "supermarket 2 to buy",
    "Fixture stall 2 to buy",
    "asian-grocer 2 to buy",
  ]);
  await saveShops({ "move up": "asian-grocer", "name asian-grocer": "Fixture grocer" });
  await saveShops({ "move up": "asian-grocer" });
  await saveShops({ "move up": "asian-grocer" });
  assert.deepEqual(await shopsListed(), [
    "Fixture grocer 2 to buy",
    "supermarket 2 to buy",
    "Fixture stall 2 to buy",
  ]);
  await saveShops({ "new shop": "Fixture bakery" });
  const shops = backofficeApp.store.shops();
  assert.deepEqual(
    shops.map(({ name }) => name),
    ["Fixture grocer", "supermarket", "Fixture stall", "Fixture bakery"],
  );
  await editOnKitchen(backofficeApp, "ginger", { shop: shops[3].id });
  assert.equal((await shopsListed())[3], "Fixture bakery 1 to buy");
  assert.deepEqual(inputKindsLogged(backofficeApp.store), ["recipe planned", "ingredient edited"]);
});

test("a shop left with no name is refused, and every shop stays as it was", async () => {
  const backofficeApp = freshBackoffice();
  const held = backofficeApp.store.shops();
  const response = await backofficeApp.post("/shops", {
    "name supermarket": "Fixture hall",
    "name market": " ",
    "new shop": "Fixture bakery",
    "move up": "market",
  });
  assert.equal(response.status, 400);
  assert.deepEqual(backofficeApp.store.shops(), held);
});

test("an ingredient or a shop posted from another site is refused", async () => {
  for (const path of ["/kitchen/ingredients/cabbage", "/shops"]) {
    const response = await backoffice.request(path, {
      method: "POST",
      headers: { Origin: "https://elsewhere.example" },
      body: new URLSearchParams({ kind: "staple", "name market": "Fixture stall" }),
    });
    assert.equal(response.status, 403, path);
  }
  assert.equal(store.ingredient("cabbage")?.owner?.staple, false);
  assert.ok(store.shops().some(({ name }) => name === "market"));
});

// The form behind a recipe page's Change link as a browser would post it, with the given fields changed.
async function changeAdditions(
  { page, post }: ReturnType<typeof freshBackoffice>,
  recipeId: string,
  changes: Record<string, string> = {},
) {
  const [, path] =
    (await page(`/recipes/${recipeId}`)).match(/<a [^>]*href="([^"]*)">Change</) ??
    assert.fail(`no way to change ${recipeId}`);
  return post(path, { ...formFields(await page(path)), ...changes });
}

const curryId = "fixture-chicken-vegetable-curry";

test("a recipe's form opens with what evey added, and each addition changed there reads with its new value on the recipe's page and on the form, with the rest of the document as it was", async () => {
  let expected: Record<string, string> = {
    batchRating: "batch hero",
    handsOnMinutes: "30",
    utensils: "wooden spatula, grater",
    airFryerNote: "",
    "keepTime.days": "4",
    "keepTime.note": "Freezes well in portions.",
    servings: "4",
    tip: "",
  };
  const changes: [Record<string, string>, string][] = [
    [{ batchRating: "batch OK" }, "Batch rating: batch OK"],
    [{ handsOnMinutes: "42.5" }, "about 65 min · 42.5 hands-on · batch OK"],
    [{ utensils: "ladle, grater" }, "Utensils: ladle, grater"],
    [{ airFryerNote: "Crisp it at 200 °C." }, "Air fryer: Crisp it at 200 °C."],
    [{ "keepTime.days": "1" }, "Keeps: 1 day. Freezes well in portions."],
    [{ "keepTime.note": "Best the day after." }, "Keeps: 1 day. Best the day after."],
    [{ servings: "6" }, "Servings: 6 at ×1"],
    [{ tip: 'Salt it late & "lightly".' }, "Tip: Salt it late &amp; &quot;lightly&quot;."],
  ];
  const backofficeApp = freshBackoffice();
  const { store, page } = backofficeApp;
  const before = store.recipe(curryId) ?? assert.fail("no curry");
  const formPath = `/recipes/${curryId}/additions`;
  assert.deepEqual(formFields(await page(formPath)), expected);
  for (const [change, shown] of changes) {
    const saved = await changeAdditions(backofficeApp, curryId, change);
    assert.equal(saved.status, 303, shown);
    assert.equal(saved.headers.get("location"), `/recipes/${curryId}`);
    const recipePage = await page(`/recipes/${curryId}`);
    assert.ok(
      linesShown(recipePage).some((line) => line.includes(shown)),
      shown,
    );
    expected = { ...expected, ...change };
    const fields = formFields(await page(formPath));
    assert.deepEqual(
      Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, unescaped(value)])),
      expected,
    );
  }
  const { source, additions } = store.recipe(curryId) ?? assert.fail("no curry");
  assert.deepEqual(source, before.source);
  assert.equal(additions.traditionalVersion, before.additions.traditionalVersion);
});

test("emptying a field removes that addition and nothing else", async () => {
  const everyAddition = {
    batchRating: "batch OK",
    handsOnMinutes: "20",
    utensils: "ladle",
    airFryerNote: "Reheat at 180 °C.",
    "keepTime.days": "2",
    "keepTime.note": "Keep it covered.",
    servings: "3",
    tip: "Rest it a minute.",
  };
  const removals: [string, string[]][] = [
    ["Batch rating", ["batchRating"]],
    ["Utensils", ["utensils"]],
    ["Air fryer", ["airFryerNote"]],
    ["Keeps", ["keepTime.days", "keepTime.note"]],
    ["Servings", ["servings"]],
    ["Tip", ["tip"]],
  ];
  const pancakeId = "fixture-chicken-cabbage-pancake";
  const backofficeApp = freshBackoffice();
  const shownNow = async () => additionsShown(await backofficeApp.page(`/recipes/${pancakeId}`));
  const before = backofficeApp.store.recipe(pancakeId) ?? assert.fail("no pancake");
  for (const [label, names] of removals) {
    await changeAdditions(backofficeApp, pancakeId, everyAddition);
    const shownBefore = await shownNow();
    assert.ok(shownBefore.some((line) => line.startsWith(`${label}: `)));
    const emptied = Object.fromEntries(names.map((name) => [name, " "]));
    assert.equal((await changeAdditions(backofficeApp, pancakeId, emptied)).status, 303);
    assert.deepEqual(
      await shownNow(),
      shownBefore.filter((line) => !line.startsWith(`${label}: `)),
    );
  }
  const { source, additions } = backofficeApp.store.recipe(pancakeId) ?? assert.fail("no pancake");
  assert.deepEqual(source, before.source);
  assert.equal(additions.adaptation, before.additions.adaptation);
});

test("utensils are saved without empty entries or repeats, and Kitchen lists each", async () => {
  const backofficeApp = freshBackoffice();
  await changeAdditions(backofficeApp, porkId, { utensils: "mortar, , grater,mortar" });
  assert.deepEqual(backofficeApp.store.recipe(porkId)?.additions.utensils, ["mortar", "grater"]);
  const { lines } = foldShown("equipment", await backofficeApp.page("/kitchen"));
  assert.deepEqual(lines.slice(-3), ["✓ grater", "✓ mortar", "✓ wooden spatula"]);
});

test("a value the form can't take is refused with the reason, and changes and logs nothing", async () => {
  const backofficeApp = freshBackoffice();
  const held = backofficeApp.store.recipe(porkId);
  const refusals: [Record<string, string>, string][] = [
    [{ handsOnMinutes: "" }, "Hands-on minutes should be a number above 0."],
    [{ handsOnMinutes: "0" }, "Hands-on minutes should be a number above 0."],
    [{ "keepTime.days": "0.5" }, "Days it keeps should be a whole number above 0."],
    [{ batchRating: "batch fine" }, "Batch rating should be batch hero or batch OK or cook fresh."],
    [{ servings: "0" }, "Servings at ×1 should be a number above 0."],
    [{ servings: "two", tip: "Slice it thin." }, "Servings at ×1 should be a number above 0."],
  ];
  for (const [change, reason] of refusals) {
    const refused = await changeAdditions(backofficeApp, porkId, change);
    assert.equal(refused.status, 400, reason);
    assert.ok(linesShown(await refused.text()).includes(reason), reason);
  }
  assert.deepEqual(backofficeApp.store.recipe(porkId), held);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), []);
});

test("a Save that changes an addition logs it once, and one that changes nothing logs nothing", async () => {
  const backofficeApp = freshBackoffice();
  const { store } = backofficeApp;
  const riceId = "fixture-plain-rice";
  const rice = store.recipe(riceId) ?? assert.fail("no rice");
  const withNoUtensils = { ...rice, additions: { ...rice.additions, utensils: [] } };
  assert.deepEqual(store.importRecipe(withNoUtensils), []);
  for (const { id } of store.recipes()) await changeAdditions(backofficeApp, id);
  assert.deepEqual(inputKindsLogged(store), []);
  const change = { tip: "Rinse it.\r\nThen soak it.", servings: "3" };
  await changeAdditions(backofficeApp, riceId, change);
  await changeAdditions(backofficeApp, riceId, change);
  assert.equal(store.recipe(riceId)?.additions.tip, "Rinse it.\nThen soak it.");
  assert.deepEqual(inputKindsLogged(store), ["additions changed"]);
});

test("a Save leaves an addition whose field was not touched exactly as held, a utensil with a comma in its name included", async () => {
  const backofficeApp = freshBackoffice();
  const { store } = backofficeApp;
  const pork = store.recipe(porkId) ?? assert.fail("no pork");
  const oddAdditions = {
    ...pork.additions,
    utensils: ["whisk, or a fork", "grater", "grater"],
    keepTime: { note: "Keep it cold.\nEat it soon." },
    airFryerNote: " Reheat it. ",
  };
  assert.deepEqual(store.importRecipe({ ...pork, additions: oddAdditions }), []);
  await changeAdditions(backofficeApp, porkId);
  assert.deepEqual(inputKindsLogged(store), []);
  await changeAdditions(backofficeApp, porkId, { tip: "Slice it thin." });
  assert.deepEqual(store.recipe(porkId)?.additions, { ...oddAdditions, tip: "Slice it thin." });
  await changeAdditions(backofficeApp, porkId, { utensils: "whisk, fork, grater" });
  assert.deepEqual(store.recipe(porkId)?.additions.utensils, ["whisk", "fork", "grater"]);
});

test("while a recipe is any dish of the open session its page says when it can be changed, in place of the link, and a posted form changes nothing; once the session ends it saves", async () => {
  const backofficeApp = freshBackoffice();
  const { store, page, post } = backofficeApp;
  const path = `/recipes/${porkId}/additions`;
  const form = { ...formFields(await page(path)), tip: "Slice it thin." };
  const held = store.recipe(porkId);
  const pork = { recipeId: porkId, stepsDone: ["grate"], roundsDone: 0 };
  const pickle = { recipeId: cucumberId, stepsDone: [], roundsDone: 0 };
  for (const session of [pork, { ...pickle, otherDishes: [pork] }]) {
    store.saveSession({ ...session, idleFrom: fixedNow });
    const cookingPage = await page(`/recipes/${porkId}`);
    assert.doesNotMatch(cookingPage, />Change</);
    assert.equal(
      additionsShown(cookingPage)[0],
      "It is being cooked: you can change these once the session ends.",
    );
    const refused = await post(path, form);
    assert.equal(refused.status, 409);
    assert.ok((await refused.text()).includes("it is being cooked"));
    assert.deepEqual(store.recipe(porkId), held);
  }
  assert.deepEqual(inputKindsLogged(store), []);
  store.endSession(fixedNow);
  assert.equal((await changeAdditions(backofficeApp, porkId, form)).status, 303);
  assert.equal(store.recipe(porkId)?.additions.tip, "Slice it thin.");
});

test("a recipe kept out of can cook now only by a utensil that is not owned is in it once that utensil is taken off the recipe", async () => {
  const backofficeApp = await weekWithOnHand(...porkBowl);
  const pork = "Ginger pork rice bowl";
  await backofficeApp.tapOnEquipment("grater");
  const before = pickerGroups(await backofficeApp.page("/week"));
  assert.ok(before["The rest"].includes(`${pork} | needs: grater`));
  await changeAdditions(backofficeApp, porkId, { utensils: "" });
  const after = pickerGroups(await backofficeApp.page("/week"));
  assert.ok(after["Can cook now"].includes(pork));
});

test("new hands-on minutes move a recipe out of a time chip it no longer fits", async () => {
  const backofficeApp = freshBackoffice();
  const porkUnder = async (within: string) =>
    pickerListed(await backofficeApp.page(`/week?within=${within}`)).filter((line) =>
      line.startsWith("Ginger pork"),
    );
  assert.equal((await porkUnder("20")).length, 1);
  await changeAdditions(backofficeApp, porkId, { handsOnMinutes: "25" });
  assert.deepEqual(await porkUnder("20"), []);
  assert.deepEqual(await porkUnder("30"), [
    "Ginger pork rice bowl: about 25 min · 25 hands-on · batch OK",
  ]);
});

test("a held recipe that names a food excluded since can be changed", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/kitchen/diet-rules", { exclude: "ginger" });
  const saved = await changeAdditions(backofficeApp, porkId, { tip: "Slice it thin." });
  assert.equal(saved.status, 303);
  assert.equal(backofficeApp.store.recipe(porkId)?.additions.tip, "Slice it thin.");
});

test("the form of a recipe evey doesn't hold answers 404, opened or posted", async () => {
  const { post, store } = freshBackoffice();
  const path = "/recipes/none-such/additions";
  const opened = await backoffice.request(path);
  assert.equal(opened.status, 404);
  assert.match(await opened.text(), /href="\/recipes">Back to Recipes</);
  assert.equal((await post(path, { handsOnMinutes: "5" })).status, 404);
  assert.equal((await post(path, {})).status, 404);
  assert.deepEqual(inputKindsLogged(store), []);
});

test("a change to a recipe's additions posted from another site is refused", async () => {
  const held = store.recipe(porkId);
  const response = await backoffice.request(`/recipes/${porkId}/additions`, {
    method: "POST",
    headers: { Origin: "https://elsewhere.example" },
    body: new URLSearchParams({ handsOnMinutes: "5" }),
  });
  assert.equal(response.status, 403);
  assert.deepEqual(store.recipe(porkId), held);
});
