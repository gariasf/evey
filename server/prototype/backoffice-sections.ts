// PROTOTYPE, never merged: the backoffice's four sections on the phone, each open choice switchable
// from the dark tab on the right edge. server/backoffice.ts is the real backoffice.
// It reads a store once, from data/prototype-173/store.sql when that dump is there and from the
// fixtures otherwise, and keeps every change in memory.
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { type Context, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { csrf } from "hono/csrf";
import { html, raw } from "hono/html";
import {
  addDays,
  dayOf,
  type Leftover,
  leftoverPresses,
  phoneDate,
  pressesOffered,
  weekday,
} from "../leftovers.ts";
import { isFlaggedOut, isOnHand, type PutOn } from "../pantry.ts";
import type { Ingredient, RecipeDocument, Step } from "../recipe.ts";
import { quantityWithUnit, scaledQuantity } from "../scaling.ts";
import { shoppingList } from "../shopping-list.ts";
import { multipliers, openLiveOrFixtureStore, restoreStore, type Store } from "../store.ts";

const dumpPath = "data/prototype-173/store.sql";
const port = 8173;
const freshShelfLifeDays = 5;
const thawedKeepDays = 2;
const corpusCounts = { recipes: 97, ingredients: 85 };
const timeChipMinutes = [20, 30, 45, 60];

const choices = {
  nav: {
    label: "Navigation",
    options: { top: "A · tabs at the top", bottom: "B · bar at the bottom" },
  },
  line: { label: "List line", options: { compact: "A · one line", roomy: "B · two lines" } },
  tap: { label: "Tap target", options: { "44": "A · 44 px", "56": "B · 56 px" } },
  picker: {
    label: "Picker",
    options: { stepper: "A · − ×N + on the line", row: "B · tap the line, then ×1 to ×6" },
  },
} as const;
type ChoiceName = keyof typeof choices;
type Variants = Record<ChoiceName, string>;
const choiceNames = Object.keys(choices) as ChoiceName[];

const sections = ["week", "shopping", "kitchen", "recipes"] as const;
type Section = (typeof sections)[number];
const sectionTitles: Record<Section, string> = {
  week: "Week",
  shopping: "Shopping",
  kitchen: "Kitchen",
  recipes: "Recipes",
};

type PrototypeState = {
  plan: { recipeId: string; multiplier: number }[];
  putOnByKey: Map<string, PutOn>;
  ingredients: Map<string, Ingredient>;
  leftovers: Leftover[];
  alertsShowing: boolean;
  cooking: boolean;
};

const englishName = (recipe: RecipeDocument) => recipe.source.name.english;

function readStore() {
  const directory = mkdtempSync(join(tmpdir(), "evey-prototype-173-"));
  const fromDump = existsSync(dumpPath);
  if (fromDump) restoreStore(readFileSync(dumpPath, "utf8"), join(directory, "restored.sqlite"));
  const store = fromDump
    ? openLiveOrFixtureStore(join(directory, "restored.sqlite"))
    : openLiveOrFixtureStore(undefined, join(directory, "fixture.sqlite"));
  const today = dayOf(new Date());
  const recipes = store.recipes();
  const ingredients = new Map<string, Ingredient>();
  for (const recipe of recipes) {
    for (const { ingredientKey } of recipe.source.ingredients) {
      const ingredient = store.ingredient(ingredientKey);
      if (ingredient) ingredients.set(ingredientKey, ingredient);
    }
  }
  const shops = store.shops();
  const leftovers = store.leftovers(today);
  store.close();
  if (!fromDump) {
    const fixtureRecipeCount = recipes.length;
    for (let copy = 1; recipes.length < corpusCounts.recipes; copy++) {
      const original = recipes[copy % fixtureRecipeCount];
      recipes.push({
        ...original,
        id: `${original.id}-copy-${copy}`,
        source: {
          ...original.source,
          name: { ...original.source.name, english: `${englishName(original)}, copy ${copy}` },
        },
        additions: { ...original.additions, handsOnMinutes: 10 + ((copy * 7) % 55) },
      });
    }
    for (let extra = 1; ingredients.size < corpusCounts.ingredients; extra++) {
      ingredients.set(`fixture-extra-${extra}`, {
        key: `fixture-extra-${extra}`,
        name: `fixture ingredient ${extra}`,
        owner: {
          shelfName: `Fixture shelf name ${extra}`,
          shop: shops[extra % shops.length].id,
          staple: extra % 3 === 0,
        },
      });
    }
    leftovers.push(
      { id: 1, dish: englishName(recipes[0]), cookedOn: addDays(today, -1), eatBy: today },
      {
        id: 2,
        dish: englishName(recipes[1]),
        cookedOn: addDays(today, -9),
        eatBy: addDays(today, 80),
        frozenOn: addDays(today, -8),
      },
    );
  }
  recipes.sort((first, second) => englishName(first).localeCompare(englishName(second)));
  const initial: PrototypeState = {
    plan: [],
    putOnByKey: new Map(),
    ingredients,
    leftovers,
    alertsShowing: false,
    cooking: false,
  };
  return { recipes, shops, initial, source: fromDump ? `the dump at ${dumpPath}` : "the fixtures" };
}

const { recipes, shops, initial, source } = readStore();
const recipesById = new Map(recipes.map((recipe) => [recipe.id, recipe]));
let state = structuredClone(initial);

function onHand(ingredientKey: string, today: string) {
  return isOnHand(
    state.ingredients.get(ingredientKey),
    state.putOnByKey.get(ingredientKey),
    today,
    freshShelfLifeDays,
  );
}

function plannedRecipes() {
  return state.plan.flatMap(({ recipeId, multiplier }) => {
    const recipe = recipesById.get(recipeId);
    return recipe ? [{ recipe, multiplier }] : [];
  });
}

function plannedMultiplier(recipeId: string) {
  return state.plan.find((entry) => entry.recipeId === recipeId)?.multiplier ?? 0;
}

// What shoppingList reads of a Store, answered from memory.
function storeInMemory() {
  return {
    flaggedOut: () =>
      [...state.putOnByKey]
        .filter(([key, putOn]) => isFlaggedOut(state.ingredients.get(key), putOn))
        .map(([key]) => key),
    plan: plannedRecipes,
    ingredient: (key: string) => state.ingredients.get(key),
    shops: () => shops,
    onHand,
  } as unknown as Store;
}

function minutesToEating(recipe: RecipeDocument) {
  const walkAwayMinutes = recipe.source.steps
    .filter((step) => step.timer?.attention === "walk-away")
    .reduce((sum, { timer }) => sum + (timer?.upToMinutes ?? timer?.minutes ?? 0), 0);
  return Math.ceil(((recipe.additions.handsOnMinutes ?? 0) + walkAwayMinutes) / 5) * 5;
}

function durationText(minutes: number) {
  if (minutes < 120) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}

function recipeDetail(recipe: RecipeDocument) {
  const { handsOnMinutes, batchRating } = recipe.additions;
  return [
    `about ${durationText(minutesToEating(recipe))}`,
    handsOnMinutes && `${handsOnMinutes} hands-on`,
    batchRating,
  ]
    .filter(Boolean)
    .join(" · ");
}

const shelfNameOf = (ingredient: Ingredient) => ingredient.owner?.shelfName ?? ingredient.name;
const shopNameOf = (ingredient: Ingredient) =>
  shops.find((shop) => shop.id === ingredient.owner?.shop)?.name;

function leavesText(leavesOn: string, today: string) {
  return `until ${leavesOn < addDays(today, 7) ? weekday(leavesOn) : phoneDate(leavesOn)}`;
}

const styles = `
:root { --tap: 44px; --accent: #0b6b58; --rule: #d9d9d9; --quiet: #5c5c5c; }
body.tap-56 { --tap: 56px; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { position: relative; margin: 0 auto; max-width: 40rem; font: 17px/1.35 system-ui, sans-serif; color: #111; background: #fff; -webkit-text-size-adjust: 100%; }
main { padding: 0 1rem 2rem; }
body.nav-bottom main { padding-bottom: calc(var(--tap) + 3rem + env(safe-area-inset-bottom)); }
h1 { font-size: 1.5rem; margin: 1rem 0 0.5rem; }
h2 { font-size: 1.1rem; margin: 1.5rem 0 0.25rem; }
a { color: var(--accent); }
ul, ol { list-style: none; margin: 0; padding: 0; }
button, input, select { font: inherit; color: inherit; }
input, select { font-weight: 400; }
button { touch-action: manipulation; cursor: pointer; }
.quiet { color: var(--quiet); font-size: 0.9rem; }

nav.sections { display: flex; background: #fff; z-index: 2; }
nav.sections a { flex: 1; display: grid; place-items: center; min-height: calc(var(--tap) + 4px); text-decoration: none; color: var(--quiet); font-weight: 600; font-size: 0.95rem; }
nav.sections a[aria-current] { color: var(--accent); }
body.nav-top nav.sections { position: sticky; top: 0; border-bottom: 1px solid var(--rule); }
body.nav-top nav.sections a[aria-current] { box-shadow: inset 0 -3px var(--accent); }
body.nav-bottom nav.sections { position: fixed; left: 0; right: 0; bottom: 0; max-width: 40rem; margin: 0 auto; border-top: 1px solid var(--rule); padding-bottom: env(safe-area-inset-bottom); }
body.nav-bottom nav.sections a[aria-current] { box-shadow: inset 0 3px var(--accent); }

.lines > li { border-bottom: 1px solid var(--rule); display: flex; flex-wrap: wrap; align-items: center; column-gap: 0.4rem; padding: 0.15rem 0; }
.lines > li.block { display: block; }
form.rowform { display: contents; }
.row { flex: 1; min-width: 0; min-height: var(--tap); display: flex; align-items: center; gap: 0.6rem; padding: 0.3rem 0; background: none; border: 0; text-align: left; text-decoration: none; color: inherit; }
.words { flex: 1; min-width: 0; }
.name { display: block; }
.detail { display: block; color: var(--quiet); font-size: 0.9rem; }
.short { flex: none; color: var(--quiet); font-size: 0.9rem; white-space: nowrap; }
body.line-compact .detail { display: none; }
body.line-compact .name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
body.line-roomy .short { display: none; }
body.line-roomy .row { padding: 0.55rem 0; }
.mark { flex: none; width: 1.5rem; height: 1.5rem; border: 2px solid var(--quiet); border-radius: 50%; display: grid; place-items: center; font-size: 0.85rem; color: #fff; }
.mark.on { background: var(--accent); border-color: var(--accent); }
.more { flex: none; align-self: stretch; min-width: var(--tap); min-height: var(--tap); display: grid; place-items: center; text-decoration: none; font-size: 1.5rem; color: var(--quiet); }

.action, .stepper button, .chips button, .timechips button, .presses button { min-width: var(--tap); min-height: var(--tap); padding: 0 0.7rem; border: 1px solid var(--rule); border-radius: 0.5rem; background: #fff; font-weight: 600; }
.action.primary { background: var(--accent); border-color: var(--accent); color: #fff; width: 100%; }
.stepper { flex: none; display: flex; align-items: center; }
.stepper button { padding: 0; font-size: 1.3rem; }
.stepper button:disabled { opacity: 0.35; }
.stepper output { min-width: 2.4rem; text-align: center; font-weight: 600; }
.chips, .presses { flex-basis: 100%; display: flex; gap: 0.3rem; padding-bottom: 0.5rem; }
.chips button { flex: 1; min-width: 0; padding: 0; }
.chips button[aria-pressed="true"], .timechips button[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: #fff; }
.planned-controls { flex-basis: 100%; display: flex; padding-bottom: 0.5rem; }
.planned-controls .chips { padding-bottom: 0; }
.timechips { display: flex; gap: 0.4rem; margin: 0.5rem 0; }
.timechips button { flex: 1; padding: 0; border-radius: 999px; }
input[type="search"], input[type="text"], input[type="number"], select { width: 100%; min-height: var(--tap); padding: 0 0.7rem; border: 1px solid var(--rule); border-radius: 0.5rem; background: #fff; }
[role="alert"], .cooking { background: #fff3cd; padding: 0.6rem 0.8rem; border-radius: 0.5rem; margin: 0.6rem 0; }
.cooking { background: #e3f1ee; display: flex; align-items: center; gap: 0.6rem; }
.cooking span { flex: 1; }
h2.shop { position: sticky; top: 0; z-index: 1; background: #fff; margin-bottom: 0; padding: 0.4rem 0; border-bottom: 2px solid #111; }
body.nav-top h2.shop { top: calc(var(--tap) + 5px); }
summary { min-height: var(--tap); display: flex; align-items: center; color: var(--quiet); cursor: pointer; }
form.stacked { display: grid; gap: 0.9rem; }
form.stacked label, form.stacked legend { display: grid; gap: 0.25rem; font-weight: 600; }
form.stacked fieldset { border: 0; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 0.4rem 1.2rem; }
form.stacked fieldset label { display: flex; align-items: center; gap: 0.4rem; min-height: var(--tap); font-weight: 400; }
form.stacked input[type="radio"] { width: 1.3rem; height: 1.3rem; }
.planbar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; margin: 0.6rem 0; }
.planbar .chips { padding-bottom: 0; }
.recipe li { padding: 0.45rem 0; border-bottom: 1px solid var(--rule); display: flex; gap: 0.6rem; align-items: baseline; }
.recipe .amount { flex: none; width: 5.5rem; font-weight: 600; }
.recipe .number { flex: none; width: 1.6rem; font-weight: 600; color: var(--quiet); }
.recipe .have { flex: none; margin-left: auto; color: var(--accent); font-size: 0.9rem; white-space: nowrap; }
.ours { background: #f3f3f3; border-radius: 0.5rem; padding: 0.2rem 0.8rem 0.6rem; margin-top: 1.5rem; }

details.prototype { position: absolute; right: 0; top: 0.35rem; z-index: 9; max-width: 19rem; background: #1b1b1b; color: #fff; font-size: 0.8rem; border-radius: 0.6rem 0 0 0.6rem; }
body.nav-top details.prototype { top: calc(var(--tap) + 5px + 0.35rem); }
details.prototype summary { min-height: 0; color: #fff; list-style: none; padding: 0.4rem 0.6rem; }
details.prototype summary::-webkit-details-marker { display: none; }
details.prototype form { display: grid; gap: 0.5rem; padding: 0 0.7rem 0.7rem; }
details.prototype fieldset { border: 0; margin: 0; padding: 0; }
details.prototype legend { font-weight: 700; padding: 0; }
details.prototype label { display: flex; align-items: center; gap: 0.4rem; min-height: 36px; }
details.prototype button { min-height: 40px; border: 1px solid #fff; border-radius: 0.5rem; background: none; color: #fff; }
`;

const script = `
const filterState = JSON.parse(sessionStorage.getItem(location.pathname) ?? "{}");
function applyFilter() {
  const search = document.querySelector("[data-filter]");
  if (!search) return;
  const text = (filterState.text ?? "").toLowerCase();
  const limit = Number(filterState.minutes ?? 0);
  if (search.value !== (filterState.text ?? "")) search.value = filterState.text ?? "";
  for (const chip of document.querySelectorAll("[data-minutes-limit]")) {
    chip.setAttribute("aria-pressed", String(Number(chip.dataset.minutesLimit) === limit));
  }
  for (const item of document.querySelectorAll("[data-name]")) {
    item.hidden = !item.dataset.name.includes(text) || (limit > 0 && Number(item.dataset.minutes) > limit);
  }
  sessionStorage.setItem(location.pathname, JSON.stringify(filterState));
}
document.addEventListener("input", (event) => {
  if (!event.target.matches("[data-filter]")) return;
  filterState.text = event.target.value;
  applyFilter();
});
document.addEventListener("click", (event) => {
  const chip = event.target.closest("[data-minutes-limit]");
  if (!chip) return;
  filterState.minutes = chip.dataset.minutesLimit;
  applyFilter();
});
document.addEventListener("submit", async (event) => {
  const form = event.target;
  if (!form.matches("[data-inline]")) return;
  event.preventDefault();
  const fields = new URLSearchParams(new FormData(form, event.submitter));
  const response = await fetch(form.action, { method: "POST", body: fields });
  const next = new DOMParser().parseFromString(await response.text(), "text/html");
  const openIds = [...document.querySelectorAll("main details[open]")].map((details) => details.id);
  document.querySelector("main").replaceWith(next.querySelector("main"));
  for (const id of openIds) document.getElementById(id)?.setAttribute("open", "");
  applyFilter();
});
applyFilter();
`;

function variantsOf(context: Context): Variants {
  const chosen = new URLSearchParams(getCookie(context, "variants") ?? "");
  return Object.fromEntries(
    choiceNames.map((name) => {
      const value = chosen.get(name) ?? "";
      return [name, value in choices[name].options ? value : Object.keys(choices[name].options)[0]];
    }),
  ) as Variants;
}

function prototypePanel(variants: Variants) {
  const letters = choiceNames
    .map((name) => (choices[name].options as Record<string, string>)[variants[name]][0])
    .join(" ");
  const groups = choiceNames.map(
    (name) => html`<fieldset><legend>${choices[name].label}</legend>
${Object.entries(choices[name].options).map(
  ([value, label]) =>
    html`<label><input type="radio" name="${name}" value="${value}" ${value === variants[name] ? "checked" : ""} onchange="this.form.requestSubmit()"> ${label}</label>`,
)}</fieldset>`,
  );
  return html`<details class="prototype"><summary>Proto · ${letters}</summary>
<form method="post" action="/prototype">
${groups}
<fieldset><legend>Stand-ins</legend>
<label><input type="checkbox" name="alerts" ${state.alertsShowing ? "checked" : ""} onchange="this.form.requestSubmit()"> Show the alerts</label>
<label><input type="checkbox" name="cooking" ${state.cooking ? "checked" : ""} onchange="this.form.requestSubmit()"> A session is running</label>
</fieldset>
<button name="reset" value="yes">Start over: empty plan, nothing on hand</button>
</form></details>`;
}

function page(section: Section, variants: Variants, body: unknown) {
  const links = sections.map(
    (name) =>
      html`<a href="/${name}" ${name === section ? raw('aria-current="page"') : ""}>${sectionTitles[name]}</a>`,
  );
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>evey prototype · ${sectionTitles[section]}</title>
<style>${raw(styles)}</style>
</head>
<body class="nav-${variants.nav} line-${variants.line} tap-${variants.tap}">
<nav class="sections">${links}</nav>
<main>
${body}
</main>
${prototypePanel(variants)}
<script>${raw(script)}</script>
</body>
</html>
`;
}

function planControl(recipeId: string, picker: string) {
  const multiplier = plannedMultiplier(recipeId);
  const recipeField = html`<input type="hidden" name="recipe" value="${recipeId}">`;
  if (picker === "stepper") {
    return html`<form method="post" action="/plan" data-inline class="stepper">${recipeField}
${multiplier > 0 && html`<button name="multiplier" value="${multiplier - 1}" aria-label="${multiplier === 1 ? "Remove from the plan" : "Once fewer"}">−</button><output>×${multiplier}</output>`}
<button name="multiplier" value="${multiplier + 1}" aria-label="${multiplier === 0 ? "Plan" : "Once more"}" ${multiplier === multipliers.length ? "disabled" : ""}>+</button></form>`;
  }
  return html`<form method="post" action="/plan" data-inline class="chips">${recipeField}
${multipliers.map((option) => html`<button name="multiplier" value="${option}" aria-pressed="${String(option === multiplier)}">×${option}</button>`)}</form>`;
}

function recipeWords(recipe: RecipeDocument) {
  return html`<span class="words"><span class="name">${englishName(recipe)}</span><span class="detail">${recipeDetail(recipe)}</span></span><span class="short">${durationText(minutesToEating(recipe))}</span>`;
}

function filterAttributes(recipe: RecipeDocument) {
  const { english, romaji } = recipe.source.name;
  return raw(
    `data-minutes="${minutesToEating(recipe)}" data-name="${`${english} ${romaji}`.toLowerCase().replaceAll('"', "")}"`,
  );
}

