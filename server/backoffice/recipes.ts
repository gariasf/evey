// Recipes: every recipe by name, a recipe's page, and the way a pasted one joins them.
import { isDeepStrictEqual } from "node:util";
import { type Context, Hono } from "hono";
import { html } from "hono/html";
import type { Clock } from "../clock.ts";
import { dayOf } from "../days.ts";
import { localNamesText } from "../local-names.ts";
import { needsLabel, notOwned } from "../owned.ts";
import {
  byEnglishName,
  contentHash,
  type Ingredient,
  type RecipeDocument,
  type Step,
  type Timer,
} from "../recipe.ts";
import {
  dietProblems,
  fitProblems,
  ingredientLookup,
  type ReadRecipe,
  readPastedRecipe,
  withIngredientKeys,
} from "../recipe-import.ts";
import { recipePrompt } from "../recipe-prompt.ts";
import { batchRatings, readAdditions } from "../recipe-shape.ts";
import type { Renderer } from "../renderer.ts";
import {
  equipmentWithHeat,
  hasOwnName,
  minutesText,
  placeInSeries,
  shownIngredient,
  stepsInDisplayOrder,
} from "../screens.ts";
import {
  type ChangeableAdditions,
  changeableAdditions,
  isBeingCooked,
  type Shop,
  type Store,
} from "../store.ts";
import { chipMinutesFrom } from "../time-to-eating.ts";
import { kindField, option, ownerHalfFrom, shopField, textIn } from "./ingredient-fields.ts";
import {
  filterableNames,
  nameFilter,
  page,
  recipeDetail,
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
  const session = store.session(now);
  const plannedIds = store.plan(now).map(({ recipe }) => recipe.id);
  const lines = store
    .recipes()
    .toSorted(byEnglishName)
    .map((recipe) => {
      const { id, source } = recipe;
      const keptFor = isBeingCooked(session, id)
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
<form method="post" action="/recipes/delete" data-opens-next-page onsubmit="return confirm(this.querySelector('.deletes').textContent + ' for good?')">
<ul class="lines">${lines}</ul>
<div class="stays"><button class="deletes" data-deletes-ticked>Delete</button></div>
</form>`,
  );
}

function timerText(timer: Timer) {
  return html`${minutesText(timer)}${timer.attention && html` <i>${timer.attention}</i>`}`;
}

function stepLine(step: Step, index: number) {
  const { text, timer, doneCue } = step;
  const equipment = equipmentWithHeat(step);
  const details = [
    timer && timerText(timer),
    doneCue,
    equipment && html`<i>${equipment}</i>`,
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

const additionNames = {
  handsOnMinutes: "the hands-on minutes",
  adaptation: "the adaptation",
  batchRating: "the batch rating",
  keepTime: "how long it keeps",
  servings: "the servings",
  airFryerNote: "the air-fryer note",
  traditionalVersion: "the traditional version",
  tip: "the tip",
  utensils: "the utensils",
} satisfies Record<keyof RecipeDocument["additions"], string>;

function changedAdditionsText(
  held: RecipeDocument["additions"],
  pasted: RecipeDocument["additions"],
) {
  const names = (Object.keys(additionNames) as (keyof typeof additionNames)[])
    .filter((addition) => !isDeepStrictEqual(held[addition], pasted[addition]))
    .map((addition) => additionNames[addition]);
  return new Intl.ListFormat("en-GB").format(names);
}

const recipePath = (recipeId: string) => `/recipes/${encodeURIComponent(recipeId)}`;
const additionsPath = (recipeId: string) => `${recipePath(recipeId)}/additions`;

type PlanState = { multiplier: number | undefined; control: unknown };

function recipeText(
  store: Store,
  now: Date,
  recipe: RecipeDocument,
  {
    plan,
    wayToChange,
    newIngredients = [],
  }: { plan?: PlanState; wayToChange?: unknown; newIngredients?: Ingredient[] },
) {
  const { source, additions } = recipe;
  const { name, reference, notes = [] } = source;
  const series = placeInSeries(reference);
  const creditText = series || reference.author;
  const today = dayOf(now);
  const needs = needsLabel(notOwned(store, recipe));
  const newKeys = new Set(newIngredients.map(({ key }) => key));
  const ingredientByKey = ingredientLookup({ newIngredients }, store);
  const ingredientLines = source.ingredients.map((line) => {
    const onHand = !newKeys.has(line.ingredientKey) && store.onHand(line.ingredientKey, today);
    const shown = shownIngredient(line, ingredientByKey, plan?.multiplier ?? 1);
    const localNames = localNamesText(ingredientByKey(line.ingredientKey) ?? {});
    return html`<li><b class="amount">${shown.quantityText}</b><span>${shown.name}${line.optional && html` <i class="quiet">(optional)</i>`}${line.note && html` <span class="quiet">${line.note}</span>`}${localNames && html` <span class="quiet detail">${localNames}</span>`}</span>${onHand && html`<span class="on-hand">✓ on hand</span>`}</li>`;
  });
  return html`<h1>${name.english}</h1>
<p class="quiet under-title">${hasOwnName(name) && html`${name.romaji}<br>`}<i>${recipeDetail(recipe)}</i><br>From ${reference.link ? html`<a class="text-link" href="${reference.link}" target="_blank">${creditText}</a>` : creditText}${series && ` by ${reference.author}`}</p>
${additions.adaptation && html`<p>Adapted: ${additions.adaptation}</p>`}
${needs && html`<p>${needs}</p>`}
${plan?.control}
<div class="columns recipe"><section class="keeps-in-view" tabindex="0" aria-label="Ingredients">
<h2>Ingredients ${plan?.multiplier && html`<span class="count">for ×${plan.multiplier}</span>`}</h2>
<ul class="read">${ingredientLines}</ul>
</section><section>
<h2>Steps</h2>
<ol class="read">${stepsInDisplayOrder(source).map(stepLine)}</ol>
${notes.length > 0 && html`<h2>Notes from the source</h2><ul class="read">${notes.map((note) => html`<li>${note}</li>`)}</ul>`}
<section class="ours"><div class="title-row"><h2>Added by evey, not the source</h2>${wayToChange}</div>
<ul class="read">${ourAdditions(recipe)}</ul>
<p class="quiet">Above, what is in italics is evey's too.</p></section>
</section></div>`;
}

function recipePage(store: Store, now: Date, recipe: RecipeDocument, back: BackLink) {
  const multiplier = store.plan(now).find((entry) => entry.recipe.id === recipe.id)?.multiplier;
  const control = html`<div class="plan-control"><b>${multiplier === undefined ? "Not planned" : "Planned"}</b>${stepper(recipe.id, multiplier ?? 0)}</div>`;
  const wayToChange = isBeingCooked(store.session(now), recipe.id)
    ? html`<p class="quiet">It is being cooked: you can change these once the session ends.</p>`
    : html`<p><a class="text-link" href="${additionsPath(recipe.id)}">Change</a></p>`;
  return page(
    back.section,
    html`<p class="back"><a class="text-link" href="${back.href}">‹ ${sectionTitles[back.section]}</a></p>
${recipeText(store, now, recipe, { plan: { multiplier, control }, wayToChange })}
<div class="folds"><details id="correct"><summary>Correct this recipe</summary>
<p>Copy this document to an assistant and say what is wrong. Then <a class="text-link" href="/recipes/add">paste its answer</a>. You review it before it replaces this recipe.</p>
<textarea id="document" class="prompt" readonly aria-label="The recipe's document">${JSON.stringify(recipe, null, 2)}</textarea>
<p><button type="button" data-copies="document">Copy the document</button></p></details></div>`,
  );
}

// By the name of its field, which is the addition's place in the document.
const additionLabels = {
  batchRating: "Batch rating",
  handsOnMinutes: "Hands-on minutes",
  utensils: "Utensils, separated by commas",
  airFryerNote: "Air-fryer note",
  "keepTime.days": "Days it keeps",
  "keepTime.note": "Note on keeping it",
  servings: "Servings at ×1",
  tip: "Tip",
};

// What each field shows for these additions.
function fieldTexts(
  additions: RecipeDocument["additions"],
): Record<keyof typeof additionLabels, string> {
  const { batchRating, handsOnMinutes, utensils, airFryerNote, keepTime, servings, tip } =
    additions;
  return {
    batchRating: batchRating ?? "",
    handsOnMinutes: String(handsOnMinutes ?? ""),
    utensils: utensils?.join(", ") ?? "",
    airFryerNote: airFryerNote ?? "",
    "keepTime.days": String(keepTime?.days ?? ""),
    "keepTime.note": keepTime?.note ?? "",
    servings: String(servings ?? ""),
    tip: tip ?? "",
  };
}

function additionsPage({ id, source, additions }: RecipeDocument) {
  const texts = fieldTexts(additions);
  const ratings = batchRatings.map((rating) =>
    option(rating, rating, rating === texts.batchRating),
  );
  return page(
    "recipes",
    html`<p class="back"><a class="text-link" href="${recipePath(id)}">‹ ${source.name.english}</a></p>
<h1>Change what evey added</h1>
<form method="post" action="${additionsPath(id)}" class="stacked" data-opens-next-page>
<label>${additionLabels.batchRating} <select name="batchRating">${option("", "Not rated", texts.batchRating === "")}${ratings}</select></label>
<label>${additionLabels.handsOnMinutes} <input type="number" name="handsOnMinutes" value="${texts.handsOnMinutes}" min="0.1" step="any" required></label>
<label>${additionLabels.utensils} <input type="text" name="utensils" value="${texts.utensils}" autocapitalize="off"></label>
<label>${additionLabels.airFryerNote} <textarea name="airFryerNote" class="note">${texts.airFryerNote}</textarea></label>
<label>${additionLabels["keepTime.days"]} <input type="number" name="keepTime.days" value="${texts["keepTime.days"]}" min="1" step="1"></label>
<label>${additionLabels["keepTime.note"]} <textarea name="keepTime.note" class="note">${texts["keepTime.note"]}</textarea></label>
<label>${additionLabels.servings} <input type="number" name="servings" value="${texts.servings}" min="0.1" step="any"></label>
<label>${additionLabels.tip} <textarea name="tip" class="note">${texts.tip}</textarea></label>
<button>Save</button>
</form>`,
  );
}

function readFields(fields: Record<string, unknown>) {
  const textOf = (name: string) => textIn(fields, name).replaceAll("\r\n", "\n") || undefined;
  const numberOf = (name: string) => {
    const text = textOf(name);
    return text === undefined ? undefined : Number(text);
  };
  const utensils = textIn(fields, "utensils")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const days = numberOf("keepTime.days");
  const note = textOf("keepTime.note");
  return readAdditions({
    batchRating: textOf("batchRating"),
    handsOnMinutes: numberOf("handsOnMinutes") ?? NaN,
    utensils: utensils.length > 0 ? [...new Set(utensils)] : undefined,
    airFryerNote: textOf("airFryerNote"),
    keepTime: days === undefined && note === undefined ? undefined : { days, note },
    servings: numberOf("servings"),
    tip: textOf("tip"),
  } satisfies Record<keyof ChangeableAdditions, unknown>);
}

// An addition whose field still reads as the form showed it stays as held, because a field can't show
// every value: a utensil with a comma in its name reads as two.
function additionsFrom(fields: Record<string, unknown>, held: RecipeDocument["additions"]) {
  const { additions: posted, problems } = readFields(fields);
  const { additions: shown } = readFields(fieldTexts(held));
  const kept = changeableAdditions.map((name) => [
    name,
    isDeepStrictEqual(posted[name], shown[name]) ? held[name] : posted[name],
  ]);
  return { additions: Object.fromEntries(kept) as ChangeableAdditions, problems };
}

function additionProblemText(problem: string) {
  const [name, reason] = problem.split(": ");
  return `${additionLabels[name as keyof typeof additionLabels]} ${reason}.`;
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
${shopField(owner, shops, `${key}.`)}</details></fieldset>`;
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
  const losesLink = replaces?.source.reference.link && !recipe.source.reference.link;
  const changedAdditions = replaces && changedAdditionsText(replaces.additions, recipe.additions);
  const standing = replaces
    ? [
        `This replaces ${heldName}, which evey already has.`,
        losesLink && "It no longer links to its source.",
        changedAdditions && `This also changes ${changedAdditions}.`,
      ]
        .filter(Boolean)
        .join(" ")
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
<button>Approve</button>
</form>
${recipeText(store, now, recipe, { newIngredients })}
<div class="folds"><details id="pasted"><summary>Change the document</summary>
${pasteForm(pastedText)}</details></div>`,
  );
}

async function readPaste(context: Context, store: Store) {
  const fields = await context.req.parseBody();
  const pastedText = String(fields.pasted ?? "");
  return { fields, pastedText, read: readPastedRecipe(pastedText, store) };
}

const noSuchRecipe = () =>
  refused("recipes", "No such recipe", "That recipe isn't one evey knows.");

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
    .get("/recipes/:id/additions", (context) => {
      const recipe = store.recipe(context.req.param("id"));
      if (recipe === undefined) return context.html(noSuchRecipe(), 404);
      return context.html(additionsPage(recipe));
    })
    .post("/recipes/:id/additions", async (context) => {
      const id = context.req.param("id");
      const fields = await context.req.parseBody();
      const recipe = store.recipe(id);
      if (recipe === undefined) return context.html(noSuchRecipe(), 404);
      const { additions, problems } = additionsFrom(fields, recipe.additions);
      if (problems.length > 0) {
        const reasons = problems.map(additionProblemText).join(" ");
        return context.html(refused("recipes", "Not changed", reasons), 400);
      }
      const refusal = store.changeAdditions(id, additions, clock());
      if (refusal !== undefined) {
        return context.html(
          refused("recipes", "Not changed", `Nothing was changed: ${refusal}.`),
          409,
        );
      }
      return context.redirect(recipePath(id), 303);
    })
    .get("/recipes/:id", (context) => {
      const recipe = store.recipe(context.req.param("id"));
      if (recipe === undefined) return context.html(noSuchRecipe(), 404);
      const back = backLink(context.req.query("from"), context.req.query("within"));
      return context.html(recipePage(store, clock(), recipe, back));
    });
}
