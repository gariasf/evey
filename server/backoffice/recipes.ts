// Recipes: every recipe by name, with what this project adds to it and the link to its source.
import { Hono } from "hono";
import { html } from "hono/html";
import type { Store } from "../store.ts";
import { byEnglishName, filterName, page } from "./page.ts";

function recipesPage(store: Store) {
  const recipes = store.recipes().toSorted(byEnglishName);
  const lines = recipes.map((recipe) => {
    const {
      source: { name, reference },
      additions: { batchRating, adaptation },
    } = recipe;
    const detail = [name.romaji, batchRating, `${reference.series}, day ${reference.day}`]
      .filter(Boolean)
      .join(" · ");
    return html`<li data-name="${filterName(recipe)}"><span class="words"><span class="name">${name.english}</span><span class="quiet">${detail}</span>${adaptation && html`<span class="quiet">Adapted: ${adaptation}</span>`}</span>
<a class="control" href="${reference.video}" aria-label="Source of ${name.english}">Source</a></li>`;
  });
  return page(
    "recipes",
    html`<h1>Recipes <span class="quiet">${recipes.length}</span></h1>
<input type="search" data-filter aria-label="Filter recipes by name" placeholder="Filter by name">
<ul class="lines">${lines}</ul>`,
  );
}

export function recipes(store: Store) {
  return new Hono().get("/recipes", (context) => context.html(recipesPage(store)));
}