function pickerLine(recipe: RecipeDocument, picker: string) {
  const href = `/recipes/${recipe.id}?from=week`;
  if (picker === "stepper") {
    return html`<li ${filterAttributes(recipe)}><a class="row" href="${href}">${recipeWords(recipe)}</a>${planControl(recipe.id, picker)}</li>`;
  }
  const planned = plannedMultiplier(recipe.id) > 0;
  return html`<li ${filterAttributes(recipe)}><form method="post" action="/plan" data-inline class="rowform"><input type="hidden" name="recipe" value="${recipe.id}">
<button class="row" name="multiplier" value="${planned ? 0 : 1}"><span class="mark ${planned ? "on" : ""}">${planned ? "✓" : ""}</span>${recipeWords(recipe)}</button></form>
<a class="more" href="${href}" aria-label="Read ${englishName(recipe)}">›</a>
${planned && planControl(recipe.id, picker)}</li>`;
}

function leftoverLine(leftover: Leftover) {
  const dates =
    leftover.frozenOn === undefined
      ? `cooked ${phoneDate(leftover.cookedOn)} · eat by ${phoneDate(leftover.eatBy)}`
      : `frozen ${phoneDate(leftover.frozenOn)}`;
  return html`<li class="block"><span class="row"><span class="words"><span class="name">${leftover.dish}</span><span class="quiet">${dates}</span></span></span>
<form method="post" action="/leftovers/${leftover.id}" data-inline class="presses">${pressesOffered(
    leftover,
  ).map(
    (press) =>
      html`<button name="press" value="${press}">${press[0].toUpperCase()}${press.slice(1)}</button>`,
  )}</form></li>`;
}

