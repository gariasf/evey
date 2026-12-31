import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createApp, pressFields, terminalHeaders, tokenScheme } from "./app.ts";
import type { Ingredient, RecipeDocument } from "./recipe.ts";
import { createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore, type Store } from "./store.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-other-names-"));
const renderer = createRenderer();
const stores: Store[] = [];
after(async () => {
  await renderer.close();
  for (const store of stores) store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

const start = new Date("2026-12-06T18:30:00Z");
const daySeconds = 24 * 60 * 60;

function dish(id: string, english: string, ...ingredientKeys: string[]): RecipeDocument {
  const lineIds = ingredientKeys.map((_, index) => `line-${index}`);
  return {
    schemaVersion: 2,
    id,
    source: {
      name: { romaji: english, english },
      reference: { author: "Fixture Site" },
      ingredients: ingredientKeys.map((ingredientKey, index) => ({
        id: lineIds[index],
        ingredientKey,
        quantity: 100,
        unit: "g",
      })),
      steps: [{ id: "toss", text: "Toss it all", inputs: lineIds }],
      displayOrder: ["toss"],
    },
    additions: { handsOnMinutes: 5 },
  };
}

const moonroot: Ingredient = {
  key: "moonroot",
  name: "moonroot",
  owner: { shop: "market", staple: false },
};
const palewort: Ingredient = {
  key: "palewort",
  name: "wild palewort",
  owner: { shop: "asian-grocer", staple: false, shelfLifeDays: 9 },
};

// Holds moonroot and palewort, with a dish of each and one of both.
function freshApps(other = palewort) {
  const store = openLiveOrFixtureStore(
    undefined,
    join(temporaryDirectory, `fresh-${stores.length}.sqlite`),
  );
  stores.push(store);
  for (const ingredient of [moonroot, other]) store.putIngredient(ingredient);
  for (const recipe of [
    dish("salad", "Moonroot salad", "moonroot"),
    dish("stew", "Pale stew", other.key),
    dish("mash", "Mash of both", "moonroot", other.key),
  ]) {
    assert.deepEqual(store.importRecipe(recipe), []);
  }
  let now = start;
  const { backoffice, mcp, terminal } = createApp(renderer, store, () => now);
  const key = store.makeAssistantKey();
  const token = store.mintToken();
  let sequence = 0;
  return {
    store,
    passSeconds(seconds: number) {
      now = new Date(now.getTime() + seconds * 1000);
    },
    async page(path: string) {
      return (await backoffice.request(path)).text();
    },
    post(path: string, fields: Record<string, string>) {
      return backoffice.request(path, {
        method: "POST",
        headers: { Origin: "http://localhost" },
        body: new URLSearchParams(fields),
      });
    },
    async ask(name: string, given: object = {}) {
      const params = { name, arguments: given };
      const response = await mcp.request("/mcp", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
      });
      const { result } = await response.json();
      assert.equal(result.isError, undefined, result.content[0].text);
      return JSON.parse(result.content[0].text);
    },
    async press(pressed?: string, after?: { frameId: string | null }) {
      sequence++;
      const body = [
        `${pressFields.sequence}=${sequence}`,
        `${pressFields.frameId}=${after?.frameId}`,
        `${pressFields.key}=${pressed}`,
        `${pressFields.moveStop}=`,
        `${pressFields.unixSeconds}=${Math.floor(now.getTime() / 1000)}`,
      ].join(" ");
      const response = await terminal.request("/terminal", {
        method: "POST",
        headers: { [terminalHeaders.token]: `${tokenScheme} ${token}` },
        body: pressed && body,
      });
      assert.equal(response.status, 200);
      const frame = Buffer.from(await response.arrayBuffer());
      return { frameId: response.headers.get(terminalHeaders.frameId), frame };
    },
  };
}
type Apps = ReturnType<typeof freshApps>;

const link = (apps: Apps, nameThatStays = "moonroot", otherName = "wild palewort") =>
  apps.ask("link_two_names", { nameThatStays, otherName });

const putOn = (apps: Apps, key: string) => apps.post("/kitchen/taps", { tap: `put-on ${key}` });

async function keysListed(apps: Apps, path: string, listId: string) {
  const [, list = ""] =
    (await apps.page(path)).match(new RegExp(`id="${listId}">(.*?)</ul>`, "s")) ?? [];
  return [...list.matchAll(/data-line="([^"]*)"/g)].map(([, key]) => key);
}

const keysOnHand = (apps: Apps) => keysListed(apps, "/kitchen", "on-hand");

const ourDishes = ["Moonroot salad", "Pale stew", "Mash of both"];

// What each of our three dishes misses, for the assistant.
async function missingByDish(apps: Apps) {
  const groups: { name: string; missing: string[] }[][] = Object.values(
    await apps.ask("what_can_be_cooked"),
  );
  const missing = new Map(groups.flat().map((option) => [option.name, option.missing]));
  return ourDishes.map((name) => missing.get(name));
}

// Which of our dishes Week lists under each heading.
async function dishesOnWeek(apps: Apps, heading: string) {
  const [, picker] = (await apps.page("/week")).split('id="picker"');
  const [, lines = ""] = picker.split(`<h2>${heading}</h2>`);
  const [section] = lines.split("</section>");
  return ourDishes.filter((name) => section.includes(`<span class="name">${name}</span>`));
}

for (const onHandBefore of ["moonroot", "palewort"]) {
  test(`with ${onHandBefore} on hand before the link, a recipe that uses either name has the food on hand`, async () => {
    const apps = freshApps();
    await putOn(apps, onHandBefore);
    assert.deepEqual(await link(apps), {
      linked: { name: "moonroot", otherNames: ["wild palewort"] },
    });
    assert.deepEqual(await keysOnHand(apps), ["moonroot"]);
    assert.deepEqual(await missingByDish(apps), [[], [], []]);
    assert.deepEqual(await dishesOnWeek(apps, "Can cook now"), ourDishes);
  });
}

test("with neither on hand before the link, each recipe misses one ingredient, under the name that stays", async () => {
  const apps = freshApps();
  assert.deepEqual(await missingByDish(apps), [
    ["moonroot"],
    ["wild palewort"],
    ["moonroot", "wild palewort"],
  ]);
  await link(apps);
  assert.deepEqual(await missingByDish(apps), [["moonroot"], ["moonroot"], ["moonroot"]]);
  assert.deepEqual(await dishesOnWeek(apps, "One item away"), ourDishes);
});

for (const [earlier, later] of [
  ["palewort", "moonroot"],
  ["moonroot", "palewort"],
]) {
  test(`linked food is on hand from the later of its two days, when that is ${later}'s`, async () => {
    const apps = freshApps();
    await putOn(apps, earlier);
    apps.passSeconds(2 * daySeconds);
    await putOn(apps, later);
    apps.passSeconds(daySeconds);
    await link(apps);
    apps.passSeconds(4 * daySeconds);
    assert.deepEqual(await keysOnHand(apps), ["moonroot"]);
    apps.passSeconds(daySeconds);
    assert.deepEqual(await keysOnHand(apps), []);
  });
}

const stapleWort = { ...palewort, owner: { shop: "asian-grocer", staple: true } };

test("a staple on hand for longer than the fresh food it is linked to would last counts as on hand from the link", async () => {
  const apps = freshApps(stapleWort);
  await putOn(apps, "palewort");
  apps.passSeconds(30 * daySeconds);
  await link(apps);
  assert.deepEqual(await keysOnHand(apps), ["moonroot"]);
  apps.passSeconds(6 * daySeconds);
  assert.deepEqual(await keysOnHand(apps), []);
});

test("a staple flagged out under the other name is still on the shopping list under the staple's name that stays, and fresh food taken out is not", async () => {
  for (const [other, expected] of [
    [stapleWort, ["salt"]],
    [palewort, []],
  ] as const) {
    const apps = freshApps(other);
    await putOn(apps, "palewort");
    await apps.post("/kitchen/taps", { tap: "take-out palewort" });
    await link(apps, "salt");
    assert.deepEqual(await keysListed(apps, "/shopping", "to-buy-supermarket"), expected);
    assert.deepEqual(await keysListed(apps, "/shopping", "to-buy-asian-grocer"), []);
  }
});

async function amountsToBuy(apps: Apps) {
  const shopping = await apps.page("/shopping");
  return [...shopping.matchAll(/<span class="aside">(.*?)<\/span>/g)].map(([, amount]) => amount);
}

test("Shopping has one line for a recipe that uses both names, with their amounts added, at the shop of the one that stays", async () => {
  const apps = freshApps();
  await link(apps);
  await apps.post("/plan", { recipe: "mash", multiplier: "2" });
  assert.deepEqual(await keysListed(apps, "/shopping", "to-buy-market"), ["moonroot"]);
  assert.deepEqual(await keysListed(apps, "/shopping", "to-buy-asian-grocer"), []);
  assert.deepEqual(await amountsToBuy(apps), ["400 g"]);
});

test("a recipe's amounts keep the units its own name for the food has", async () => {
  const measured = { ...palewort, units: { knob: { label: "knob", boughtGrams: 30 } } };
  const apps = freshApps(measured);
  const inKnobs = dish("mash", "Mash of both", "moonroot", "palewort");
  inKnobs.source.ingredients[1].unit = "knob";
  inKnobs.source.ingredients[1].quantity = 2;
  assert.deepEqual(apps.store.importRecipe(inKnobs), []);
  await link(apps);
  await apps.post("/plan", { recipe: "mash", multiplier: "1" });
  assert.deepEqual(await amountsToBuy(apps), ["160 g"]);
});

test("a tap on Kitchen under either name, and a tick made before the link and sent after it, act on the one ingredient", async () => {
  const apps = freshApps();
  const tickedMs = start.getTime();
  apps.passSeconds(60);
  await link(apps);
  await apps.post("/shopping/taps", { tap: `tick palewort ${tickedMs}` });
  assert.deepEqual(await keysOnHand(apps), ["moonroot"]);
  apps.passSeconds(60);
  await apps.post("/kitchen/taps", { tap: "take-out moonroot" });
  assert.deepEqual(await keysOnHand(apps), []);
  apps.passSeconds(60);
  await putOn(apps, "palewort");
  assert.deepEqual(await keysOnHand(apps), ["moonroot"]);
  apps.passSeconds(60);
  await apps.post("/kitchen/taps", { tap: "take-out palewort" });
  assert.deepEqual(await keysOnHand(apps), []);
});

test("a tick made under the other name before the food's latest change is ignored after the link too", async () => {
  const apps = freshApps();
  apps.passSeconds(60);
  await apps.post("/kitchen/taps", { tap: "take-out palewort" });
  await link(apps);
  await apps.post("/shopping/taps", { tap: `tick palewort ${start.getTime()}` });
  assert.deepEqual(await keysOnHand(apps), []);
});

test("the assistant changes the one ingredient under either name, and a food sent as new under the other name joins no second time", async () => {
  const apps = freshApps();
  await link(apps);
  const change = (lists: object) => apps.ask("change_what_is_on_hand", lists);
  assert.deepEqual((await change({ putOnHand: ["Wild Palewort"] })).putOnHand, ["moonroot"]);
  assert.deepEqual((await change({ takeOut: ["palewort"] })).takenOut, ["moonroot"]);
  const newIngredients = [{ name: "wild palewort", kind: "staple", shop: "market" }];
  assert.deepEqual((await change({ newIngredients })).putOnHand, ["moonroot"]);
  assert.deepEqual(await keysOnHand(apps), ["moonroot"]);
  await change({ takeOut: ["moonroot"] });
  await apps.post("/kitchen/ingredients", { name: "Wild palewort", kind: "staple", shop: "" });
  assert.deepEqual(await keysOnHand(apps), ["moonroot"]);
  assert.deepEqual(apps.store.ingredientWithKey("palewort"), palewort);
});

test("a page of the other ingredient opened before the link and saved after it leaves the one that stays as it was", async () => {
  const apps = freshApps();
  await link(apps);
  await apps.post("/kitchen/ingredients/palewort", { kind: "staple", shop: "supermarket" });
  assert.deepEqual(apps.store.ingredientWithKey("moonroot"), moonroot);
  await apps.post("/kitchen/ingredients/moonroot", { kind: "staple", shop: "supermarket" });
  assert.equal(apps.store.ingredient("palewort")?.owner?.staple, true);
  assert.deepEqual(apps.store.ingredientWithKey("moonroot")?.owner?.shop, "supermarket");
});

test("a food that recipes use only under its other name is not among Kitchen's foods in no recipe", async () => {
  const apps = freshApps({ ...palewort, key: "starwort" });
  apps.store.deleteRecipes(["salad", "mash"], start);
  await link(apps);
  assert.ok((await keysListed(apps, "/kitchen", "not-on-hand")).includes("moonroot"));
});

// Cooks a dish to its last step, and answers the frame after it. The stew uses the other name.
async function cook(apps: Apps, recipe = "stew") {
  await apps.post("/plan", { recipe, multiplier: "1" });
  const home = await apps.press();
  const sessionStart = await apps.press("next", home);
  const step = await apps.press("next", sessionStart);
  return apps.press("next", step);
}

test("a session of a recipe that uses the other name takes the fresh food out at its end, and a long Move puts it on hand again", async () => {
  const apps = freshApps();
  await link(apps);
  await putOn(apps, "moonroot");
  const homeAfter = await cook(apps);
  assert.deepEqual(await keysOnHand(apps), []);
  assert.equal(apps.store.timesCooked("stew"), 1);
  await apps.press("undo", homeAfter);
  assert.deepEqual(await keysOnHand(apps), ["moonroot"]);
});

test("a session's end from before the link, taken back after it, puts the one ingredient on hand", async () => {
  const apps = freshApps();
  await putOn(apps, "moonroot");
  await apps.post("/kitchen/taps", { tap: "take-out moonroot" });
  await putOn(apps, "palewort");
  const homeAfter = await cook(apps);
  await link(apps);
  assert.deepEqual(await keysOnHand(apps), []);
  await apps.press("undo", homeAfter);
  assert.deepEqual(await keysOnHand(apps), ["moonroot"]);
});

test("an end taken back after the link puts a dish's two foods on hand from the later of their days", async () => {
  for (const [first, second] of [
    ["moonroot", "palewort"],
    ["palewort", "moonroot"],
  ]) {
    const apps = freshApps();
    await putOn(apps, first);
    apps.passSeconds(3 * daySeconds);
    await putOn(apps, second);
    const homeAfter = await cook(apps, "mash");
    await link(apps);
    await apps.press("undo", homeAfter);
    assert.deepEqual(await keysOnHand(apps), ["moonroot"]);
    assert.equal(apps.store.lastDayOnHand("moonroot"), "2026-12-14");
  }
});

test("an end taken back after the two are separated puts on hand the food the recipe names", async () => {
  const apps = freshApps();
  await link(apps);
  await putOn(apps, "moonroot");
  const homeAfter = await cook(apps);
  await separate(apps);
  await apps.press("undo", homeAfter);
  assert.deepEqual(await keysOnHand(apps), ["palewort"]);
});

const importRecipe = async (apps: Apps, recipe: object) =>
  (await apps.ask("import_recipes", { recipes: [recipe] })).outcomes[0];

test("a recipe imported later with the other name brings no new ingredient, and shows the name that stays", async () => {
  const apps = freshApps();
  await link(apps);
  const keysBefore = apps.store.ingredients().map(({ key }) => key);
  const { id: _id, ...soup } = dish("", "Pale soup", "palewort");
  const { imported } = await importRecipe(apps, soup);
  assert.deepEqual(imported.newIngredients, []);
  assert.deepEqual(
    apps.store.ingredients().map(({ key }) => key),
    keysBefore,
  );
  assert.ok((await apps.page(`/recipes/${imported.id}`)).includes("<span>moonroot</span>"));
  assert.equal(apps.store.recipe(imported.id)?.source.ingredients[0].ingredientKey, "palewort");
});

test("a recipe imported with a key made of the other name, and not the one evey holds it under, uses that ingredient", async () => {
  const apps = freshApps();
  await link(apps);
  const { id: _id, ...soup } = dish("", "Pale soup", "wild-palewort");
  const { imported } = await importRecipe(apps, soup);
  assert.deepEqual(imported.newIngredients, []);
  assert.equal(apps.store.recipe(imported.id)?.source.ingredients[0].ingredientKey, "palewort");
  assert.equal(apps.store.ingredient("wild-palewort"), undefined);
});

const longName = "wild highland palewort root";
const elevenLines = (key: string) => dish("", "Eleven of one", ...Array(11).fill(key));

test("a link that would make a recipe's step too long for the terminal is refused, and the other way round it is made", async () => {
  const apps = freshApps({ ...palewort, name: longName });
  const { id: _id, ...long } = elevenLines("moonroot");
  assert.ok((await importRecipe(apps, long)).imported);
  assert.deepEqual(await link(apps, longName, "moonroot"), {
    notLinked: `as ${longName} it would make a step of Eleven of one too long for the terminal: keep the other name instead`,
  });
  assert.ok((await link(apps, "moonroot", longName)).linked);
});

test("a recipe that would be too long for the terminal once its link is taken back is not imported", async () => {
  const apps = freshApps({ ...palewort, name: longName });
  await link(apps, "moonroot", longName);
  const { id: _id, ...long } = elevenLines("palewort");
  assert.deepEqual(await importRecipe(apps, long), {
    notImported: ["too long for the terminal, split it in two: step toss"],
  });
});

for (const excluded of ["palewort", "moonroot"]) {
  test(`with ${excluded} an excluded food, a recipe that uses either linked name is stopped`, async () => {
    const apps = freshApps();
    await link(apps);
    apps.store.excludeFood(excluded);
    for (const key of ["moonroot", "palewort"]) {
      const { id: _id, ...soup } = dish("", `Soup of ${key}`, key);
      assert.deepEqual(await importRecipe(apps, soup), {
        notImported: [`no excluded food: ${excluded} in ingredient line line-0`],
      });
      const review = await apps.post("/recipes/review", { pasted: JSON.stringify(soup) });
      assert.equal(review.status, 400);
    }
  });
}

const separate = (apps: Apps, otherName = "wild palewort") =>
  apps.ask("separate_two_names", { otherName });

async function separateOnKitchen(apps: Apps) {
  const page = await apps.page("/kitchen/ingredients/moonroot");
  const [, path = ""] = page.match(/<form method="post" action="([^"]*\/other-names)"/) ?? [];
  const [, key = ""] = page.match(/<button name="separate" value="([^"]*)"/) ?? [];
  const response = await apps.post(path, { separate: key });
  assert.equal(response.headers.get("location"), "/kitchen/ingredients/moonroot");
}

