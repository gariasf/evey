// Recipes: every recipe by name, with what this project adds to it, the link to its source and its
// multiplier when it is planned.
import { Hono } from "hono";
import { html } from "hono/html";
import type { Clock } from "../clock.ts";
import type { Store } from "../store.ts";
import { byEnglishName, filterableNames, nameFilter, page } from "./page.ts";

function recipesPage(store: Store, now: Date) {
  const recipes = store.recipes().toSorted(byEnglishName);
  const plan = store.plan(now);
  const lines = recipes.map((recipe) => {
    const {
      source: { name, reference },
      additions: { batchRating, adaptation },
    } = recipe;
    const planned = plan.find((entry) => entry.recipe.id === recipe.id);
    const detail = [name.romaji, batchRating, `${reference.series}, day ${reference.day}`]
      .filter(Boolean)
      .join(" · ");
    return html`<li data-name="${filterableNames(recipe)}"><span class="line-text"><span class="name">${name.english}</span><span class="quiet">${detail}</span>${adaptation && html`<span class="quiet">Adapted: ${adaptation}</span>`}</span>
${planned && html`<b>×${planned.multiplier}</b>`}
<a class="control" href="${reference.video}" aria-label="Source of ${name.english}">Source</a></li>`;
  });
  return page(
    "recipes",
    html`<h1>Recipes <span class="quiet">${recipes.length}</span></h1>
${nameFilter}
<ul class="lines">${lines}</ul>`,
  );
}

export function recipes(store: Store, clock: Clock) {
  return new Hono().get("/recipes", (context) => context.html(recipesPage(store, clock())));
}