function weekPage(variants: Variants) {
  const plan = plannedRecipes();
  const planLines = plan.map(
    ({
      recipe,
      multiplier,
    }) => html`<li><a class="row" href="/recipes/${recipe.id}?from=week"><span class="words"><span class="name">${englishName(recipe)}</span><span class="quiet">×${multiplier} · about ${durationText(minutesToEating(recipe))}</span></span></a>
<form method="post" action="/plan" data-inline><input type="hidden" name="recipe" value="${recipe.id}"><button class="action" name="multiplier" value="0">Remove</button></form>
<div class="planned-controls">${planControl(recipe.id, variants.picker)}</div></li>`,
  );
  const fridge = state.leftovers.filter((leftover) => leftover.frozenOn === undefined);
  const freezer = state.leftovers.filter((leftover) => leftover.frozenOn !== undefined);
  return page(
    "week",
    variants,
    html`<h1>Week</h1>
${
  state.alertsShowing &&
  html`<p role="alert"><b>Low battery:</b> charge the terminal.</p>
<p role="alert"><b>Backup stale:</b> last pushed ${addDays(dayOf(new Date()), -4)}.</p>`
}
${
  state.cooking &&
  plan.length > 0 &&
  html`<form method="post" action="/session/end" data-inline class="cooking"><span>Cooking now: <b>${englishName(plan[0].recipe)}</b></span><button class="action">End session</button></form>`
}
<h2>Plan${plan.length > 0 ? ` (${plan.length})` : ""}</h2>
${plan.length > 0 ? html`<ol class="lines">${planLines}</ol>` : html`<p class="quiet">Nothing planned. Pick below.</p>`}
<h2>Leftovers</h2>
${
  state.leftovers.length > 0
    ? html`<ul class="lines">${fridge.map(leftoverLine)}${freezer.map(leftoverLine)}</ul>`
    : html`<p class="quiet">Nothing in the fridge or the freezer.</p>`
}
<h2>Pick recipes</h2>
<div class="timechips">${timeChipMinutes.map((minutes) => html`<button type="button" data-minutes-limit="${minutes}">${minutes}</button>`)}<button type="button" data-minutes-limit="0">Any</button></div>
<input type="search" data-filter aria-label="Filter recipes by name" placeholder="Filter by name">
<ul class="lines">${recipes.map((recipe) => pickerLine(recipe, variants.picker))}</ul>`,
  );
}

