// Recipes: every recipe by name, a recipe's page, and the way a pasted one joins them.
import { type Context, Hono } from "hono";
import { html } from "hono/html";
import type { Clock } from "../../../server/clock.ts";
import { dayOf } from "../../../server/days.ts";
import { needsLabel } from "../../../server/owned.ts";
import {
  contentHash,
  type Ingredient,
  type RecipeDocument,
  type Step,
  type Timer,
} from "../../../server/recipe.ts";
import {
  dietProblems,
  fitProblems,
  ingredientLookup,
  type ReadRecipe,
  readPastedRecipe,
  withIngredientKeys,
} from "../../../server/recipe-import.ts";
import { recipePrompt } from "../../../server/recipe-prompt.ts";
import type { Renderer } from "../../../server/renderer.ts";
import {
  equipmentName,
  hasOwnName,
  placeInSeries,
  shownIngredient,
  stepsInDisplayOrder,
} from "../../../server/screens.ts";
import type { Shop, Store } from "../../../server/store.ts";
import { chipMinutesFrom, timeToEatingLabel } from "../../../server/time-to-eating.ts";
import { isVocabularyEntry, type NewWords, newWords, type VocabularyEntry } from "../../../server/vocabulary.ts";
import {
  kindField,
  option,
  ownerHalfFrom,
  shelfNameField,
  shopField,
  textIn,
} from "./ingredient-fields.ts";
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

function recipeDetail(recipe: RecipeDocument) {
  return [timeToEatingLabel(recipe), recipe.additions.batchRating].filter(Boolean).join(" · ");
}

function recipesPage(store: Store, now: Date) {
  const recipes = store.recipes().toSorted(byEnglishName);
  const plan = store.plan(now);
  const lines = recipes.map((recipe) => {
    const planned = plan.find((entry) => entry.recipe.id === recipe.id);
    return html`<li data-name="${filterableNames(recipe)}"><a class="line-link" href="/recipes/${encodeURIComponent(recipe.id)}"><span class="line-text"><span class="name">${recipe.source.name.english}</span><span class="quiet">${recipeDetail(recipe)}</span></span>
${planned && html`<b class="times">×${planned.multiplier}</b>`}<span class="chevron" aria-hidden="true">›</span></a></li>`;
  });
  return page(
    "recipes",
    html`<div class="title-row"><h1>Recipes <span class="count">${recipes.length}</span></h1><a class="control" href="/recipes/add">Add</a></div>
${nameFilter("recipes")}
<ul class="lines">${lines}</ul>
<p><a class="text-link" href="/recipes/delete">Delete recipes</a></p>`,
  );
}

