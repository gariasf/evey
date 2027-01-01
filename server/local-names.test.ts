import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createApp, pressFields, terminalHeaders, tokenScheme } from "./app.ts";
import type { Ingredient, RecipeDocument } from "./recipe.ts";
import { createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore, type Store } from "./store.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-local-names-"));
const renderer = createRenderer();
const stores: Store[] = [];
after(async () => {
  await renderer.close();
  for (const store of stores) store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

const start = new Date("2026-12-06T18:30:00Z");

const owner = { shop: "market", staple: false, shelfLifeDays: 9 };
const foods: Ingredient[] = [
  { key: "moonroot", name: "moonroot", owner },
  { key: "palewort", name: "wild palewort", owner },
  { key: "starwort", name: "starwort", owner },
];

function stew(...ingredientKeys: string[]): RecipeDocument {
  return {
    schemaVersion: 2,
    id: "stew",
    source: {
      name: { romaji: "Pale stew", english: "Pale stew" },
      reference: { author: "Fixture Site" },
      ingredients: ingredientKeys.map((ingredientKey) => ({
        id: `line-${ingredientKey}`,
        ingredientKey,
        quantity: 100,
        unit: "g",
      })),
      steps: [
        {
          id: "toss",
          text: "Toss it all",
          inputs: ingredientKeys.map((ingredientKey) => `line-${ingredientKey}`),
        },
      ],
      displayOrder: ["toss"],
    },
    additions: { handsOnMinutes: 5 },
  };
}

// Holds three invented foods with no local names, and plans a stew of them.
function freshApps() {
  const store = openLiveOrFixtureStore(
    undefined,
    join(temporaryDirectory, `fresh-${stores.length}.sqlite`),
  );
  stores.push(store);
  for (const food of foods) store.putIngredient(food);
  assert.deepEqual(store.importRecipe(stew(...foods.map(({ key }) => key))), []);
  store.planRecipe("stew", start);
  const { backoffice, mcp, terminal } = createApp(renderer, store, () => start);
  const key = store.makeAssistantKey();
  const token = store.mintToken();
  let sequence = 0;
  async function call(name: string, given: object) {
    const params = { name, arguments: given };
    const response = await mcp.request("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
    });
    return (await response.json()).result;
  }
  return {
    store,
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
      const result = await call(name, given);
      assert.equal(result.isError, undefined, result.content[0].text);
      return JSON.parse(result.content[0].text);
    },
    async refusal(name: string, given: object) {
      const result = await call(name, given);
      assert.equal(result.isError, true, JSON.stringify(given));
      return result.content[0].text as string;
    },
    async press(pressed?: string, frameBefore?: { frameId: string | null }) {
      sequence++;
      const body = [
        `${pressFields.sequence}=${sequence}`,
        `${pressFields.frameId}=${frameBefore?.frameId}`,
        `${pressFields.key}=${pressed}`,
        `${pressFields.moveStop}=`,
        `${pressFields.unixSeconds}=${Math.floor(start.getTime() / 1000)}`,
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

const moonrootNames = { catalanName: "arrel de lluna", spanishName: "raíz de luna" };

const setNames = (apps: Apps, ...ingredients: object[]) =>
  apps.ask("set_local_names", { ingredients });

// The line of a list on Shopping or a recipe's page that shows this name.
function lineOf(page: string, name: string) {
  const line = [...page.matchAll(/<li.*?<\/li>/gs)].find(([text]) =>
    new RegExp(`>${name}[< ]`).test(text),
  );
  return line?.[0] ?? assert.fail(`no line for ${name}`);
}

const quietTextIn = (line: string) =>
  [...line.matchAll(/<span class="quiet[^"]*">(.*?)<\/span>/g)].map(([, text]) => text);

test("Shopping and a recipe's page show both local names under the English one, the one of an ingredient that has one, and nothing for one that has none", async () => {
  const apps = freshApps();
  const paths = ["/shopping", "/recipes/stew"];
  const before = await Promise.all(paths.map(apps.page));
  await setNames(
    apps,
    { name: "moonroot", ...moonrootNames },
    { name: "wild palewort", spanishName: "hierba pálida" },
  );
  for (const [index, path] of paths.entries()) {
    const page = await apps.page(path);
    assert.deepEqual(quietTextIn(lineOf(page, "moonroot")), ["arrel de lluna · raíz de luna"]);
    assert.deepEqual(quietTextIn(lineOf(page, "wild palewort")), ["hierba pálida"]);
    assert.equal(lineOf(page, "starwort"), lineOf(before[index], "starwort"));
  }
});

test("an optional ingredient keeps saying so beside its local names", async () => {
  const apps = freshApps();
  const recipe = stew("moonroot");
  recipe.source.ingredients[0].optional = true;
  assert.deepEqual(apps.store.importRecipe(recipe), []);
  await setNames(apps, { name: "moonroot", ...moonrootNames });
  const onShopping = lineOf(await apps.page("/shopping"), "moonroot");
  assert.deepEqual(quietTextIn(onShopping), ["arrel de lluna · raíz de luna · optional"]);
  const onRecipe = lineOf(await apps.page("/recipes/stew"), "moonroot");
  assert.ok(onRecipe.includes("(optional)"));
  assert.deepEqual(quietTextIn(onRecipe), ["arrel de lluna · raíz de luna"]);
});

const allNamesListed = (apps: Apps) =>
  apps.ask("what_is_on_hand").then(({ onHand, notOnHand }) => [...onHand, ...notOnHand].sort());

test("one call names several ingredients by any name evey matches, and answers with the ones set, the ones it couldn't set and the ones that still lack a name", async () => {
  const apps = freshApps();
  await apps.ask("link_two_names", { nameThatStays: "moonroot", otherName: "wild palewort" });
  const listed = await allNamesListed(apps);
  const { withoutCatalanName, withoutSpanishName, ...answer } = await setNames(
    apps,
    { name: "Wild Palewort", ...moonrootNames },
    { name: "dragon fruit", catalanName: "fruita del drac" },
    { name: "STARWORT", catalanName: "  herba \n estrella " },
  );
  assert.deepEqual(answer, {
    set: ["moonroot", "starwort"],
    notSet: ["evey has no ingredient called dragon fruit"],
  });
  const listedBut = (...names: string[]) => listed.filter((name) => !names.includes(name));
  assert.deepEqual(withoutCatalanName.sort(), listedBut("moonroot", "starwort"));
  assert.deepEqual(withoutSpanishName.sort(), listedBut("moonroot"));
  const shopping = await apps.page("/shopping");
  assert.deepEqual(quietTextIn(lineOf(shopping, "moonroot")), ["arrel de lluna · raíz de luna"]);
  assert.deepEqual(quietTextIn(lineOf(shopping, "starwort")), ["herba estrella"]);
  assert.deepEqual(await allNamesListed(apps), listed);

  assert.deepEqual((await setNames(apps)).withoutSpanishName.sort(), listedBut("moonroot"));
  await setNames(apps, { name: "moonroot", spanishName: "luna" });
  const renamed = lineOf(await apps.page("/shopping"), "moonroot");
  assert.deepEqual(quietTextIn(renamed), ["arrel de lluna · luna"]);
});

test("a name that fits two ingredients names neither, and the key of one names that one", async () => {
  const apps = freshApps();
  apps.store.putIngredient({ key: "starwort-2", name: "starwort", owner });
  const before = apps.store.ingredients();
  const { set, notSet } = await setNames(apps, { name: "Starwort", ...moonrootNames });
  assert.deepEqual(set, []);
  assert.deepEqual(notSet, ["Starwort fits several: name one by its key, starwort or starwort-2"]);
  assert.deepEqual(apps.store.ingredients(), before);
  assert.deepEqual((await setNames(apps, { name: "starwort-2", ...moonrootNames })).notSet, []);
  assert.equal(apps.store.ingredient("starwort")?.catalanName, undefined);
  assert.equal(apps.store.ingredient("starwort-2")?.catalanName, moonrootNames.catalanName);
});

const sixtyCharacters = "à".repeat(60);

test("a local name that is blank or over 60 characters is not set, the answer says why, and the call's other ingredients are", async () => {
  for (const field of ["catalanName", "spanishName"]) {
    for (const wrong of ["", " \n ", `${sixtyCharacters}à`]) {
      const apps = freshApps();
      const { set, notSet } = await setNames(
        apps,
        { name: "moonroot", ...moonrootNames, [field]: wrong },
        { name: "starwort", ...moonrootNames },
      );
      assert.deepEqual(set, ["starwort"]);
      assert.deepEqual(notSet, [
        "moonroot was given a local name that is blank or over 60 characters",
      ]);
      assert.deepEqual(apps.store.ingredient("moonroot"), foods[0]);
    }
  }
  const apps = freshApps();
  await setNames(apps, { name: "moonroot", catalanName: ` ${sixtyCharacters} ` });
  assert.equal(apps.store.ingredient("moonroot")?.catalanName, sixtyCharacters);
});

test("new food with a local name that is blank or over 60 characters is refused with the reason, and changes nothing", async () => {
  const apps = freshApps();
  const before = apps.store.ingredients();
  const sunroot = { name: "sunroot", kind: "fresh", shop: "market" };
  for (const field of ["catalanName", "spanishName"]) {
    for (const wrong of ["", " \n ", `${sixtyCharacters}à`, 7]) {
      const { name: key, ...choice } = { ...sunroot, [field]: wrong };
      for (const [tool, lists] of [
        ["change_what_is_on_hand", { newIngredients: [{ ...sunroot, [field]: wrong }] }],
        ["import_recipes", { recipes: [stew("sunroot")], newIngredients: [{ key, ...choice }] }],
      ] as const) {
        const reason = await apps.refusal(tool, lists);
        assert.ok(reason.startsWith(`${tool} takes `), reason);
        assert.ok(reason.includes("each of 1 to 60 characters and not blank"), reason);
      }
    }
  }
  assert.deepEqual(apps.store.ingredients(), before);
});

test("a call to name ingredients with anything but a list of them, each with a local name, is refused and changes nothing", async () => {
  const apps = freshApps();
  const before = apps.store.ingredients();
  const given = { name: "moonroot", ...moonrootNames };
  for (const ingredients of [
    undefined,
    given,
    [given, { name: "starwort" }],
    [given, { ...given, spanishName: 7 }],
    [given, { ...given, shop: "market" }],
  ]) {
    const reason = await apps.refusal("set_local_names", { ingredients });
    assert.ok(reason.startsWith("set_local_names takes a list, ingredients, "), reason);
  }
  assert.deepEqual(apps.store.ingredients(), before);
});

test("a local name holding HTML shows as text", async () => {
  const apps = freshApps();
  await setNames(apps, { name: "moonroot", catalanName: '<b title="x">arrel</b>' });
  for (const path of ["/shopping", "/recipes/stew", "/kitchen/ingredients/moonroot"]) {
    const page = await apps.page(path);
    assert.ok(page.includes("&lt;b title=&quot;x&quot;&gt;arrel&lt;/b&gt;"), path);
    assert.ok(!page.includes('<b title="x">'), path);
  }
});

test("food the assistant adds, on hand or with a recipe, joins with the local names given, or without", async () => {
  const apps = freshApps();
  const choice = { kind: "fresh", shop: "market" };
  const { newIngredients: joined } = await apps.ask("change_what_is_on_hand", {
    newIngredients: [
      { name: "sunroot", ...choice, catalanName: " arrel de sol ", spanishName: "raíz de sol" },
      { name: "fogwort", ...choice },
      { name: "starwort", ...choice, catalanName: "estrella" },
    ],
  });
  assert.deepEqual(joined, [
    { name: "sunroot", ...choice, catalanName: "arrel de sol", spanishName: "raíz de sol" },
    { name: "fogwort", ...choice },
  ]);
  const { id: _id, ...soup } = stew("sunroot", "fogwort", "starwort", "mistroot", "dewroot");
  const { outcomes } = await apps.ask("import_recipes", {
    recipes: [soup],
    newIngredients: [
      { key: "mistroot", ...choice, spanishName: "raíz de niebla" },
      { key: "dewroot", ...choice },
    ],
  });
  assert.deepEqual(outcomes[0].imported.newIngredients, [
    { name: "mistroot", ...choice, spanishName: "raíz de niebla" },
    { name: "dewroot", ...choice },
  ]);
  const page = await apps.page(`/recipes/${outcomes[0].imported.id}`);
  for (const [name, shown] of [
    ["sunroot", ["arrel de sol · raíz de sol"]],
    ["fogwort", []],
    ["starwort", []],
    ["mistroot", ["raíz de niebla"]],
    ["dewroot", []],
  ] as const) {
    assert.deepEqual(quietTextIn(lineOf(page, name)), shown, name);
  }
});

const moonrootPage = "/kitchen/ingredients/moonroot";
const moonrootForm = { kind: "fresh", shelfLifeDays: "9", shop: "market" };

const fieldOf = (page: string, name: string) =>
  page.match(new RegExp(`<input type="text" name="${name}" value="(.*?)"`))?.[1];

test("the owner changes and empties a local name on the ingredient's page, and its kind, shop and shelf life stay", async () => {
  const apps = freshApps();
  await setNames(apps, { name: "moonroot", ...moonrootNames });
  const form = await apps.page(moonrootPage);
  assert.equal(fieldOf(form, "catalanName"), "arrel de lluna");
  assert.equal(fieldOf(form, "spanishName"), "raíz de luna");

  const saved = await apps.post(moonrootPage, {
    ...moonrootForm,
    catalanName: " lluneta ",
    spanishName: moonrootNames.spanishName,
  });
  assert.equal(saved.status, 303);
  const shown = async () => quietTextIn(lineOf(await apps.page("/shopping"), "moonroot"));
  assert.deepEqual(await shown(), ["lluneta · raíz de luna"]);
  await apps.post(moonrootPage, { ...moonrootForm, catalanName: "lluneta", spanishName: " " });
  assert.deepEqual(await shown(), ["lluneta"]);
  await apps.post(moonrootPage, { ...moonrootForm, catalanName: "", spanishName: "" });
  assert.deepEqual(await shown(), []);
  assert.deepEqual(apps.store.ingredient("moonroot"), foods[0]);

  await setNames(apps, { name: "moonroot", ...moonrootNames });
  await apps.post(moonrootPage, { ...moonrootForm, ...moonrootNames, kind: "staple" });
  assert.deepEqual(apps.store.ingredient("moonroot"), {
    ...foods[0],
    ...moonrootNames,
    owner: { ...owner, staple: true },
  });
});

test("a local name over 60 characters is refused on the ingredient's page with the reason, and nothing of the form is saved", async () => {
  const apps = freshApps();
  for (const field of ["catalanName", "spanishName"]) {
    const fields = { ...moonrootForm, kind: "staple", [field]: `${sixtyCharacters}à` };
    const response = await apps.post(moonrootPage, fields);
    assert.equal(response.status, 400);
    assert.match(await response.text(), /at most 60 characters/);
  }
  assert.deepEqual(apps.store.ingredient("moonroot"), foods[0]);
});

test("of two linked ingredients the one that stays shows its own local names, and separated each has its own again", async () => {
  const apps = freshApps();
  const palewortNames = { catalanName: "herba pàl·lida", spanishName: "hierba pálida" };
  await setNames(
    apps,
    { name: "moonroot", ...moonrootNames },
    { name: "wild palewort", ...palewortNames },
  );
  const separate = lineOf(await apps.page("/shopping"), "wild palewort");
  await apps.ask("link_two_names", { nameThatStays: "moonroot", otherName: "wild palewort" });
  for (const path of ["/shopping", "/recipes/stew", "/kitchen/ingredients/palewort"]) {
    const page = await apps.page(path);
    assert.ok(page.includes("arrel de lluna") && page.includes("raíz de luna"), path);
    assert.ok(!page.includes("pàl·lida") && !page.includes("pálida"), path);
  }
  await apps.ask("separate_two_names", { otherName: "wild palewort" });
  const shopping = await apps.page("/shopping");
  assert.deepEqual(quietTextIn(lineOf(shopping, "moonroot")), ["arrel de lluna · raíz de luna"]);
  assert.equal(lineOf(shopping, "wild palewort"), separate);
});

test("a local name that says an excluded food stops no recipe, and one that says another food hides no excluded one", async () => {
  const apps = freshApps();
  await setNames(apps, { name: "moonroot", catalanName: "shrimp", spanishName: "crab" });
  assert.deepEqual(apps.store.importRecipe(stew("moonroot")), []);
  const { imported } = (
    await apps.ask("import_recipes", {
      recipes: [{ ...stew("moonroot", "starwort"), id: undefined }],
    })
  ).outcomes[0];
  assert.equal(imported.name, "Pale stew");
  apps.store.excludeFood("starwort");
  await setNames(apps, { name: "starwort", catalanName: "pastanaga", spanishName: "zanahoria" });
  assert.deepEqual(apps.store.importRecipe(stew("starwort")), ["no excluded food"]);
});

test("the usage report counts each ingredient the assistant names under a kind of its own, and not one that stays as it was", async () => {
  const apps = freshApps();
  const kinds = () => apps.store.inputsSince(start).map(({ kind }) => kind);
  for (let sent = 0; sent < 2; sent++) {
    await setNames(
      apps,
      { name: "moonroot", ...moonrootNames },
      { name: "starwort", catalanName: "estrella" },
      { name: "dragon fruit", catalanName: "fruita del drac" },
    );
  }
  assert.deepEqual(kinds(), ["recipe planned", "assistant named", "assistant named"]);
  const unchanged = { ...moonrootForm, ...moonrootNames };
  await apps.post(moonrootPage, unchanged);
  await apps.post(moonrootPage, { ...unchanged, spanishName: "luna" });
  assert.deepEqual(kinds().slice(3), ["ingredient edited"]);
});

test("no page but Shopping, a recipe's, a review and the ingredient's own shows a local name", async () => {
  const apps = freshApps();
  await setNames(
    apps,
    ...foods.map(({ name }) => ({ name, catalanName: "nom local", spanishName: "nombre local" })),
  );
  const isShownOn = (page: string) => /nom local|nombre local/.test(page);
  for (const path of [
    ...["/week", "/kitchen", "/kitchen/add", "/kitchen/ingredients/ginger", "/recipes"],
    ...["/recipes/add", "/recipes/delete", "/recipes/stew/additions"],
  ]) {
    assert.ok(!isShownOn(await apps.page(path)), path);
  }
  const { id: _id, ...soup } = stew("moonroot", "sunroot");
  const review = await apps.post("/recipes/review", { pasted: JSON.stringify(soup) });
  const reviewPage = await review.text();
  assert.deepEqual(quietTextIn(lineOf(reviewPage, "moonroot")), ["nom local · nombre local"]);
  assert.ok(!isShownOn(reviewPage.replace(lineOf(reviewPage, "moonroot"), "")));
  for (const tool of ["what_is_on_hand", "what_can_be_cooked", "how_to_write_a_recipe"]) {
    assert.ok(!isShownOn(JSON.stringify(await apps.ask(tool))), tool);
  }
});

test("with no second name chosen, the terminal's screens are the same with local names and without", async () => {
  const named = freshApps();
  await setNames(named, ...foods.map(({ name }) => ({ name, ...moonrootNames })));
  const framesOf = async (apps: Apps) => {
    const home = await apps.press();
    const sessionStart = await apps.press("next", home);
    const step = await apps.press("next", sessionStart);
    const grid = await apps.press("grid", step);
    return [home, sessionStart, step, grid].map(({ frame }) => frame);
  };
  const [namedFrames, plainFrames] = [await framesOf(named), await framesOf(freshApps())];
  assert.equal(new Set(namedFrames.map((frame) => frame.toString("base64"))).size, 4);
  assert.deepEqual(namedFrames, plainFrames);
});
