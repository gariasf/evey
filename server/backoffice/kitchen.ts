// Kitchen: what is on hand, how much equipment and how many burners there are and which utensils are
// owned, one tap to change each; and forms for new and held ingredients, diet rules, shops and defaults.
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { html } from "hono/html";
import type { Clock } from "../clock.ts";
import { comingDay, dayOf } from "../days.ts";
import { isLocalName, localNamesIn, mostLocalNameCharacters } from "../local-names.ts";
import { ingredientFrom, ingredientsNamed, startingOwnerHalf } from "../new-ingredients.ts";
import { utensilNames } from "../owned.ts";
import {
  equipmentName,
  type Ingredient,
  type LocalNameField,
  type OwnerHalf,
  type ShownIngredient,
} from "../recipe.ts";
import {
  type DefaultName,
  type Defaults,
  defaultNames,
  largestDefault,
  type Shop,
  type Store,
  type Tap,
} from "../store.ts";
import {
  isDayCount,
  kindField,
  option,
  ownerHalfFrom,
  shopField,
  textIn,
} from "./ingredient-fields.ts";
import { nameFilter, page, refused, tapButton } from "./page.ts";

const defaultLabels: Record<DefaultName, string> = {
  "plan age days": "Days a recipe stays in the plan",
  "fresh shelf life days": "Days fresh food stays on hand, unless its ingredient says otherwise",
};

const secondNameLabels: Record<LocalNameField, string> = {
  catalanName: "Catalan",
  spanishName: "Spanish",
};

const isLocalNameField = (value: string): value is LocalNameField =>
  Object.hasOwn(secondNameLabels, value);

const ingredientPath = (key: string) => `/kitchen/ingredients/${encodeURIComponent(key)}`;

type KitchenIngredient = ShownIngredient & { recipeCount: number };

// Every ingredient evey shows, by name.
export function kitchenIngredients(store: Store): KitchenIngredient[] {
  const recipeCounts = new Map<string, number>();
  for (const { source } of store.recipes()) {
    for (const key of new Set(
      source.ingredients.map((line) => store.shownKey(line.ingredientKey)),
    )) {
      recipeCounts.set(key, (recipeCounts.get(key) ?? 0) + 1);
    }
  }
  return store
    .ingredients()
    .map((ingredient) => ({ ...ingredient, recipeCount: recipeCounts.get(ingredient.key) ?? 0 }))
    .sort((first, second) => first.name.localeCompare(second.name));
}

const stapleUses = ({ owner, recipeCount }: KitchenIngredient) => (owner?.staple ? recipeCount : 0);

function shopFields({ id, name }: Shop, index: number) {
  return html`<div class="shop-fields"><input type="text" name="name ${id}" value="${name}" aria-label="Name of shop ${index + 1}" required><button name="move up" value="${id}" aria-label="Move ${name} up"${index === 0 && " disabled"}>↑</button></div>`;
}

function shopsFrom(fields: Record<string, unknown>, held: Shop[]): Shop[] | undefined {
  const shops = held.map(({ id, name }) => ({
    id,
    name: String(fields[`name ${id}`] ?? name).trim(),
  }));
  if (shops.some(({ name }) => name === "")) return undefined;
  const movedIndex = shops.findIndex(({ id }) => id === fields["move up"]);
  if (movedIndex > 0) shops.splice(movedIndex - 1, 0, ...shops.splice(movedIndex, 1));
  const newName = textIn(fields, "new shop");
  return newName === "" ? shops : [...shops, { id: randomUUID(), name: newName }];
}

function countStepper(counted: string, count: number) {
  return html`<form method="post" action="/kitchen/counts" class="stepper"><input type="hidden" name="counted" value="${counted}">
<button name="count" value="${count - 1}" aria-label="One fewer"${count === 0 && " disabled"}>−</button><output>${count}</output>
<button name="count" value="${count + 1}" aria-label="One more">+</button></form>`;
}

function secondNameSelect(chosen: LocalNameField | undefined) {
  const languages = Object.entries(secondNameLabels);
  return html`<label>After the English name <select name="second name">${option("", "Nothing", chosen === undefined)}${languages.map(([value, label]) => option(value, label, value === chosen))}</select></label>`;
}

