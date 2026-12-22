// Kitchen: what is on hand and what is not, one tap to change each, and the defaults form.
import { Hono } from "hono";
import { html } from "hono/html";
import type { Clock } from "../clock.ts";
import { comingDay, dayOf } from "../days.ts";
import type { Ingredient } from "../recipe.ts";
import {
  type DefaultName,
  type Defaults,
  defaultNames,
  largestDefault,
  type Store,
  type Tap,
} from "../store.ts";
import { nameFilter, onHandButton, page, refused } from "./page.ts";

const defaultLabels: Record<DefaultName, string> = {
  "plan age days": "Days a recipe stays in the plan",
  "fresh shelf life days": "Days fresh food stays on hand, unless its ingredient says otherwise",
};

function listedIngredients(store: Store): Ingredient[] {
  const usedKeys = store
    .recipes()
    .flatMap(({ source }) => source.ingredients.map((line) => line.ingredientKey));
  return [...new Set(usedKeys)]
    .flatMap((key) => store.ingredient(key) ?? [])
    .filter((ingredient) => ingredient.owner?.shop)
    .sort((first, second) => first.name.localeCompare(second.name));
}

function kitchenPage(store: Store, now: Date) {
  const defaults = store.defaults();
  const today = dayOf(now);
  const shopNames = new Map(store.shops().map(({ id, name }) => [id, name]));
  const flaggedOutKeys = store.flaggedOut();
  const ingredientLine = ({ key, name, owner }: Ingredient, onHand: boolean) => {
    const lastDay = onHand ? store.lastDayOnHand(key) : undefined;
    const detail = [
      owner?.staple ? "staple" : "fresh",
      lastDay && `until ${comingDay(lastDay, today)}`,
      flaggedOutKeys.includes(key) && "on the shopping list",
      shopNames.get(owner?.shop ?? ""),
      owner?.shelfName,
    ]
      .filter(Boolean)
      .join(" · ");
    const lowerCaseNames = `${owner?.shelfName ?? ""} ${name}`.trim().toLowerCase();
    return html`<li data-name="${lowerCaseNames}">${onHandButton({ tap: `${onHand ? "take-out" : "put-on"} ${key}`, onHand, name, detail })}</li>`;
  };
  const ingredients = listedIngredients(store);
  const onHand = ingredients.filter(({ key }) => store.onHand(key, today));
  const notOnHand = ingredients.filter(({ key }) => !store.onHand(key, today));
  const defaultFields = defaultNames.map(
    (name) =>
      html`<label>${defaultLabels[name]} <input type="number" name="${name}" value="${defaults[name]}" min="1" max="${largestDefault}" step="1" required></label>`,
  );
  return page(
    "kitchen",
    html`<h1>Kitchen</h1>
${nameFilter("ingredients")}
<form method="post" action="/kitchen/taps">
<h2>On hand (${onHand.length})</h2>
<ul class="lines">${onHand.map((ingredient) => ingredientLine(ingredient, true))}</ul>
<h2>Not on hand (${notOnHand.length})</h2>
<ul class="lines">${notOnHand.map((ingredient) => ingredientLine(ingredient, false))}</ul>
</form>
<h2>Defaults</h2>
<form method="post" action="/defaults" class="stacked">
${defaultFields}
<button>Save</button>
</form>`,
  );
}

// A tap is posted as "put-on <ingredient key>" or "take-out <ingredient key>".
function tapFrom(tapText: string, store: Store, at: Date): Tap[] {
  const [change, ingredientKey] = tapText.split(" ");
  if (ingredientKey === undefined) return [];
  if (change === "put-on") return [{ kind: "marked on hand", ingredientKey, at }];
  if (change !== "take-out") return [];
  const staple = store.ingredient(ingredientKey)?.owner?.staple;
  return [{ kind: staple ? "flagged out" : "marked not on hand", ingredientKey, at }];
}

export function kitchen(store: Store, clock: Clock) {
  return new Hono()
    .get("/kitchen", (context) => context.html(kitchenPage(store, clock())))
    .post("/kitchen/taps", async (context) => {
      const { tap } = await context.req.parseBody();
      store.applyTaps(tapFrom(String(tap), store, clock()));
      return context.redirect("/kitchen", 303);
    })
    .post("/defaults", async (context) => {
      const fields = await context.req.parseBody();
      const defaults = Object.fromEntries(
        defaultNames.map((name) => [name, Number(fields[name] || NaN)]),
      ) as Defaults;
      if (
        !defaultNames.every(
          (name) =>
            Number.isSafeInteger(defaults[name]) &&
            defaults[name] >= 1 &&
            defaults[name] <= largestDefault,
        )
      ) {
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