function tickLine(
  ingredient: Ingredient,
  isOn: boolean,
  detail: string,
  short: string,
  name: string,
) {
  return html`<form method="post" action="/tick" data-inline class="rowform"><button class="row" name="ingredient" value="${ingredient.key}"><span class="mark ${isOn ? "on" : ""}">${isOn ? "✓" : ""}</span><span class="words"><span class="name">${name}</span><span class="detail">${detail}</span></span><span class="short">${short}</span></button></form>`;
}

function shoppingPage(variants: Variants) {
  const list = shoppingList(storeInMemory(), new Date());
  const toBuyCount = list.reduce((count, { toBuy }) => count + toBuy.length, 0);
  const groups = list.map(({ shop, toBuy, onHand: have }) => {
    const line = (isOn: boolean) => (entry: (typeof toBuy)[number]) =>
      html`<li>${tickLine(
        entry.ingredient,
        isOn,
        [entry.amounts, entry.ingredient.name].filter(Boolean).join(" · "),
        entry.amounts ?? "",
        entry.shelfName,
      )}</li>`;
    return html`<h2 class="shop">${shop.name} <span class="quiet">${toBuy.length} to buy</span></h2>
${toBuy.length > 0 ? html`<ul class="lines">${toBuy.map(line(false))}</ul>` : html`<p class="quiet">Nothing left to buy here.</p>`}
${have.length > 0 && html`<details id="on-hand-${shop.id}"><summary>On hand (${have.length})</summary><ul class="lines">${have.map(line(true))}</ul></details>`}`;
  });
  return page(
    "shopping",
    variants,
    html`<h1>Shopping <span class="quiet">${toBuyCount} to buy</span></h1>
${list.length > 0 ? groups : html`<p class="quiet">Nothing to buy: the plan is empty. Plan on <a href="/week">Week</a>.</p>`}`,
  );
}