for (const [who, takeLinkBack] of [
  ["the assistant", separate],
  ["Kitchen", separateOnKitchen],
] as const) {
  test(`a link taken back by ${who} gives two ingredients again, each with the kind and shop it had, on hand as the one was`, async () => {
    const apps = freshApps();
    await link(apps);
    await putOn(apps, "moonroot");
    await takeLinkBack(apps);
    assert.deepEqual(apps.store.ingredient("moonroot"), moonroot);
    assert.deepEqual(apps.store.ingredient("palewort"), palewort);
    assert.deepEqual(await keysOnHand(apps), ["moonroot", "palewort"]);
    await apps.post("/kitchen/taps", { tap: "take-out moonroot" });
    assert.deepEqual(await keysOnHand(apps), ["palewort"]);
    assert.deepEqual(await missingByDish(apps), [["moonroot"], [], ["moonroot"]]);
    const kitchenPage = await apps.page("/kitchen/ingredients/moonroot");
    assert.ok(!kitchenPage.includes("wild palewort"));
  });
}

test("food on hand as a staple for long is on hand under both names once separated, the fresh one from that day", async () => {
  const apps = freshApps();
  await link(apps, "salt");
  await putOn(apps, "salt");
  apps.passSeconds(30 * daySeconds);
  await separate(apps);
  assert.deepEqual(await keysOnHand(apps), ["salt", "palewort"]);
  apps.passSeconds(10 * daySeconds);
  assert.deepEqual(await keysOnHand(apps), ["salt"]);
});

