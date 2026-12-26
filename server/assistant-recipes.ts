// What the assistant asks of recipes: which can be cooked, in Week's groups and order, and planning
// one. Its answers hold only what ADR 0011 lets the key read.
import { type CookGroup, cookOptions } from "./can-cook.ts";
import type { RecipeDocument } from "./recipe.ts";
import { multipliers, plainText, type Store } from "./store.ts";

type CookLimit = { withinMinutes?: number };
type RecipeToPlan = { recipe: string; multiplier?: number };

const isWholeFrom1 = (value: unknown) => Number.isInteger(value) && Number(value) >= 1;

function holdsOnly(given: unknown, isValidByField: Record<string, (value: unknown) => boolean>) {
  if (typeof given !== "object" || given === null || Array.isArray(given)) return false;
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