function kitchenPage(variants: Variants) {
  const today = dayOf(new Date());
  const lines = [...state.ingredients.values()]
    .sort((first, second) => first.name.localeCompare(second.name))
    .map((ingredient) => {
      const isOn = onHand(ingredient.key, today);
      const putOn = state.putOnByKey.get(ingredient.key);
      const shopName = shopNameOf(ingredient);
      let short = ingredient.owner?.staple ? "staple" : "";
      if (shopName === undefined) short = "never bought";
      else if (isFlaggedOut(ingredient, putOn)) short = "flagged out";
      else if (isOn && putOn && !ingredient.owner?.staple) {
        short = leavesText(
          addDays(putOn, ingredient.owner?.shelfLifeDays ?? freshShelfLifeDays),
          today,
        );
      }
      const kind =
        shopName === undefined ? "always on hand" : ingredient.owner?.staple ? "staple" : "fresh";
      const detail = [kind, short !== kind && short, shopName, shelfNameOf(ingredient)]
        .filter(Boolean)
        .join(" · ");
      const filterName = `${ingredient.name} ${shelfNameOf(ingredient)}`.toLowerCase();
      return {
        isOn,
        line: html`<li data-name="${filterName}">${tickLine(ingredient, isOn, detail, short, ingredient.name)}<a class="more" href="/kitchen/${ingredient.key}" aria-label="Edit ${ingredient.name}">›</a></li>`,
      };
    });
  const have = lines.filter(({ isOn }) => isOn).map(({ line }) => line);
  const missing = lines.filter(({ isOn }) => !isOn).map(({ line }) => line);
  return page(
    "kitchen",
    variants,
    html`<h1>Kitchen</h1>
<input type="search" data-filter aria-label="Filter ingredients by name" placeholder="Filter by name">
<h2>On hand (${have.length})</h2>
${have.length > 0 ? html`<ul class="lines">${have}</ul>` : html`<p class="quiet">Nothing on hand yet. Tap what is in the kitchen.</p>`}
<h2>Not on hand (${missing.length})</h2>
<ul class="lines">${missing}</ul>
<details id="shops-and-defaults"><summary>Shops and defaults</summary>
<p class="quiet">Here for its place only: not wired in the prototype.</p>
<ol>${shops.map((shop) => html`<li>${shop.name}</li>`)}</ol>
<p>Fresh food keeps ${freshShelfLifeDays} days · a planned recipe stays 7 days</p></details>`,
  );
}