function kitchenPage(store: Store, now: Date) {
  const defaults = store.defaults();
  const today = dayOf(now);
  const shopNames = new Map(store.shops().map(({ id, name }) => [id, name]));
  const flaggedOutKeys = store.flaggedOut();
  const editableLine = ({ key, name }: Ingredient, content: unknown) =>
    html`<li data-name="${name.toLowerCase()}" data-line="${key}">${content}<a class="chevron" href="${ingredientPath(key)}" aria-label="Edit ${name}">›</a></li>`;
  const ingredientLine = (ingredient: Ingredient, onHand: boolean) => {
    const { key, name, owner } = ingredient;
    const lastDay = onHand ? store.lastDayOnHand(key) : undefined;
    const detail = [
      flaggedOutKeys.includes(key) && "on the shopping list",
      shopNames.get(owner?.shop ?? ""),
    ]
      .filter(Boolean)
      .join(" · ");
    const tap = `${onHand ? "take-out" : "put-on"} ${key}`;
    return editableLine(
      ingredient,
      tapButton({
        tap,
        pressed: onHand,
        name,
        detail,
        aside: lastDay && `until ${comingDay(lastDay, today)}`,
      }),
    );
  };
  const noShopLine = (ingredient: Ingredient) =>
    editableLine(
      ingredient,
      html`<span class="line-text"><span class="name">${ingredient.name}</span></span>`,
    );
  const countLine = ([counted, count]: [string, number]) =>
    html`<li><span class="line-text"><span class="name">${equipmentName(counted)}</span></span>${countStepper(counted, count)}</li>`;
  const utensilLine = (name: string) => {
    const owned = store.isOwned(name);
    const tap = `${owned ? "not-owned" : "owned"} ${name}`;
    return html`<li>${tapButton({ tap, pressed: owned, name })}</li>`;
  };
  const counts = Object.entries(store.counts());
  const utensils = utensilNames(store);
  const excludedFoods = store.excludedFoods();
  const ingredients = kitchenIngredients(store);
  const noShop = ingredients.filter(({ owner }) => !owner?.shop);
  const bought = ingredients.filter(({ owner }) => owner?.shop);
  const onHand = bought.filter(({ key }) => store.onHand(key, today));
  const notOnHand = bought.filter(({ key }) => !store.onHand(key, today));
  const inRecipes = notOnHand
    .filter(({ recipeCount }) => recipeCount > 0)
    .sort((first, second) => stapleUses(second) - stapleUses(first));
  const inNoRecipe = notOnHand.filter(({ recipeCount }) => recipeCount === 0);
  const defaultFields = defaultNames.map(
    (name) =>
      html`<label>${defaultLabels[name]} <input type="number" name="${name}" value="${defaults[name]}" min="1" max="${largestDefault}" step="1" required></label>`,
  );
  // Add and Save come first in their forms, because Enter presses a form's first button.
  return page(
    "kitchen",
    html`<div class="title-row"><h1>Kitchen</h1><a class="control" href="/kitchen/add">Add an ingredient</a></div>
<div class="columns"><section>
${nameFilter("ingredients")}
<form method="post" action="/kitchen/taps">
<h2>On hand <span class="count">${onHand.length}</span></h2>
<ul class="lines" id="on-hand">${onHand.map((ingredient) => ingredientLine(ingredient, true))}</ul>
<h2>Not on hand <span class="count">${inRecipes.length}</span></h2>
<ul class="lines" id="not-on-hand">${inRecipes.map((ingredient) => ingredientLine(ingredient, false))}</ul>
<div class="folds"><details id="no-recipe"><summary>In no recipe <span class="count">${inNoRecipe.length}</span></summary>
<ul class="lines">${inNoRecipe.map((ingredient) => ingredientLine(ingredient, false))}</ul></details></div>
</form>
</section><section class="keeps-in-view">
<h2>Set up</h2>
<div class="folds">
<details id="equipment"><summary>Equipment and utensils <span class="count">${counts.length + utensils.length}</span></summary>
<ul class="lines">${counts.map(countLine)}</ul>
<form method="post" action="/kitchen/equipment"><ul class="lines">${utensils.map(utensilLine)}</ul></form></details>
<details id="no-shop"><summary>Always on hand <span class="count">${noShop.length}</span></summary>
<ul class="lines">${noShop.map(noShopLine)}</ul></details>
<details id="diet"><summary>Diet rules <span class="count">${excludedFoods.length}</span></summary>
<form method="post" action="/kitchen/diet-rules" class="stacked">
<button class="shown-last">Add</button>
<p class="quiet">A recipe that names one of these foods can't be added until it is adapted.</p>
<ul class="lines">${excludedFoods.map((food) => html`<li><span class="line-text">${food}</span><button name="allow" value="${food}" aria-label="Remove ${food}">Remove</button></li>`)}</ul>
<label>Exclude a food <input type="text" name="exclude" autocapitalize="off"></label>
</form></details>
<details id="shops"><summary>Shops <span class="count">${store.shops().length}</span></summary>
<form method="post" action="/shops" class="stacked">
<button class="shown-last">Save</button>
${store.shops().map(shopFields)}
<label>Add a shop <input type="text" name="new shop"></label>
</form></details>
<details id="second-name"><summary>Ingredient names on the terminal</summary>
<form method="post" action="/kitchen/second-name" class="stacked">
<p class="quiet">A step or a session start with no room for them shows the English names alone.</p>
${secondNameSelect(store.secondNameField())}
<button>Save</button>
</form></details>
<details id="defaults"><summary>How long things last</summary>
<form method="post" action="/defaults" class="stacked">
${defaultFields}
<button>Save</button>
</form></details>
</div>
</section></div>`,
  );
}

