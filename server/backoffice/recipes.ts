// Recipes: every recipe by name, a recipe's page, and the way a pasted one joins them.
import { type Context, Hono } from "hono";
import { html } from "hono/html";
import type { Clock } from "../clock.ts";
import { dayOf } from "../days.ts";
import { needsLabel } from "../owned.ts";
import type { RecipeDocument, Step, Timer } from "../recipe.ts";
import { readPastedRecipe } from "../recipe-import.ts";
import { recipePrompt } from "../recipe-prompt.ts";
import { equipmentName, placeInSeries, shownIngredient, stepsInDisplayOrder } from "../screens.ts";
import type { Store } from "../store.ts";
import { chipMinutesFrom, timeToEatingLabel } from "../time-to-eating.ts";
import {
  byEnglishName,
  filterableNames,
  nameFilter,
  page,
  refused,
  type Section,
  sectionTitles,
  stepper,
  weekPickerPath,
} from "./page.ts";

function recipesPage(store: Store, now: Date) {
  const recipes = store.recipes().toSorted(byEnglishName);
  const plan = store.plan(now);
  const lines = recipes.map((recipe) => {
    const planned = plan.find((entry) => entry.recipe.id === recipe.id);
    const detail = [timeToEatingLabel(recipe), recipe.additions.batchRating]
      .filter(Boolean)
      .join(" · ");
    return html`<li data-name="${filterableNames(recipe)}"><a class="line-link" href="/recipes/${encodeURIComponent(recipe.id)}"><span class="line-text"><span class="name">${recipe.source.name.english}</span><span class="quiet">${detail}</span></span>
${planned && html`<b>×${planned.multiplier}</b>`}<span class="chevron" aria-hidden="true">›</span></a></li>`;
  });
  return page(
    "recipes",
    html`<h1>Recipes <span class="quiet">${recipes.length}</span></h1>
<p><a class="control" href="/recipes/add">Add a recipe</a></p>
${nameFilter("recipes")}
<ul class="lines">${lines}</ul>`,
  );
}

function timerText({ minutes, upToMinutes, attention }: Timer) {
  const range = upToMinutes === undefined ? minutes : `${minutes}–${upToMinutes}`;
  return html`${range} min${attention && html` <i>${attention}</i>`}`;
}

function stepLine({ text, timer, doneCue, equipment = [] }: Step, index: number) {
  const details = [
    timer && timerText(timer),
    doneCue,
    equipment.length > 0 && html`<i>${equipment.map(equipmentName).join(", ")}</i>`,
  ].filter(Boolean);
  return html`<li><b class="number">${index + 1}</b><span>${text}${details.length > 0 && html` <span class="quiet detail">${details.map((detail, position) => html`${position > 0 && " · "}${detail}`)}</span>`}</span></li>`;
}

function keepTimeText({ days, note }: NonNullable<RecipeDocument["additions"]["keepTime"]>) {
  return [days !== undefined && `${days} ${days === 1 ? "day" : "days"}.`, note]
    .filter(Boolean)
    .join(" ");
}

function ourAdditions({ additions }: RecipeDocument) {
  const { keepTime, servings, utensils = [] } = additions;
  const labelled = {
    "Batch rating": additions.batchRating,
    Keeps: keepTime && keepTimeText(keepTime),
    Servings: servings && `${servings} at ×1`,
    "Air fryer": additions.airFryerNote,
    "Traditional version": additions.traditionalVersion,
    Tip: additions.tip,
    Utensils: utensils.join(", "),
  };
  return Object.entries(labelled)
    .filter(([, text]) => text)
    .map(([label, text]) => html`<li><span><b>${label}:</b> ${text}</span></li>`);
}

type PlanState = { multiplier: number | undefined; control: unknown };

function recipeText(store: Store, now: Date, recipe: RecipeDocument, plan?: PlanState) {
  const { source, additions } = recipe;
  const { name, reference, notes = [] } = source;
  const series = placeInSeries(reference);
  const today = dayOf(now);
  const needs = needsLabel(store, recipe);
  const ingredientLines = source.ingredients.map((line) => {
    const shown = shownIngredient(line, store.ingredient, plan?.multiplier ?? 1, true);
    return html`<li><b class="amount">${shown.quantityText}</b><span>${shown.showsShelfName ? html`<i>${shown.name}</i>` : shown.name}${line.note && html` <span class="quiet">${line.note}</span>`}</span>${store.onHand(line.ingredientKey, today) && html`<span class="on-hand">✓ on hand</span>`}</li>`;
  });
  return html`<h1>${name.english}</h1>
<p class="quiet">${name.romaji}</p>
<p>Source: <a class="text-link" href="${reference.link}" target="_blank">${series || reference.author}</a>${series && `, by ${reference.author}`}</p>
${additions.adaptation && html`<p>Adapted: ${additions.adaptation}</p>`}
${needs && html`<p>${needs}</p>`}
${plan?.control}
<h2>Ingredients</h2>
<ul class="read">${ingredientLines}</ul>
<h2>Steps</h2>
<ol class="read">${stepsInDisplayOrder(source).map(stepLine)}</ol>
${notes.length > 0 && html`<h2>Notes from the source</h2><ul class="read">${notes.map((note) => html`<li>${note}</li>`)}</ul>`}
<section class="ours"><h2>Added by evey, not the source</h2>
<ul class="read">${ourAdditions(recipe)}</ul>
<p class="quiet">In the ingredients and steps, what is in italics is evey's too.</p></section>`;
}