function ingredientPage(variants: Variants, ingredient: Ingredient) {
  const owner = ingredient.owner;
  return page(
    "kitchen",
    variants,
    html`<p><a href="/kitchen">‹ Kitchen</a></p>
<h1>${ingredient.name}</h1>
<form method="post" action="/kitchen/${ingredient.key}" class="stacked">
<label>Shelf name <input type="text" name="shelfName" value="${owner?.shelfName ?? ""}"></label>
<label>Shop <select name="shop"><option value="">No shop: never bought, always on hand</option>${shops.map((shop) => html`<option value="${shop.id}" ${shop.id === owner?.shop ? "selected" : ""}>${shop.name}</option>`)}</select></label>
<fieldset><legend>Kind</legend>
<label><input type="radio" name="staple" value="yes" ${owner?.staple ? "checked" : ""}> Staple: stays until flagged out</label>
<label><input type="radio" name="staple" value="" ${owner?.staple ? "" : "checked"}> Fresh: leaves after its shelf life</label></fieldset>
<label>Shelf life, in days <input type="number" name="shelfLifeDays" min="1" max="365" inputmode="numeric" value="${owner?.shelfLifeDays ?? ""}" placeholder="${freshShelfLifeDays}, the default"></label>
<button class="action primary">Save</button>
</form>`,
  );
}