const wayBackToKitchen = html`<p class="back"><a class="text-link" href="/kitchen">‹ Kitchen</a></p>`;

function addPage(shops: Shop[]) {
  const owner = startingOwnerHalf(shops);
  return page(
    "kitchen",
    html`${wayBackToKitchen}
<h1>Add an ingredient</h1>
<form method="post" action="/kitchen/ingredients" class="stacked" data-opens-next-page>
<p class="quiet">For food you have now: it joins what is on hand.</p>
<label>Name <input type="text" name="name" required autocapitalize="off"></label>
${kindField(owner)}
${shopField(owner, shops)}
<button>Add</button>
</form>`,
  );
}

function otherNamesSection({ key, name, otherNames = [] }: ShownIngredient) {
  if (otherNames.length === 0) return undefined;
  return html`<h2>Other names</h2>
<p class="quiet">evey counts each of these as ${name}. Separate one that is another food.</p>
<form method="post" action="${ingredientPath(key)}/other-names">
<ul class="lines">${otherNames.map((other) => html`<li><span class="line-text">${other.name}</span><button name="separate" value="${other.key}" aria-label="Separate ${other.name}">Separate</button></li>`)}</ul>
</form>`;
}

const localNameField = (label: string, name: LocalNameField, value = "") =>
  html`<label>${label} <input type="text" name="${name}" value="${value}" maxlength="${mostLocalNameCharacters}" autocapitalize="off" autocorrect="off" spellcheck="false"></label>`;

function ingredientPage(store: Store, ingredient: ShownIngredient) {
  const { key, name, catalanName, spanishName, owner } = ingredient;
  return page(
    "kitchen",
    html`${wayBackToKitchen}
<h1>${name}</h1>
<form method="post" action="${ingredientPath(key)}" class="stacked" data-opens-next-page data-goes-back>
${localNameField("Catalan name", "catalanName", catalanName)}
${localNameField("Spanish name", "spanishName", spanishName)}
${kindField(owner)}
<label>Shelf life in days, when fresh <input type="number" name="shelfLifeDays" value="${owner?.shelfLifeDays}" min="1" max="${largestDefault}" step="1" placeholder="${store.defaults()["fresh shelf life days"]}, the default"></label>
${shopField(owner, store.shops())}
<button>Save</button>
</form>${otherNamesSection(ingredient)}`,
  );
}

const noSuchIngredient = () =>
  refused("kitchen", "No such ingredient", "That ingredient isn't one evey knows.");

// A tap is posted as "put-on <ingredient key>" or "take-out <ingredient key>".
function tapFrom(tapText: string, store: Store, at: Date): Tap[] {
  const [change, ingredientKey] = tapText.split(" ");
  if (ingredientKey === undefined) return [];
  if (change === "put-on") return [{ kind: "marked on hand", ingredientKey, at }];
  if (change !== "take-out") return [];
  const staple = store.ingredient(ingredientKey)?.owner?.staple;
  return [{ kind: staple ? "flagged out" : "marked not on hand", ingredientKey, at }];
}

function putFoodOnHand(name: string, owner: OwnerHalf, store: Store, at: Date): boolean {
  const held = ingredientsNamed(store.ingredients(), name);
  if (held.length > 0) {
    store.applyTaps(held.map(({ key }) => ({ kind: "marked on hand", ingredientKey: key, at })));
    return true;
  }
  const newIngredient = ingredientFrom(name, owner);
  if (newIngredient === undefined) return false;
  store.addIngredient(newIngredient, "ingredient added", at);
  return true;
}

// A tap is posted as "owned <name>" or "not-owned <name>".
function applyOwnedTap(tapText: string, store: Store, at: Date) {
  const [, change, name] = tapText.match(/^(owned|not-owned) (.+)$/) ?? [];
  if (utensilNames(store).includes(name)) store.setOwned(name, change === "owned", at);
}

function countFrom(countText: string): number | undefined {
  const count = Number(countText);
  return /^\d+$/.test(countText) && Number.isSafeInteger(count) ? count : undefined;
}