function recipePage(store: Store, now: Date, recipe: RecipeDocument, back: BackLink) {
  const multiplier = store.plan(now).find((entry) => entry.recipe.id === recipe.id)?.multiplier;
  const control = html`<div class="plan-control"><b>${multiplier === undefined ? "Not planned" : "Planned"}</b>${stepper(recipe.id, multiplier ?? 0)}</div>`;
  return page(
    back.section,
    html`<p><a class="text-link" href="${back.href}">‹ ${sectionTitles[back.section]}</a></p>
${recipeText(store, now, recipe, { multiplier, control })}`,
  );
}

const wayBackToRecipes = html`<p><a class="text-link" href="/recipes">‹ Recipes</a></p>`;

const pasteForm = (pastedText: string) =>
  html`<form method="post" action="/recipes/review" class="stacked">
<label>The recipe document <textarea name="pasted" required autocapitalize="off" autocorrect="off" spellcheck="false">${pastedText}</textarea></label>
<button>Review</button>
</form>`;

const promptToCopy = (store: Store) =>
  html`<p>Copy this prompt into an assistant, with the recipe's link and text after it. Then paste its answer below.</p>
<textarea id="prompt" class="prompt" readonly aria-label="The prompt">${recipePrompt(store)}</textarea>
<p><button type="button" data-copies="prompt">Copy the prompt</button></p>`;

function addPage(store: Store, pastedText = "", problems: string[] = []) {
  return page(
    "recipes",
    html`${wayBackToRecipes}
<h1>Add a recipe</h1>
${
  problems.length > 0
    ? html`<div role="alert"><p>This recipe can't join yet:</p>
<ul>${problems.map((problem) => html`<li>${problem}</li>`)}</ul></div>`
    : promptToCopy(store)
}
${pasteForm(pastedText)}`,
  );
}

function reviewPage(store: Store, now: Date, recipe: RecipeDocument, pastedText: string) {
  return page(
    "recipes",
    html`${wayBackToRecipes}
<div role="alert">Not in evey yet. Compare it with its source, then approve it.</div>
<form method="post" action="/recipes/approve" data-opens-next-page>
<textarea name="pasted" hidden>${pastedText}</textarea>
<button>Approve</button>
</form>
${recipeText(store, now, recipe)}
<details id="pasted"><summary>Change the document</summary>
${pasteForm(pastedText)}</details>`,
  );
}

async function readPaste(context: Context, store: Store) {
  const pastedText = String((await context.req.parseBody()).pasted ?? "");
  return { pastedText, read: readPastedRecipe(pastedText, store) };
}

type BackLink = { section: Section; href: string };

function backLink(from: string | undefined, within: string | undefined): BackLink {
  return from === "week"
    ? { section: "week", href: weekPickerPath(chipMinutesFrom(within)) }
    : { section: "recipes", href: "/recipes" };
}

export function recipes(store: Store, clock: Clock) {
  return new Hono()
    .get("/recipes", (context) => context.html(recipesPage(store, clock())))
    .get("/recipes/add", (context) => context.html(addPage(store)))
    .post("/recipes/review", async (context) => {
      const { pastedText, read } = await readPaste(context, store);
      if ("problems" in read) return context.html(addPage(store, pastedText, read.problems), 400);
      return context.html(reviewPage(store, clock(), read.recipe, pastedText));
    })
    .post("/recipes/approve", async (context) => {
      const { pastedText, read } = await readPaste(context, store);
      if ("problems" in read) return context.html(addPage(store, pastedText, read.problems), 400);
      store.approveRecipe(read.recipe, clock());
      return context.redirect(`/recipes/${read.recipe.id}`, 303);
    })
    .get("/recipes/:id", (context) => {
      const recipe = store.recipe(context.req.param("id"));
      if (recipe === undefined) {
        return context.html(
          refused("recipes", "No such recipe", "That recipe isn't one evey knows."),
          404,
        );
      }
      const back = backLink(context.req.query("from"), context.req.query("within"));
      return context.html(recipePage(store, clock(), recipe, back));
    });
}
