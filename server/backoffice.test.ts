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

function planListed(page: string) {
  return [...page.matchAll(/<li class="planned"><b>(.*?)<\/b> ×(\d)/g)].map(
    ([, name, multiplier]) => `${name} ×${multiplier}`,
  );
}

test("the backoffice app answers its home page at /", async () => {
  const response = await backoffice.request("/");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
});

test("GET / lists every recipe by name, with its batch rating and source link", async () => {
  const page = await (await backoffice.request("/")).text();
  const recipes = store
    .recipes()
    .sort((first, second) => first.source.name.english.localeCompare(second.source.name.english));
  const positions = recipes.map((recipe) => page.indexOf(recipe.source.name.english));
  assert.ok(
    positions.every((position, index) => position > (positions[index - 1] ?? 0)),
    "sorted by name",
  );
  for (const { source, additions } of recipes) {
    assert.ok(page.includes(source.name.romaji), source.name.romaji);
    assert.ok(page.includes(`href="${source.reference.video}"`), source.reference.video);
    assert.ok(additions.batchRating && page.includes(additions.batchRating), source.name.english);
  }
});

test("GET / shows an adapted recipe's adaptation note beside its source link, and none on the others", async () => {
  const page = await (await backoffice.request("/")).text();
  const adaptedItems = page.split("<li>").filter((item) => item.includes("Adapted:"));
  assert.equal(adaptedItems.length, 1);
  assert.ok(adaptedItems[0].includes('href="https://example.com/fixture-kitchen/4"'));
  assert.ok(
    adaptedItems[0].includes(
      "Adapted: Prawns swapped for chicken thigh, keeping the no-shellfish rule.",
    ),
  );
});

test("GET /?filter= lists only the recipes whose name contains it, case ignored", async () => {
  const page = await (await backoffice.request("/?filter=PLAIN")).text();
  assert.ok(page.includes("Plain rice"));
  assert.ok(!page.includes("Ginger pork rice bowl"));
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
    assert.equal((await postPlan(fields)).status, 400, JSON.stringify(fields));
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
  assert.equal((await backoffice.request("/terminal", { method: "POST" })).status, 404);
  assert.equal((await backoffice.request("/terminal")).status, 404);
});

test("GET / warns once the last backup is 3 days old", async () => {
  const warned = async (ageMs: number | undefined) => {
    lastBackup = ageMs === undefined ? undefined : new Date(fixedNow.getTime() - ageMs);
    return (await (await backoffice.request("/")).text()).includes('role="alert"');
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
  assert.deepEqual(planListed(await backofficeApp.page("/")), []);
  const plans = [
    { recipe: "fixture-plain-rice", multiplier: "1" },
    { recipe: "fixture-ginger-pork-bowl", multiplier: "2" },
    { recipe: "fixture-chicken-vegetable-curry", multiplier: "3" },
  ];
  for (const fields of plans) {
    const response = await backofficeApp.post("/plan", fields);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/");
  }
  assert.deepEqual(planListed(await backofficeApp.page("/")), [
    "Plain rice ×1",
    "Ginger pork rice bowl ×2",
    "Chicken and vegetable curry ×3",
  ]);
  await backofficeApp.post("/plan", { recipe: "fixture-plain-rice", multiplier: "4" });
  assert.deepEqual(planListed(await backofficeApp.page("/")), [
    "Plain rice ×4",
    "Ginger pork rice bowl ×2",
    "Chicken and vegetable curry ×3",
  ]);
  const removal = await backofficeApp.post("/plan/remove", { recipe: "fixture-ginger-pork-bowl" });
  assert.equal(removal.status, 303);
  assert.equal(removal.headers.get("location"), "/");
  assert.deepEqual(planListed(await backofficeApp.page("/")), [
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
    return backofficeApp.page("/").then(planListed);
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

test("GET /leftovers lists fridge and freezer leftovers with their dates; its presses change them as on the terminal", async () => {
  let now = fixedNow;
  const backofficeApp = freshBackoffice(() => now);
  const curry = cookedOn(backofficeApp.store, "fixture-chicken-vegetable-curry", fixedNow);
  let page = await backofficeApp.page("/leftovers");
  assert.match(page, /Fridge[\s\S]*Chikin yasai karē[\s\S]*eat by Thu 10 Dec/);
  assert.equal(
    (await backofficeApp.post(`/leftovers/${curry.id}`, { press: "froze some" })).status,
    303,
  );
  page = await backofficeApp.page("/leftovers");
  assert.match(page, /Freezer[\s\S]*Chikin yasai karē[\s\S]*frozen Sun 6 Dec/);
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

test("the leftovers page offers froze all and froze some on a fridge leftover; froze all leaves it in the freezer only", async () => {
  const backofficeApp = freshBackoffice();
  const curry = cookedOn(backofficeApp.store, "fixture-chicken-vegetable-curry", fixedNow);
  let page = await backofficeApp.page("/leftovers");
  assert.match(page, /value="froze all">Froze all<[\s\S]*value="froze some">Froze some</);
  assert.equal(
    (await backofficeApp.post(`/leftovers/${curry.id}`, { press: "froze all" })).status,
    303,
  );
  page = await backofficeApp.page("/leftovers");
  assert.match(
    page,
    /Nothing in the fridge\.[\s\S]*Freezer[\s\S]*Chikin yasai karē[\s\S]*frozen Sun 6 Dec/,
  );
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
  assert.equal(
    (
      await backofficeApp.post("/leftovers", {
        recipe: "fixture-chicken-vegetable-curry",
        dish: "",
      })
    ).status,
    303,
  );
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

test("a changed default changes the next eat-by date it governs", async () => {
  const backofficeApp = freshBackoffice();
  const changed = await backofficeApp.post("/defaults", {
    "fallback keep days": "5",
    "freezer keep months": "1",
    "thawed keep days": "1",
  });
  assert.equal(changed.status, 303);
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
  assert.match(await backofficeApp.page("/leftovers"), /name="fallback keep days"[^>]*value="5"/);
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