test("a tick made before the food's latest change is ignored once the two are separated too", async () => {
  const apps = freshApps();
  await link(apps);
  apps.passSeconds(60);
  await putOn(apps, "moonroot");
  await apps.post("/kitchen/taps", { tap: "take-out moonroot" });
  await separate(apps);
  await apps.post("/shopping/taps", { tap: `tick palewort ${start.getTime()}` });
  assert.deepEqual(await keysOnHand(apps), []);
});

test("food out under the one name is out under both once separated, a staple flagged out included", async () => {
  const apps = freshApps(stapleWort);
  await link(apps, "salt");
  await putOn(apps, "salt");
  await apps.post("/kitchen/taps", { tap: "take-out salt" });
  assert.deepEqual(await separate(apps), { separated: ["salt", "wild palewort"] });
  assert.deepEqual(await keysOnHand(apps), []);
  assert.deepEqual(await keysListed(apps, "/shopping", "to-buy-supermarket"), ["salt"]);
  assert.deepEqual(await keysListed(apps, "/shopping", "to-buy-asian-grocer"), ["palewort"]);
});

test("an ingredient with another name can become another name itself, and takes its own along when it is separated", async () => {
  const apps = freshApps();
  await link(apps);
  assert.deepEqual(await link(apps, "ginger", "moonroot"), {
    linked: { name: "ginger", otherNames: ["moonroot", "wild palewort"] },
  });
  assert.deepEqual(await missingByDish(apps), [["ginger"], ["ginger"], ["ginger"]]);
  assert.deepEqual(await separate(apps, "moonroot"), { separated: ["ginger", "moonroot"] });
  assert.deepEqual(await missingByDish(apps), [["moonroot"], ["moonroot"], ["moonroot"]]);
});