function deletePage(store: Store, now: Date, tickedIds: string[]) {
  const refusal = store.deletionRefusal(tickedIds, now);
  const cookedRecipeId = store.session(now)?.recipeId;
  const plannedIds = store.plan(now).map(({ recipe }) => recipe.id);
  const lines = store
    .recipes()
    .toSorted(byEnglishName)
    .map((recipe) => {
      const { id, source } = recipe;
      const keptFor =
        id === cookedRecipeId
          ? "being cooked"
          : plannedIds.includes(id) && "planned: take it off the plan first";
      const state = keptFor ? " disabled" : tickedIds.includes(id) && " checked";
      return html`<li><label class="choice"><input type="checkbox" name="recipe" value="${id}"${state}><span class="line-text"><span class="name">${source.name.english}</span><span class="quiet">${keptFor || recipeDetail(recipe)}</span></span></label></li>`;
    });
  return page(
    "recipes",
    html`${wayBackToRecipes}
<h1>Delete recipes</h1>
${refusal && html`<div role="alert">Nothing deleted yet: ${refusal}.</div>`}
<p>Tick the ones to delete. They can't be brought back from here.</p>
<form method="post" action="/recipes/delete" data-opens-next-page onsubmit="return confirm('Delete for good: ' + this.querySelectorAll(':checked').length + ' ticked?')">
<ul class="lines">${lines}</ul>
<div class="stays"><button class="deletes" disabled>Delete</button></div>
</form>
<script>
{
  const form = document.querySelector('[action="/recipes/delete"]');
  const button = form.querySelector(".deletes");
  const showCount = () => {
    const count = form.querySelectorAll(":checked").length;
    button.disabled = count === 0;
    button.textContent = count === 0 ? "Tick what to delete" : "Delete " + count + (count === 1 ? " recipe" : " recipes");
  };
  form.addEventListener("change", showCount);
  addEventListener("pageshow", showCount);
}
</script>`,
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

function recipeText(
  store: Store,
  now: Date,
  recipe: RecipeDocument,
  { plan, newIngredients = [] }: { plan?: PlanState; newIngredients?: Ingredient[] },
) {
  const { source, additions } = recipe;
  const { name, reference, notes = [] } = source;
  const series = placeInSeries(reference);
  const today = dayOf(now);
  const needs = needsLabel(store, recipe);
  const newKeys = new Set(newIngredients.map(({ key }) => key));
  const ingredientByKey = ingredientLookup({ newIngredients }, store);
  const ingredientLines = source.ingredients.map((line) => {
    const onHand = !newKeys.has(line.ingredientKey) && store.onHand(line.ingredientKey, today);
    const shown = shownIngredient(line, ingredientByKey, plan?.multiplier ?? 1, true);
    return html`<li><b class="amount">${shown.quantityText}</b><span>${shown.showsShelfName ? html`<i>${shown.name}</i>` : shown.name}${line.note && html` <span class="quiet">${line.note}</span>`}</span>${onHand && html`<span class="on-hand">✓ on hand</span>`}</li>`;
  });
  return html`<h1>${name.english}</h1>
<p class="quiet under-title">${hasOwnName(name) && html`${name.romaji}<br>`}${recipeDetail(recipe)}<br>From <a class="text-link" href="${reference.link}" target="_blank">${series || reference.author}</a>${series && ` by ${reference.author}`}</p>
${additions.adaptation && html`<p>Adapted: ${additions.adaptation}</p>`}
${needs && html`<p>${needs}</p>`}
${plan?.control}
<h2>Ingredients ${plan?.multiplier && html`<span class="count">for ×${plan.multiplier}</span>`}</h2>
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
    html`<p class="back"><a class="text-link" href="${back.href}">‹ ${sectionTitles[back.section]}</a></p>
${recipeText(store, now, recipe, { plan: { multiplier, control } })}
<details id="correct"><summary>Correct this recipe</summary>
<p>Copy this document to an assistant and say what is wrong. Then <a class="text-link" href="/recipes/add">paste its answer</a>. You review it before it replaces this recipe.</p>
<textarea id="document" class="prompt" readonly aria-label="The recipe's document">${JSON.stringify(recipe, null, 2)}</textarea>
<p><button type="button" data-copies="document">Copy the document</button></p></details>`,
  );
}

const wayBackToRecipes = html`<p class="back"><a class="text-link" href="/recipes">‹ Recipes</a></p>`;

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
<h1>Add or correct a recipe</h1>
${
  problems.length > 0
    ? html`<div role="alert"><p>This recipe can't be approved yet:</p>
<ul>${problems.map((problem) => html`<li>${problem}</li>`)}</ul></div>`
    : promptToCopy(store)
}
${pasteForm(pastedText)}`,
  );
}

// Enter in a field presses a form's first button, so a disabled one keeps it from approving.
const noApprovalByEnter = html`<button disabled hidden></button>`;

function newIngredientFields(
  { key, name, owner }: Ingredient,
  knownOptions: unknown[],
  shops: Shop[],
) {
  return html`<fieldset><legend>${name}</legend>
<label>Does evey know it under another name? <select name="${key}.sameAs">${option("", "No, add it")}${knownOptions}</select></label>
<details id="new-${key}"><summary>Change how it joins</summary>
<label>Name <input type="text" name="${key}.name" value="${name}"></label>
${kindField(owner, `${key}.`)}
${shopField(owner, shops, `${key}.`)}
${shelfNameField(owner, `${key}.`)}</details></fieldset>`;
}

function newIngredientsSection(store: Store, newIngredients: Ingredient[]) {
  const shops = store.shops();
  const knownOptions = store
    .ingredients()
    .sort((first, second) => first.name.localeCompare(second.name))
    .map(({ key, name }) => option(key, name));
  const joining =
    shops.length > 0
      ? `Each joins as fresh food from ${shops[0].name}, unless you say otherwise.`
      : "You have no shops on Kitchen, so each joins as always on hand and never reaches the shopping list.";
  return html`<h2>New to evey</h2>
<p>${joining}</p>
${newIngredients.map((ingredient) => newIngredientFields(ingredient, knownOptions, shops))}`;
}

const glossKinds = { localWord: "Its local word", howTo: "How to do it" };

function newWordsSection(
  { words, noAmountIngredientKeys }: NewWords,
  ingredientByKey: (key: string) => Ingredient | undefined,
) {
  const count = words.length + noAmountIngredientKeys.length;
  if (count === 0) return "";
  return html`<h2>New words</h2>
<details id="new-words"><summary>${count} you may not know</summary>
<p>What you type is shown on the terminal, next to the step. Leave the ones you know empty.</p>
${words.map(
  (word) => html`<fieldset><legend>${word}</legend>
<label>You give <select name="word.${word}.kind">${Object.entries(glossKinds).map(([kind, label]) => option(kind, label))}</select></label>
<label>In your words <input type="text" name="word.${word}.gloss" value=""></label></fieldset>`,
)}
${noAmountIngredientKeys.map(
  (key) => html`<fieldset><legend>${ingredientByKey(key)?.name ?? key}, no amount given</legend>
<label>How much, or how to judge it <input type="text" name="noAmount.${key}.gloss" value=""></label></fieldset>`,
)}</details>`;
}

function vocabularyFrom(
  fields: Record<string, unknown>,
  keysByPastedKey: Map<string, string>,
  ingredientByKey: (key: string) => Ingredient | undefined,
): VocabularyEntry[] {
  const entries = Object.keys(fields).flatMap((name): VocabularyEntry[] => {
    const [, about, wordOrKey] = name.match(/^(word|noAmount)\.(.+)\.gloss$/) ?? [];
    const gloss = textIn(fields, name);
    if (wordOrKey === undefined || gloss === "") return [];
    if (about === "noAmount") {
      const noAmountIngredientKey = keysByPastedKey.get(wordOrKey) ?? wordOrKey;
      return [{ noAmountIngredientKey, howTo: gloss }];
    }
    const isHowTo = textIn(fields, `word.${wordOrKey}.kind`) === "howTo";
    return [isHowTo ? { word: wordOrKey, howTo: gloss } : { word: wordOrKey, localWord: gloss }];
  });
  return entries.filter((entry) =>
    isVocabularyEntry(entry, (key) => ingredientByKey(key) !== undefined),
  );
}

function withAnswers(
  store: Store,
  { recipe, newIngredients, replaces }: ReadRecipe,
  fields: Record<string, unknown>,
): ReadRecipe | undefined {
  const knownKeys = new Map<string, string>();
  const joining: Ingredient[] = [];
  for (const { key, name } of newIngredients) {
    const sameAs = textIn(fields, `${key}.sameAs`);
    if (sameAs !== "") {
      if (store.ingredient(sameAs) === undefined) return undefined;
      knownKeys.set(key, sameAs);
      continue;
    }
    const owner = ownerHalfFrom(fields, store.shops(), `${key}.`);
    if (owner === undefined) return undefined;
    joining.push({ key, name: textIn(fields, `${key}.name`) || name, owner });
  }
  return {
    recipe: withIngredientKeys(recipe, knownKeys),
    newIngredients: joining,
    newVocabulary: vocabularyFrom(
      fields,
      knownKeys,
      ingredientLookup({ newIngredients: joining }, store),
    ),
    replaces,
  };
}

function reviewPage(
  store: Store,
  now: Date,
  { recipe, newIngredients, replaces }: ReadRecipe,
  pastedText: string,
) {
  const heldName = (replaces ?? store.recipe(recipe.id))?.source.name.english;
  const standing = replaces
    ? `This replaces ${heldName}, which evey already has.`
    : heldName
      ? `evey already has this as ${heldName}, and approving it changes nothing.`
      : "Not in evey yet.";
  return page(
    "recipes",
    html`${wayBackToRecipes}
<div role="alert">${standing} Compare it with its source, then approve it.</div>
<form method="post" action="/recipes/approve" class="stacked" data-opens-next-page>
${noApprovalByEnter}
<textarea name="pasted" hidden>${pastedText}</textarea>
${replaces && html`<input type="hidden" name="replacedVersion" value="${contentHash(replaces)}">`}
${newIngredients.length > 0 && newIngredientsSection(store, newIngredients)}
${newWordsSection(newWords(recipe, store.recipes(), store.vocabulary()), ingredientLookup({ newIngredients }, store))}
<button>Approve</button>
</form>
${recipeText(store, now, recipe, { newIngredients })}
<details id="pasted"><summary>Change the document</summary>
${pasteForm(pastedText)}</details>`,
  );
}

async function readPaste(context: Context, store: Store) {
  const fields = await context.req.parseBody();
  const pastedText = String(fields.pasted ?? "");
  return { fields, pastedText, read: readPastedRecipe(pastedText, store) };
}

type BackLink = { section: Section; href: string };

function backLink(from: string | undefined, within: string | undefined): BackLink {
  return from === "week"
    ? { section: "week", href: weekPickerPath(chipMinutesFrom(within)) }
    : { section: "recipes", href: "/recipes" };
}

export function recipes(store: Store, clock: Clock, renderer: Renderer) {
  return new Hono()
    .get("/recipes", (context) => context.html(recipesPage(store, clock())))
    .get("/recipes/add", (context) => context.html(addPage(store)))
    .post("/recipes/review", async (context) => {
      const { pastedText, read } = await readPaste(context, store);
      if ("problems" in read) return context.html(addPage(store, pastedText, read.problems), 400);
      const problems = await fitProblems(read, store, renderer);
      if (problems.length > 0) return context.html(addPage(store, pastedText, problems), 400);
      return context.html(reviewPage(store, clock(), read, pastedText));
    })
    .post("/recipes/approve", async (context) => {
      const { fields, pastedText, read } = await readPaste(context, store);
      if ("problems" in read) return context.html(addPage(store, pastedText, read.problems), 400);
      if (fields.replacedVersion !== undefined && read.replaces === undefined) {
        const deleted = "the recipe this corrects was deleted: review it again to add it as new";
        return context.html(addPage(store, pastedText, [deleted]), 409);
      }
      const approved = withAnswers(store, read, fields);
      if (approved === undefined) {
        return context.html(
          refused(
            "recipes",
            "Not added",
            "An answer about a new ingredient isn't one evey offers. Paste the recipe again.",
          ),
          400,
        );
      }
      const problems = [
        ...dietProblems(approved, store),
        ...(await fitProblems(approved, store, renderer)),
      ];
      if (problems.length > 0) return context.html(addPage(store, pastedText, problems), 400);
      const refusal = store.approveRecipe(
        approved,
        clock(),
        approved.replaces && textIn(fields, "replacedVersion"),
      );
      if (refusal !== undefined) {
        return context.html(addPage(store, pastedText, [refusal]), 409);
      }
      return context.redirect(`/recipes/${approved.recipe.id}`, 303);
    })
    .get("/recipes/delete", (context) =>
      context.html(deletePage(store, clock(), context.req.queries("recipe") ?? [])),
    )
    .post("/recipes/delete", async (context) => {
      const ids = (await context.req.formData()).getAll("recipe").map(String);
      if (store.deleteRecipes(ids, clock())) return context.redirect("/recipes", 303);
      // A page answered to the post itself would post again, unasked, when Back returns to it.
      const ticked = new URLSearchParams(ids.map((id) => ["recipe", id]));
      return context.redirect(`/recipes/delete?${ticked}`, 303);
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
