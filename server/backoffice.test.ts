import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createApp } from "./app.ts";
import { createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore, type Store } from "./store.ts";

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
  /<li class="planned">.*?<span class="name">(.*?)<\/span>[\s\S]*?<output>×(\d)</g;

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

test("M1's addresses redirect to the section that holds their content", async () => {
  for (const [path, section] of [
    ["/", "/week"],
    ["/?filter=rice", "/week"],
    ["/leftovers", "/week#leftovers"],
  ]) {
    const response = await backoffice.request(path);
    assert.equal(response.status, 302, path);
    assert.equal(response.headers.get("location"), section, path);
  }
  assert.ok((await (await backoffice.request("/week")).text()).includes('id="leftovers"'));
});

test("Shopping says nothing is to buy yet", async () => {
  assert.ok((await (await backoffice.request("/shopping")).text()).includes("Nothing to buy yet."));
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
    lines.map((line) => line.match(/<b>(×\d)<\/b>/)?.[1]),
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

test("Week's picker has the five time chips, and Any lists every recipe with its time to eating", async () => {
  const page = await (await backoffice.request("/week")).text();
  assert.deepEqual(chipsShown(page), [
    "20 /week?within=20#pick",
    "30 /week?within=30#pick",
    "45 /week?within=45#pick",
    "60 /week?within=60#pick",
    "Any /week#pick current",
  ]);
  assert.ok(page.includes('id="pick"'));
  assert.deepEqual(pickerListed(page), [
    "Chicken and cabbage pancake: about 20 min · 20 hands-on",
    "Chicken and vegetable curry: about 50 min · 30 hands-on",
    "Ginger pork rice bowl: about 15 min · 15 hands-on",
    "Plain rice: about 45 min · 5 hands-on",
    "Quick cucumber pickle: about 5 min · 5 hands-on",
    "Tofu miso soup: about 5 min · 5 hands-on",
  ]);
});

test("a chip lists exactly the recipes whose time to eating fits, marks itself current and logs nothing; a value that is no chip lists every recipe", async () => {
  const backofficeApp = freshBackoffice();
  const namesUnder = async (within: string) =>
    pickerListed(await backofficeApp.page(`/week?within=${within}`)).map(
      (line) => line.split(":")[0],
    );
  assert.deepEqual(pickerListed(await backofficeApp.page("/week?within=30")), [
    "Chicken and cabbage pancake: about 20 min · 20 hands-on",
    "Ginger pork rice bowl: about 15 min · 15 hands-on",
    "Quick cucumber pickle: about 5 min · 5 hands-on",
    "Tofu miso soup: about 5 min · 5 hands-on",
  ]);
  assert.deepEqual(await namesUnder("20"), [
    "Chicken and cabbage pancake",
    "Ginger pork rice bowl",
    "Quick cucumber pickle",
    "Tofu miso soup",
  ]);
  assert.deepEqual(await namesUnder("45"), [
    "Chicken and cabbage pancake",
    "Ginger pork rice bowl",
    "Plain rice",
    "Quick cucumber pickle",
    "Tofu miso soup",
  ]);
  assert.equal((await namesUnder("60")).length, 6);
  assert.equal((await namesUnder("25")).length, 6);
  assert.deepEqual(
    chipsShown(await backofficeApp.page("/week?within=30")).filter((chip) =>
      chip.endsWith(" current"),
    ),
    ["30 /week?within=30#pick current"],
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
  assert.deepEqual(await listedUnder("30"), ["Ginger pork rice bowl: about 30 min · 15 hands-on"]);
  assert.deepEqual(await listedUnder("20"), []);
});

test("a recipe with a walk-away timer of 2 hours or more shows its time to eating in whole hours, to the nearest, and is listed only under Any", async () => {
  const porkListedWaiting = (minutes: number) =>
    weekWithWalkAwayTimer("fixture-ginger-pork-bowl", { minutes });
  const listedAtTwoHours = porkListedWaiting(120);
  assert.deepEqual(await listedAtTwoHours("any"), [
    "Ginger pork rice bowl: about 2 h · 15 min hands-on",
  ]);
  assert.deepEqual(await listedAtTwoHours("60"), []);
  assert.deepEqual(await porkListedWaiting(140)("any"), [
    "Ginger pork rice bowl: about 3 h · 15 min hands-on",
  ]);
  assert.deepEqual(await porkListedWaiting(12 * 60 + 50)("any"), [
    "Ginger pork rice bowl: about 13 h · 15 min hands-on",
  ]);
  const listedUnderTwoHours = porkListedWaiting(100);
  assert.deepEqual(await listedUnderTwoHours("any"), [
    "Ginger pork rice bowl: about 115 min · 15 hands-on",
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
        /<li class="planned">.*?<span class="name">(.*?)<\/span><span class="quiet">(.*?)</g,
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
      "chicken and cabbage pancake chikin okonomiyaki",
      "ginger pork rice bowl shōga-yaki don",
      "quick cucumber pickle kyūri no asazuke",
      "tofu miso soup tōfu no misoshiru",
    ],
  );
});

test("Week's picker offers + alone on a recipe that is not planned, and − ×N + on a planned one; − at ×1 removes it and + stops at ×6", async () => {
  const backofficeApp = freshBackoffice();
  const stepperOf = async (recipeId: string) => {
    const [, picker] = (await backofficeApp.page("/week")).split("Pick recipes");
    const stepper = picker
      .split("</form>")
      .find((form) => form.includes(`name="recipe" value="${recipeId}"`));
    return [...(stepper ?? "").matchAll(/<(?:button|output)[^>]*>[^<]*/g)].map(([control]) =>
      control.replace(/ aria-label="[^"]*"/, ""),
    );
  };
  const plus = (multiplier: number) => `<button name="multiplier" value="${multiplier}">+`;
  assert.deepEqual(await stepperOf("fixture-plain-rice"), [plus(1)]);
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "1" });
  assert.deepEqual(await stepperOf("fixture-plain-rice"), [
    '<button formaction="/plan/remove">−',
    "<output>×1",
    plus(2),
  ]);
  assert.deepEqual(await stepperOf("fixture-ginger-pork-bowl"), [plus(1)]);
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "6" });
  assert.deepEqual(await stepperOf("fixture-plain-rice"), [
    '<button name="multiplier" value="5">−',
    "<output>×6",
    '<button name="multiplier" value="7" disabled>+',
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
function freshBackoffice(clock: () => Date = () => fixedNow) {
  freshStoreCount++;
  const freshStore = openLiveOrFixtureStore(
    undefined,
    join(temporaryDirectory, `fresh-${freshStoreCount}.sqlite`),
  );
  const app = createApp(renderer, freshStore, clock).backoffice;
  const post = (path: string, fields: Record<string, string>) =>
    app.request(path, {
      method: "POST",
      headers: { Origin: "http://localhost" },
      body: new URLSearchParams(fields),
    });
  const page = async (path: string) => (await app.request(path)).text();
  return { store: freshStore, post, page };
}

test("three recipes planned from the backoffice are listed in the order planned, each with its multiplier; planning one again changes only its multiplier, and Remove takes one out", async () => {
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
  assert.match(
    await backofficeApp.page("/week"),
    /<form method="post" action="\/plan\/remove"><input type="hidden" name="recipe" value="fixture-plain-rice"><button>Remove</,
  );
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

test("a recipe leaves the plan 7 days after it was planned and makes no leftover; planning it again restarts its 7 days", async () => {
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
  assert.deepEqual(backofficeApp.store.leftovers("2026-12-20"), []);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), [
    "recipe planned",
    "recipe planned",
    "recipe planned",
  ]);
});

function cookedOn(freshStore: Store, recipeId: string, at: Date) {
  assert.equal(freshStore.planRecipe(recipeId, at), true);
  freshStore.saveSession({ recipeId, stepsDone: [], roundsDone: 0, idleFrom: at });
  return freshStore.endSession(at) ?? assert.fail("no leftover");
}

function inputKindsLogged(freshStore: Store) {
  return freshStore.inputsSince(new Date(0)).map((input) => input.kind);
}

test("Week lists fridge leftovers, then freezer ones, with their dates; its presses change them as on the terminal", async () => {
  let now = fixedNow;
  const backofficeApp = freshBackoffice(() => now);
  const curry = cookedOn(backofficeApp.store, "fixture-chicken-vegetable-curry", fixedNow);
  let page = await backofficeApp.page("/week");
  assert.match(page, /Leftovers[\s\S]*Chikin yasai karē[\s\S]*eat by Thu 10 Dec/);
  const frozen = await backofficeApp.post(`/leftovers/${curry.id}`, { press: "froze some" });
  assert.equal(frozen.status, 303);
  assert.equal(frozen.headers.get("location"), "/week");
  page = await backofficeApp.page("/week");
  assert.match(page, /eat by Thu 10 Dec[\s\S]*Chikin yasai karē[\s\S]*frozen Sun 6 Dec/);
  const freezer = backofficeApp.store.leftovers("2026-12-06")[1] ?? assert.fail("no freezer");
  now = new Date("2026-12-14T18:30:00Z");
  await backofficeApp.post(`/leftovers/${freezer.id}`, { press: "thawed" });
  const [thawed] = backofficeApp.store.leftovers("2026-12-14");
  assert.equal(thawed?.eatBy, "2026-12-16");
  await backofficeApp.post(`/leftovers/${thawed?.id}`, { press: "finished" });
  assert.deepEqual(backofficeApp.store.leftovers("2026-12-14"), []);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), [
    "recipe planned",
    "froze some",
    "thawed",
    "finished",
  ]);
});

test("Week offers froze all and froze some on a fridge leftover; froze all leaves it in the freezer only", async () => {
  const backofficeApp = freshBackoffice();
  const curry = cookedOn(backofficeApp.store, "fixture-chicken-vegetable-curry", fixedNow);
  let page = await backofficeApp.page("/week");
  assert.match(page, /value="froze all">Froze all<[\s\S]*value="froze some">Froze some</);
  assert.equal(
    (await backofficeApp.post(`/leftovers/${curry.id}`, { press: "froze all" })).status,
    303,
  );
  page = await backofficeApp.page("/week");
  assert.match(page, /Chikin yasai karē[\s\S]*frozen Sun 6 Dec/);
  assert.ok(!page.includes("eat by"));
  assert.deepEqual(inputKindsLogged(backofficeApp.store), ["recipe planned", "froze all"]);
});

test("a press the leftover doesn't offer changes nothing, and an unknown press is refused", async () => {
  const backofficeApp = freshBackoffice();
  const rice = cookedOn(backofficeApp.store, "fixture-plain-rice", fixedNow);
  assert.equal(
    (await backofficeApp.post(`/leftovers/${rice.id}`, { press: "eat one" })).status,
    400,
  );
  await backofficeApp.post(`/leftovers/${rice.id}`, { press: "thawed" });
  assert.deepEqual(backofficeApp.store.leftovers("2026-12-06"), [rice]);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), ["recipe planned"]);
});