function recipesPage(variants: Variants) {
  const lines = recipes.map((recipe) => {
    const multiplier = plannedMultiplier(recipe.id);
    return html`<li ${filterAttributes(recipe)}><a class="row" href="/recipes/${recipe.id}">${recipeWords(recipe)}${multiplier > 0 && html`<b>×${multiplier}</b>`}</a><a class="more" href="/recipes/${recipe.id}" tabindex="-1" aria-hidden="true">›</a></li>`;
  });
  return page(
    "recipes",
    variants,
    html`<h1>Recipes <span class="quiet">${recipes.length}</span></h1>
<input type="search" data-filter aria-label="Filter recipes by name" placeholder="Filter by name">
<ul class="lines">${lines}</ul>`,
  );
}

function stepAside({ timer, doneCue, equipment }: Step) {
  const minutes =
    timer &&
    `${timer.minutes}${timer.upToMinutes ? `–${timer.upToMinutes}` : ""} min ${timer.attention ?? ""}`;
  return [minutes, doneCue, equipment?.join(", ").replaceAll("-", " ")].filter(Boolean).join(" · ");
}

function recipePage(variants: Variants, recipe: RecipeDocument, from: Section) {
  const today = dayOf(new Date());
  const { source: recipeSource, additions } = recipe;
  const multiplier = plannedMultiplier(recipe.id);
  const ingredientLines = recipeSource.ingredients.map((line) => {
    const ingredient = state.ingredients.get(line.ingredientKey);
    const quantity = scaledQuantity(line, multiplier || 1);
    return html`<li><span class="amount">${quantity === undefined ? "" : quantityWithUnit(quantity, line.unit)}</span><span>${ingredient ? shelfNameOf(ingredient) : line.ingredientKey}${line.note && html` <span class="quiet">${line.note}</span>`}</span>${onHand(line.ingredientKey, today) && html`<span class="have">✓ on hand</span>`}</li>`;
  });
  const stepsById = new Map(recipeSource.steps.map((step) => [step.id, step]));
  const stepLines = recipeSource.displayOrder.flatMap((id, index) => {
    const step = stepsById.get(id);
    if (!step) return [];
    const aside = stepAside(step);
    return [
      html`<li><span class="number">${index + 1}</span><span>${step.text}${aside && html`<br><span class="quiet">${aside}</span>`}</span></li>`,
    ];
  });
  const ours = [
    additions.batchRating && `Batch: ${additions.batchRating}`,
    additions.keepTime &&
      `Keeps: ${[additions.keepTime.days && `${additions.keepTime.days} days`, additions.keepTime.note].filter(Boolean).join(". ")}`,
    additions.tip && `Tip: ${additions.tip}`,
    additions.airFryerNote && `Air fryer: ${additions.airFryerNote}`,
    additions.sessionOrdering && `Session ordering: ${additions.sessionOrdering}`,
    additions.traditionalVersion && `Traditionally: ${additions.traditionalVersion}`,
    additions.utensils?.length && `Utensils: ${additions.utensils.join(", ")}`,
    additions.adaptation && `Adapted: ${additions.adaptation}`,
  ].filter(Boolean);
  const { reference } = recipeSource;
  return page(
    from,
    variants,
    html`<p><a href="/${from}">‹ ${sectionTitles[from]}</a></p>
<article class="recipe">
<h1>${englishName(recipe)}</h1>
<p class="quiet">${recipeSource.name.romaji} · ${recipeDetail(recipe)}${additions.servings && ` · serves ${additions.servings}`}</p>
<div class="planbar"><b>${multiplier > 0 ? `In the plan ×${multiplier}` : "Plan it"}</b>${planControl(recipe.id, variants.picker)}
${multiplier > 0 && html`<form method="post" action="/plan" data-inline><input type="hidden" name="recipe" value="${recipe.id}"><button class="action" name="multiplier" value="0">Remove</button></form>`}</div>
<h2>Ingredients${multiplier > 1 ? ` ×${multiplier}` : ""}</h2>
<ul>${ingredientLines}</ul>
<h2>Steps</h2>
<ol>${stepLines}</ol>
${recipeSource.notes?.length && html`<h2>Notes</h2><ul>${recipeSource.notes.map((note) => html`<li>${note}</li>`)}</ul>`}
${ours.length > 0 && html`<section class="ours"><h2>Added by evey, not the source</h2><ul>${ours.map((addition) => html`<li>${addition}</li>`)}</ul></section>`}
<p><a href="${reference.video}">${reference.series}, day ${reference.day}</a>, by ${reference.author}</p>
</article>`,
  );
}

