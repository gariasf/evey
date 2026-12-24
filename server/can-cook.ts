// What can be cooked from what is on hand: every recipe with what it lacks, in its group and in
// order. pantry.ts holds the on-hand rules and owned.ts what counts as owned.
import { dayOf } from "./days.ts";
import { notOwned } from "./owned.ts";
import type { Ingredient, RecipeDocument } from "./recipe.ts";
import type { Store } from "./store.ts";
import { timeToEatingMinutes } from "./time-to-eating.ts";

export const cookGroups = ["can cook now", "one item away", "the rest"] as const;
export type CookGroup = (typeof cookGroups)[number];
export type RecipeToCook = {
  recipe: RecipeDocument;
  group: CookGroup;
  // Each distinct ingredient not on hand.
  missing: Ingredient[];
  notOwned: string[];
  minutesToEating: number;
};

export function recipesToCook(store: Store, now: Date, withinMinutes = Infinity): RecipeToCook[] {
  const today = dayOf(now);
  return store
    .recipes()
    .map((recipe) => {
      const missing = missingIngredients(store, recipe, today);
      const recipeNotOwned = notOwned(store, recipe);
      return {
        recipe,
        group: groupOf(missing.length, recipeNotOwned.length),
        missing,
        notOwned: recipeNotOwned,
        minutesToEating: timeToEatingMinutes(recipe),
      };
    })
    .filter(({ minutesToEating }) => minutesToEating <= withinMinutes)
    .sort(
      (first, second) =>
        cookGroups.indexOf(first.group) - cookGroups.indexOf(second.group) ||
        Number(first.notOwned.length > 0) - Number(second.notOwned.length > 0) ||
        first.missing.length - second.missing.length ||
        first.recipe.source.name.english.localeCompare(second.recipe.source.name.english),
    );
}

function missingIngredients(store: Store, recipe: RecipeDocument, today: string): Ingredient[] {
  const keys = recipe.source.ingredients
    .filter((line) => line.subRecipeId === undefined)
    .map((line) => line.ingredientKey);
  return [...new Set(keys)]
    .filter((key) => !store.onHand(key, today))
    .flatMap((key) => store.ingredient(key) ?? []);
}

function groupOf(missingCount: number, notOwnedCount: number): CookGroup {
  if (notOwnedCount > 0 || missingCount > 1) return "the rest";
  return missingCount === 0 ? "can cook now" : "one item away";
}