test("a leftover added by hand from a recipe takes its keep time, and as free text the fallback", async () => {
  const backofficeApp = freshBackoffice();
  assert.match(
    await backofficeApp.page("/week"),
    /<form method="post" action="\/leftovers"[\s\S]*?<select name="recipe"[\s\S]*?<input name="dish"/,
  );
  const added = await backofficeApp.post("/leftovers", {
    recipe: "fixture-chicken-vegetable-curry",
    dish: "",
  });
  assert.equal(added.status, 303);
  assert.equal(added.headers.get("location"), "/week");
  await backofficeApp.post("/leftovers", { recipe: "", dish: "  Extra tare " });
  assert.deepEqual(
    backofficeApp.store
      .leftovers("2026-12-06")
      .map(({ dish, cookedOn, eatBy }) => ({ dish, cookedOn, eatBy })),
    [
      { dish: "Extra tare", cookedOn: "2026-12-06", eatBy: "2026-12-09" },
      { dish: "Chikin yasai karē", cookedOn: "2026-12-06", eatBy: "2026-12-10" },
    ],
  );
  assert.deepEqual(inputKindsLogged(backofficeApp.store), ["leftover added", "leftover added"]);
});

test("a free-text leftover keeps its name when frozen and thawed", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/leftovers", { dish: "Extra tare" });
  const [tare] = backofficeApp.store.leftovers("2026-12-06");
  await backofficeApp.post(`/leftovers/${tare?.id}`, { press: "froze some" });
  const freezer = backofficeApp.store.leftovers("2026-12-06")[1];
  await backofficeApp.post(`/leftovers/${freezer?.id}`, { press: "thawed" });
  assert.deepEqual(
    backofficeApp.store.leftovers("2026-12-06").map(({ dish }) => dish),
    ["Extra tare", "Extra tare"],
  );
});