function pressLeftover(id: number, press: string, today: string) {
  const leftover = state.leftovers.find((candidate) => candidate.id === id);
  const offered = leftoverPresses.find((candidate) => candidate === press);
  if (!leftover || !offered || !pressesOffered(leftover).includes(offered)) return;
  if (offered === "finished") {
    state.leftovers = state.leftovers.filter((other) => other !== leftover);
  } else if (offered === "thawed") {
    delete leftover.frozenOn;
    leftover.eatBy = addDays(today, thawedKeepDays);
  } else if (offered === "froze all") {
    leftover.frozenOn = today;
  } else {
    const nextId = Math.max(...state.leftovers.map((other) => other.id)) + 1;
    state.leftovers.push({ ...leftover, id: nextId, frozenOn: today });
  }
}

const back = (context: Context) => context.redirect(context.req.header("Referer") ?? "/", 303);

const prototype = new Hono()
  .use(
    csrf({
      origin: (origin, context) => URL.parse(origin)?.host === new URL(context.req.url).host,
    }),
  )
  .get("/", (context) => context.redirect("/week"))
  .get("/week", (context) => context.html(weekPage(variantsOf(context))))
  .get("/shopping", (context) => context.html(shoppingPage(variantsOf(context))))
  .get("/kitchen", (context) => context.html(kitchenPage(variantsOf(context))))
  .get("/kitchen/:key", (context) => {
    const ingredient = state.ingredients.get(context.req.param("key"));
    return ingredient
      ? context.html(ingredientPage(variantsOf(context), ingredient))
      : context.notFound();
  })
  .get("/recipes", (context) => context.html(recipesPage(variantsOf(context))))
  .get("/recipes/:id", (context) => {
    const recipe = recipesById.get(context.req.param("id"));
    const from = context.req.query("from") === "week" ? "week" : "recipes";
    return recipe
      ? context.html(recipePage(variantsOf(context), recipe, from))
      : context.notFound();
  })
  .post("/plan", async (context) => {
    const fields = await context.req.parseBody();
    const recipeId = String(fields.recipe);
    const multiplier = Number(fields.multiplier);
    const entry = state.plan.find((candidate) => candidate.recipeId === recipeId);
    if (multiplier === 0) state.plan = state.plan.filter((candidate) => candidate !== entry);
    else if (!multipliers.includes(multiplier) || !recipesById.has(recipeId)) return back(context);
    else if (entry) entry.multiplier = multiplier;
    else state.plan.push({ recipeId, multiplier });
    return back(context);
  })
  .post("/tick", async (context) => {
    const key = String((await context.req.parseBody()).ingredient);
    const today = dayOf(new Date());
    if (state.ingredients.get(key)?.owner?.shop) {
      state.putOnByKey.set(key, onHand(key, today) ? null : today);
    }
    return back(context);
  })
  .post("/kitchen/:key", async (context) => {
    const ingredient = state.ingredients.get(context.req.param("key"));
    if (!ingredient) return context.notFound();
    const fields = await context.req.parseBody();
    const shelfLifeDays = Number(fields.shelfLifeDays);
    ingredient.owner = {
      staple: fields.staple === "yes",
      ...(fields.shelfName && { shelfName: String(fields.shelfName) }),
      ...(fields.shop && { shop: String(fields.shop) }),
      ...(shelfLifeDays >= 1 && { shelfLifeDays }),
    };
    return context.redirect("/kitchen", 303);
  })
  .post("/leftovers/:id", async (context) => {
    const { press } = await context.req.parseBody();
    pressLeftover(Number(context.req.param("id")), String(press), dayOf(new Date()));
    return back(context);
  })
  .post("/session/end", (context) => {
    state.cooking = false;
    return back(context);
  })
  .post("/prototype", async (context) => {
    const fields = await context.req.parseBody();
    if (fields.reset) state = structuredClone(initial);
    else {
      state.alertsShowing = fields.alerts === "on";
      state.cooking = fields.cooking === "on";
    }
    const chosen = new URLSearchParams(choiceNames.map((name) => [name, String(fields[name])]));
    setCookie(context, "variants", chosen.toString(), { path: "/", maxAge: 30 * 24 * 60 * 60 });
    return back(context);
  });

serve({ fetch: prototype.fetch, hostname: "0.0.0.0", port }, () => {
  console.log(
    `evey prototype #173 on port ${port}: ${recipes.length} recipes, ${initial.ingredients.size} ingredients, from ${source}`,
  );
});