test("a link that can't be made or taken back changes nothing, and the answer says why", async () => {
  const apps = freshApps();
  await link(apps);
  const held = () => apps.store.ingredients();
  const heldBefore = held();
  for (const [nameThatStays, otherName, reason] of [
    ["moonroot", "Moonroot", "both names are of one ingredient, moonroot"],
    ["moonroot", "dragon fruit", "evey has no ingredient called dragon fruit"],
    ["dragon fruit", "moonroot", "evey has no ingredient called dragon fruit"],
    ["wild palewort", "moonroot", "wild palewort is already another name of moonroot"],
    ["ginger", "wild palewort", "wild palewort is already another name of moonroot"],
  ]) {
    assert.deepEqual(await link(apps, nameThatStays, otherName), { notLinked: reason });
  }
  for (const name of ["moonroot", "dragon fruit"]) {
    assert.deepEqual(await separate(apps, name), {
      notSeparated: `${name} is not another name of any ingredient`,
    });
  }
  assert.deepEqual(held(), heldBefore);
  const posted = await apps.post("/kitchen/ingredients/moonroot/other-names", { separate: "egg" });
  assert.equal(posted.status, 303);
  assert.equal(
    (await apps.post("/kitchen/ingredients/no-such/other-names", { separate: "egg" })).status,
    404,
  );
  assert.deepEqual(held(), heldBefore);
});