test("adding a leftover with no dish or an unknown recipe is refused and adds nothing", async () => {
  const backofficeApp = freshBackoffice();
  const refused: Record<string, string>[] = [
    { recipe: "", dish: "  " },
    {},
    { recipe: "no-such-recipe" },
  ];
  for (const fields of refused) {
    assert.equal(
      (await backofficeApp.post("/leftovers", fields)).status,
      400,
      JSON.stringify(fields),
    );
  }
  assert.deepEqual(backofficeApp.store.leftovers("2026-12-06"), []);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), []);
});

test("a default changed on Kitchen changes the next eat-by date it governs", async () => {
  const backofficeApp = freshBackoffice();
  const changed = await backofficeApp.post("/defaults", {
    "fallback keep days": "5",
    "freezer keep months": "1",
    "thawed keep days": "1",
  });
  assert.equal(changed.status, 303);
  assert.equal(changed.headers.get("location"), "/kitchen");
  assert.equal(
    cookedOn(backofficeApp.store, "fixture-chicken-cabbage-pancake", fixedNow).eatBy,
    "2026-12-11",
  );
  const rice = cookedOn(backofficeApp.store, "fixture-plain-rice", fixedNow);
  backofficeApp.store.pressLeftover(rice.id, "froze some", fixedNow);
  const freezer = backofficeApp.store.leftovers("2026-12-06").find((leftover) => leftover.frozenOn);
  assert.equal(freezer?.eatBy, "2027-01-06");
  backofficeApp.store.pressLeftover(freezer?.id ?? 0, "thawed", fixedNow);
  assert.ok(
    backofficeApp.store
      .leftovers("2026-12-06")
      .some((leftover) => leftover.cookedOn === "2026-12-06" && leftover.eatBy === "2026-12-07"),
  );
  assert.match(await backofficeApp.page("/kitchen"), /name="fallback keep days"[^>]*value="5"/);
  assert.deepEqual(
    inputKindsLogged(backofficeApp.store).filter((kind) => kind === "default changed"),
    ["default changed", "default changed", "default changed"],
  );
});

