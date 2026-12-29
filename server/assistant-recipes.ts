// What the assistant asks of recipes: which can be cooked, in Week's groups and order, planning one,
// and importing new ones. Its answers hold only what ADR 0011 lets the key read.
import { isDeepStrictEqual } from "node:util";
import { type CookGroup, cookOptions } from "./can-cook.ts";
import type { RecipeDocument } from "./recipe.ts";
import { fitProblems, readPastedRecipe } from "./recipe-import.ts";
import type { Renderer } from "./renderer.ts";
import { multipliers, plainText, type Store } from "./store.ts";

type CookLimit = { withinMinutes?: number };
type RecipeToPlan = { recipe: string; multiplier?: number };
type RecipesToImport = { recipes: object[] };

export const mostRecipesPerImport = 5;

const isWholeFrom1 = (value: unknown) => Number.isInteger(value) && Number(value) >= 1;

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function holdsOnly(given: unknown, isValidByField: Record<string, (value: unknown) => boolean>) {
  if (!isObject(given)) return false;
  return Object.entries(given).every(
    ([field, value]) => Object.hasOwn(isValidByField, field) && isValidByField[field](value),
  );
}

export function isCookLimit(given: unknown): given is CookLimit {
  return holdsOnly(given, { withinMinutes: isWholeFrom1 });
}

export function whatCanBeCooked(store: Store, now: Date, { withinMinutes }: CookLimit) {
  // Ends a lapsed session, which takes out the food it used.
  store.session(now);
  const options = cookOptions(store, now, withinMinutes);
  const recipesIn = (cookGroup: CookGroup) =>
    options
      .filter(({ group }) => group === cookGroup)
      .map(({ recipe, minutesToEating, missing, goesWithout, notOwned }) => ({
        name: recipe.source.name.english,
        minutesToEating,
        missing: missing.map(({ name }) => name),
        ...(goesWithout.length > 0 && { goesWithout: goesWithout.map(({ name }) => name) }),
        notOwned,
      }));
  return {
    canCookNow: recipesIn("can cook now"),
    oneItemAway: recipesIn("one item away"),
    theRest: recipesIn("the rest"),
  };
}

export function isRecipeToPlan(given: unknown): given is RecipeToPlan {
  return (
    holdsOnly(given, {
      recipe: (value) => typeof value === "string",
      multiplier: (value) => multipliers.some((multiplier) => multiplier === value),
    }) && Object.hasOwn(Object(given), "recipe")
  );
}

export function planByNameOrId(
  store: Store,
  now: Date,
  { recipe: nameOrId, multiplier = 1 }: RecipeToPlan,
) {
  const recipesCalled = (whatItIsCalled: (recipe: RecipeDocument) => string[]) =>
    store
      .recipes()
      .filter((recipe) => whatItIsCalled(recipe).map(plainText).includes(plainText(nameOrId)));
  const withId = recipesCalled(({ id }) => [id]);
  const fitting =
    withId.length > 0
      ? withId
      : recipesCalled(({ source }) => [source.name.english, source.name.romaji]);
  if (fitting.length === 0) return { notPlanned: "no recipe has this name or id" };
  if (fitting.length > 1) {
    return {
      notPlanned: "several recipes have this name: plan one by its id",
      ids: fitting.map(({ id }) => id),
    };
  }
  const [{ id, source }] = fitting;
  const name = source.name.english;
  const multiplierBefore = store.planForAssistant(id, now, multiplier);
  return multiplierBefore === undefined
    ? { planned: { name, multiplier } }
    : { alreadyPlanned: { name, multiplier: multiplierBefore } };
}

export function areRecipesToImport(given: unknown): given is RecipesToImport {
  return (
    holdsOnly(given, {
      recipes: (value) =>
        Array.isArray(value) &&
        value.length >= 1 &&
        value.length <= mostRecipesPerImport &&
        value.every(isObject),
    }) && Object.hasOwn(Object(given), "recipes")
  );
}

async function importDocument(store: Store, now: Date, document: object, renderer: Renderer) {
  const read = readPastedRecipe(JSON.stringify(document), store);
  if ("problems" in read) return { notImported: read.problems };
  const { recipe, newIngredients, replaces } = read;
  if (replaces !== undefined && !isDeepStrictEqual(replaces, recipe)) {
    const refusal =
      "evey holds a recipe with this id, and only the owner can correct it, on Recipes";
    return { notImported: [refusal] };
  }
  const named = ({ id, source }: RecipeDocument) => ({ name: source.name.english, id });
  const held = store.recipe(recipe.id);
  if (held !== undefined) return { alreadyHeld: named(held) };
  const problems = await fitProblems(read, store, renderer);
  if (problems.length > 0) return { notImported: problems };
  // The owner may have approved the same document during the fit check.
  if (!store.importForAssistant(read, now)) return { alreadyHeld: named(recipe) };
  return {
    imported: { ...named(recipe), newIngredients: newIngredients.map(({ name }) => name) },
  };
}

const notFinished =
  "evey couldn't finish checking this one, and nothing of it joined: send it again on its own";
const stillChecking =
  "evey is still checking the recipes sent before: send this one again after that";

let importUnderWay = false;

// One import at a time, since each one running slows the terminal's frames, and one document after
// another, so that each finds the ingredients the ones before it brought.
export async function importRecipes(
  store: Store,
  now: Date,
  { recipes }: RecipesToImport,
  renderer: Renderer,
) {
  if (importUnderWay) return { outcomes: recipes.map(() => ({ notImported: [stillChecking] })) };
  importUnderWay = true;
  try {
    const outcomes = [];
    for (const document of recipes) {
      outcomes.push(
        await importDocument(store, now, document, renderer).catch(() => ({
          notImported: [notFinished],
        })),
      );
    }
    return { outcomes };
  } finally {
    importUnderWay = false;
  }
}