test("two ingredients with one name are linked and separated by their keys", async () => {
  const apps = freshApps({ ...palewort, name: "moonroot" });
  assert.deepEqual(await link(apps, "Moonroot", "palewort"), {
    notLinked: "Moonroot fits several: name one by its key, moonroot or palewort",
  });
  assert.deepEqual(await link(apps, "moonroot", "palewort"), {
    linked: { name: "moonroot", otherNames: ["moonroot"] },
  });
  assert.deepEqual(await separate(apps, "palewort"), { separated: ["moonroot", "moonroot"] });
});

test("the rules the assistant reads give the other names beside the one that stays, and Add a recipe's prompt doesn't", async () => {
  const apps = freshApps();
  const { rules: rulesBefore } = await apps.ask("how_to_write_a_recipe");
  await link(apps);
  const { rules } = await apps.ask("how_to_write_a_recipe");
  const expected = rulesBefore
    .replace("\nmoonroot: moonroot\n", "\nmoonroot: moonroot, also called wild palewort\n")
    .replace("\npalewort: wild palewort\n", "\n");
  assert.notEqual(rulesBefore, expected);
  assert.equal(rules, expected);
  const prompt = await apps.page("/recipes/add");
  assert.ok(prompt.includes("\nmoonroot: moonroot\n"));
  assert.ok(!prompt.includes("palewort"));
});