test("a default that isn't a whole number from 1 to 365 is refused and leaves every default as it was", async () => {
  const backofficeApp = freshBackoffice();
  for (const value of ["0", "1.5", "two", "", "366"]) {
    const response = await backofficeApp.post("/defaults", {
      "fallback keep days": "4",
      "thawed keep days": value,
    });
    assert.equal(response.status, 400, value);
  }
  assert.equal(backofficeApp.store.fallbackKeepDays(), 3);
  assert.deepEqual(inputKindsLogged(backofficeApp.store), []);
});

test("posting the defaults unchanged logs nothing", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/defaults", {
    "fallback keep days": "3",
    "freezer keep months": "3",
    "thawed keep days": "2",
  });
  assert.deepEqual(inputKindsLogged(backofficeApp.store), []);
});

test("a leftover press, an addition or a default posted from another site is refused", async () => {
  const backofficeApp = freshBackoffice();
  const rice = cookedOn(backofficeApp.store, "fixture-plain-rice", fixedNow);
  const app = createApp(renderer, backofficeApp.store, () => fixedNow).backoffice;
  const posts: [string, Record<string, string>][] = [
    [`/leftovers/${rice.id}`, { press: "finished" }],
    ["/leftovers", { dish: "Extra tare" }],
    [
      "/defaults",
      { "fallback keep days": "5", "freezer keep months": "3", "thawed keep days": "2" },
    ],
  ];
  for (const [path, fields] of posts) {
    const response = await app.request(path, {
      method: "POST",
      headers: { Origin: "https://elsewhere.example" },
      body: new URLSearchParams(fields),
    });
    assert.equal(response.status, 403, path);
  }
  assert.deepEqual(backofficeApp.store.leftovers("2026-12-06"), [rice]);
  assert.equal(backofficeApp.store.fallbackKeepDays(), 3);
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

test("a recipe's page lists each ingredient under its shelf name with its amount, at ×1 when it is not planned and at the plan's multiplier when it is", async () => {
  const backofficeApp = freshBackoffice();
  const ingredients = async () =>
    linesUnder("Ingredients", await backofficeApp.page("/recipes/fixture-ginger-pork-bowl"));
  assert.deepEqual(await ingredients(), [
    "250 g Shoulder, sliced thinly sliced",
    "1 knob Root ginger",
    "2 tbsp soy sauce",
    "2 tbsp Rice seasoning",
    "1 tsp Sunflower oil",
    "Fine sea salt to taste",
    "300 g cooked rice ✓ on hand",
  ]);
  await backofficeApp.post("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "2" });
  assert.deepEqual(await ingredients(), [
    "500 g Shoulder, sliced thinly sliced",
    "2 knob Root ginger",
    "4 tbsp soy sauce",
    "4 tbsp Rice seasoning",
    "2 tsp Sunflower oil",
    "Fine sea salt to taste",
    "600 g cooked rice ✓ on hand",
  ]);
});

test("on a recipe's page a fixed line and a line with no amount read as written at any multiplier", async () => {
  const backofficeApp = freshBackoffice();
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "3" });
  assert.deepEqual(
    linesUnder("Ingredients", await backofficeApp.page("/recipes/fixture-plain-rice")),
    ["900 ml raw Sushi rice", "990 ml water ✓ on hand", "1 piece Dried kelp"],
  );
  await backofficeApp.post("/plan", {
    recipe: "fixture-chicken-cabbage-pancake",
    multiplier: "6",
  });
  assert.equal(
    linesUnder(
      "Ingredients",
      await backofficeApp.page("/recipes/fixture-chicken-cabbage-pancake"),
    ).at(-1),
    "Squeeze mayo to finish",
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
  assert.equal(await cabbageLine(), "200 g Pointed cabbage finely shredded");
  backofficeApp.store.putOnHand("cabbage", "2026-12-05");
  assert.equal(await cabbageLine(), "200 g Pointed cabbage finely shredded ✓ on hand");
  now = new Date("2026-12-10T18:30:00Z");
  assert.equal(await cabbageLine(), "200 g Pointed cabbage finely shredded ✓ on hand");
  now = new Date("2026-12-11T18:30:00Z");
  assert.equal(await cabbageLine(), "200 g Pointed cabbage finely shredded");
});

test("a recipe's page lists the steps in display order, each with the timer, done-cue and equipment it has", async () => {
  const backofficeApp = freshBackoffice();
  assert.deepEqual(
    linesUnder("Steps", await backofficeApp.page("/recipes/fixture-ginger-pork-bowl")),
    [
      "1 Grate the ginger into the soy sauce and mirin",
      "2 Fry the pork in the oil over high heat 3–4 min hands-on · until no pink remains · frying pan",
      "3 Pour in the ginger sauce and toss 1 min hands-on · until the sauce clings · frying pan",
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
  assert.deepEqual(linesShown(pork).slice(0, 4), [
    "‹ Recipes",
    "# Ginger pork rice bowl",
    "Shōga-yaki don",
    "Source: Fixture Kitchen, day 1 , by Fixture Cook",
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

test("a recipe's page shows our additions under a heading that says they are ours", async () => {
  const oursOn = async (recipeId: string) =>
    linesUnder(
      "Added by evey, not the source",
      await (await backoffice.request(`/recipes/${recipeId}`)).text(),
    );
  const italics = "In the ingredients and steps, what is in italics is evey's too.";
  assert.deepEqual(await oursOn("fixture-chicken-vegetable-curry"), [
    "Batch rating: batch hero",
    "Keeps: 4 days. Freezes well in portions.",
    "Servings: 4 at ×1",
    "Traditional version: Grate in half an apple instead of the honey.",
    "Utensils: wooden spatula, grater",
    italics,
  ]);
  assert.deepEqual(await oursOn("fixture-chicken-cabbage-pancake"), [
    "Batch rating: cook fresh",
    "Servings: 2 at ×1",
    "Air fryer: Reheat at 180 °C for 4 minutes.",
    italics,
  ]);
  assert.deepEqual(await oursOn("fixture-plain-rice"), [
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

test("a recipe's page sets in italics the shelf names, equipment and attention marks, which are ours, and nothing of the source's", async () => {
  const page = await (await backoffice.request("/recipes/fixture-plain-rice")).text();
  assert.deepEqual(
    [...page.matchAll(/<i>(.*?)<\/i>/g)].map(([, text]) => text),
    ["Sushi rice", "Dried kelp", "walk-away", "rice cooker"],
  );
});

test("the Plan control on a recipe's page plans it, changes its multiplier and takes it off the plan", async () => {
  const backofficeApp = freshBackoffice();
  const planLine = async () =>
    linesShown(await backofficeApp.page("/recipes/fixture-plain-rice")).find((line) =>
      line.endsWith("+"),
    );
  assert.equal(await planLine(), "Not planned +");
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "1" });
  assert.equal(await planLine(), "Planned − ×1 +");
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "2" });
  assert.equal(await planLine(), "Planned − ×2 +");
  assert.match(
    await backofficeApp.page("/recipes/fixture-plain-rice"),
    /<form method="post" action="\/plan" class="stepper"><input type="hidden" name="recipe" value="fixture-plain-rice">/,
  );
  await backofficeApp.post("/plan/remove", { recipe: "fixture-plain-rice" });
  assert.equal(await planLine(), "Not planned +");
});

test("a recipe's page has no process grid and no gloss, where the terminal glosses the same words", async () => {
  const page = await (await backoffice.request("/recipes/fixture-chicken-cabbage-pancake")).text();
  assert.ok(!page.includes("<table"));
  for (const help of ["local word", "local phrase", "squeeze thin lines", "about a tablespoon"]) {
    assert.ok(!page.includes(help), help);
  }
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
      const [, back] = page.match(/<main>\s*<p><a [^>]*href="([^"]*)"/) ?? [];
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
