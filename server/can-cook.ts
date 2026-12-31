// What can be cooked from what is on hand: every recipe with what it lacks, in its group and in
// order. pantry.ts holds the on-hand rules and owned.ts what counts as owned.
import { dayOf } from "./days.ts";
import { notOwned } from "./owned.ts";
import {
  byEnglishName,
  type Ingredient,
  type IngredientLine,
  type RecipeDocument,
} from "./recipe.ts";
import type { Store } from "./store.ts";
import { timeToEatingMinutes } from "./time-to-eating.ts";

export const cookGroups = ["can cook now", "one item away", "the rest"] as const;
export type CookGroup = (typeof cookGroups)[number];
export type CookOption = {
  recipe: RecipeDocument;
  group: CookGroup;
  // Each distinct ingredient not on hand that the recipe needs.
  missing: Ingredient[];
  // Each distinct ingredient not on hand that the recipe has only on optional lines.
  goesWithout: Ingredient[];
  notOwned: string[];
  minutesToEating: number;
  stepCount: number;
  timesCooked: number;
};

// Food a lapsed session used counts as on hand until store.session has been asked for it.
export function cookOptions(store: Store, now: Date, withinMinutes = Infinity): CookOption[] {
  const today = dayOf(now);
  const notOnHandByKey = new Map(
    store
      .ingredients()
      .filter(({ key }) => !store.onHand(key, today))
      .map((ingredient) => [ingredient.key, ingredient]),
  );
  return store
    .recipes()
    .map((recipe) => {
      const { missing, goesWithout } = missingIngredients(store, recipe, notOnHandByKey);
      const itemsNotOwned = notOwned(store, recipe);
      return {
        recipe,
        group: groupOf(missing.length, itemsNotOwned.length),
        missing,
        goesWithout,
        notOwned: itemsNotOwned,
        minutesToEating: timeToEatingMinutes(recipe),
        stepCount: recipe.source.steps.length,
        timesCooked: store.timesCooked(recipe.id),
      };
    })
    .filter(({ minutesToEating }) => minutesToEating <= withinMinutes)
    .sort(
      (first, second) =>
        cookGroups.indexOf(first.group) - cookGroups.indexOf(second.group) ||
        Number(first.notOwned.length > 0) - Number(second.notOwned.length > 0) ||
        first.missing.length - second.missing.length ||
        Number(second.timesCooked > 0) - Number(first.timesCooked > 0) ||
        first.stepCount - second.stepCount ||
        byEnglishName(first.recipe, second.recipe),
    );
}

function missingIngredients(
  store: Store,
  recipe: RecipeDocument,
  notOnHandByKey: Map<string, Ingredient>,
) {
  const lines = recipe.source.ingredients.filter((line) => line.subRecipeId === undefined);
  const keysOf = (someLines: IngredientLine[]) =>
    new Set(someLines.map((line) => store.shownKey(line.ingredientKey)));
  const neededKeys = keysOf(lines.filter(({ optional }) => !optional));
  const optionalKeys = keysOf(lines).difference(neededKeys);
  const notOnHand = (keys: Set<string>) =>
    [...keys].flatMap((key) => notOnHandByKey.get(key) ?? []);
  return { missing: notOnHand(neededKeys), goesWithout: notOnHand(optionalKeys) };
}

function groupOf(missingCount: number, notOwnedCount: number): CookGroup {
  if (notOwnedCount > 0 || missingCount > 1) return "the rest";
  return missingCount === 0 ? "can cook now" : "one item away";
}