test("no backoffice page but the ingredient's own shows the other name", async () => {
  const apps = freshApps();
  await link(apps);
  for (const id of ["stew", "mash"]) await apps.post("/plan", { recipe: id, multiplier: "1" });
  const paths = [
    ...["/week", "/shopping", "/kitchen", "/kitchen/add", "/kitchen/ingredients/ginger"],
    ...["/recipes", "/recipes/add", "/recipes/delete", "/recipes/stew", "/recipes/stew/additions"],
  ];
  const { id: _id, ...soup } = dish("", "Pale soup", "palewort", "starwort");
  const review = await apps.post("/recipes/review", { pasted: JSON.stringify(soup) });
  assert.equal(review.status, 200);
  const pages = new Map([["review", await review.text()]]);
  for (const path of paths) pages.set(path, await apps.page(path));
  for (const [path, page] of pages) {
    // A document to copy or paste is a recipe as it is held, in its own keys.
    const shown = page.replace(/<textarea (id="document"|name="pasted").*?<\/textarea>/gs, "");
    assert.ok(!shown.includes("palewort"), path);
  }
  for (const key of ["moonroot", "palewort"]) {
    const ownPage = await apps.page(`/kitchen/ingredients/${key}`);
    assert.ok(ownPage.includes("<h1>moonroot</h1>") && ownPage.includes("wild palewort"), key);
  }
});