export function kitchen(store: Store, clock: Clock) {
  return new Hono()
    .get("/kitchen", (context) => context.html(kitchenPage(store, clock())))
    .post("/kitchen/taps", async (context) => {
      const { tap } = await context.req.parseBody();
      store.applyTaps(tapFrom(String(tap), store, clock()));
      return context.redirect("/kitchen", 303);
    })
    .post("/kitchen/equipment", async (context) => {
      const { tap } = await context.req.parseBody();
      applyOwnedTap(String(tap), store, clock());
      return context.redirect("/kitchen", 303);
    })
    .post("/kitchen/counts", async (context) => {
      const fields = await context.req.parseBody();
      const counted = String(fields.counted);
      const count = countFrom(String(fields.count));
      if (count === undefined || !Object.hasOwn(store.counts(), counted)) {
        return context.html(
          refused(
            "kitchen",
            "Not changed",
            "Each kind of equipment, and the burners, has a count: a whole number from 0.",
          ),
          400,
        );
      }
      store.setCount(counted, count, clock());
      return context.redirect("/kitchen", 303);
    })
    .get("/kitchen/add", (context) => context.html(addPage(store.shops())))
    .post("/kitchen/ingredients", async (context) => {
      const fields = await context.req.parseBody();
      const owner = ownerHalfFrom(fields, store.shops());
      if (owner === undefined || !putFoodOnHand(textIn(fields, "name"), owner, store, clock())) {
        return context.html(
          refused(
            "kitchen",
            "Not added",
            "An ingredient needs a name in English, is staple or fresh, and its shop is one of yours or none.",
          ),
          400,
        );
      }
      return context.redirect("/kitchen", 303);
    })
    .get("/kitchen/ingredients/:key", (context) => {
      const ingredient = store.ingredient(context.req.param("key"));
      if (ingredient === undefined) return context.html(noSuchIngredient(), 404);
      return context.html(ingredientPage(store, ingredient));
    })
    .post("/kitchen/ingredients/:key", async (context) => {
      const key = context.req.param("key");
      if (store.ingredient(key) === undefined) return context.html(noSuchIngredient(), 404);
      const fields = await context.req.parseBody();
      const localNames = localNamesIn({
        catalanName: textIn(fields, "catalanName"),
        spanishName: textIn(fields, "spanishName"),
      });
      if (!Object.values(localNames).every(isLocalName)) {
        const reason = `The Catalan and the Spanish name are each at most ${mostLocalNameCharacters} characters.`;
        return context.html(refused("kitchen", "Not changed", reason), 400);
      }
      const owner = ownerHalfFrom(fields, store.shops());
      if (owner === undefined) {
        return context.html(
          refused(
            "kitchen",
            "Not changed",
            `An ingredient is staple or fresh, its shelf life is empty or a whole number of days from 1 to ${largestDefault}, and its shop is one of yours or none.`,
          ),
          400,
        );
      }
      store.editIngredient(key, { owner, ...localNames }, clock());
      return context.redirect("/kitchen", 303);
    })
    .post("/kitchen/ingredients/:key/other-names", async (context) => {
      const ingredient = store.ingredient(context.req.param("key"));
      if (ingredient === undefined) return context.html(noSuchIngredient(), 404);
      const { separate } = await context.req.parseBody();
      store.separateNames(String(separate), "ingredient separated", clock());
      return context.redirect(ingredientPath(ingredient.key), 303);
    })
    .post("/kitchen/diet-rules", async (context) => {
      const { allow, exclude } = await context.req.parseBody();
      if (allow !== undefined) store.allowFood(String(allow));
      else
        String(exclude ?? "")
          .split(",")
          .forEach(store.excludeFood);
      return context.redirect("/kitchen", 303);
    })
    .post("/kitchen/second-name", async (context) => {
      const { "second name": posted } = await context.req.parseBody();
      const chosen = String(posted);
      if (chosen !== "" && !isLocalNameField(chosen)) {
        const reason =
          "The terminal shows a Catalan name, a Spanish name or nothing after the English one.";
        return context.html(refused("kitchen", "Not changed", reason), 400);
      }
      store.chooseSecondName(chosen === "" ? undefined : chosen, clock());
      return context.redirect("/kitchen", 303);
    })
    .post("/shops", async (context) => {
      const shops = shopsFrom(await context.req.parseBody(), store.shops());
      if (shops === undefined) {
        return context.html(refused("kitchen", "Not changed", "Each shop needs a name."), 400);
      }
      store.saveShops(shops);
      return context.redirect("/kitchen", 303);
    })
    .post("/defaults", async (context) => {
      const fields = await context.req.parseBody();
      const defaults = Object.fromEntries(
        defaultNames.map((name) => [name, Number(fields[name] || NaN)]),
      ) as Defaults;
      if (!defaultNames.every((name) => isDayCount(defaults[name]))) {
        return context.html(
          refused(
            "kitchen",
            "Not changed",
            `Each default is a whole number from 1 to ${largestDefault}.`,
          ),
          400,
        );
      }
      store.setDefaults(defaults, clock());
      return context.redirect("/kitchen", 303);
    });
}