test("the terminal's screens of a recipe that uses the other name are those of one that uses the name that stays", async () => {
  const linked = freshApps();
  await link(linked);
  const unlinked = freshApps();
  assert.deepEqual(unlinked.store.importRecipe(dish("stew", "Pale stew", "moonroot")), []);
  const framesOf = async (apps: Apps) => {
    await apps.post("/plan", { recipe: "stew", multiplier: "1" });
    const home = await apps.press();
    const sessionStart = await apps.press("next", home);
    const step = await apps.press("next", sessionStart);
    const grid = await apps.press("grid", step);
    return [home, sessionStart, step, grid].map(({ frame }) => frame);
  };
  const [linkedFrames, unlinkedFrames] = [await framesOf(linked), await framesOf(unlinked)];
  assert.equal(new Set(linkedFrames.map((frame) => frame.toString("base64"))).size, 4);
  assert.deepEqual(linkedFrames, unlinkedFrames);
});

test("the usage report counts links by the assistant, and links taken back by each", async () => {
  const apps = freshApps();
  await link(apps);
  await separate(apps);
  await link(apps);
  await separateOnKitchen(apps);
  await separate(apps);
  assert.deepEqual(
    apps.store.inputsSince(start).map(({ kind }) => kind),
    ["assistant linked", "assistant separated", "assistant linked", "ingredient separated"],
  );
});
