// ADR 0007's on-hand rules, as pure functions of an ingredient, its pantry row and a day.
// The store keeps the rows; leftovers.ts holds the leftover rules.
import { addDays } from "./leftovers.ts";
import type { Ingredient, RecipeDocument } from "./recipe.ts";

export function isOnHand(
  ingredient: Ingredient | undefined,
  putOn: string | undefined,
  today: string,
  freshShelfLifeDays: number,
): boolean {
  if (!ingredient?.owner?.shop) return true;
  if (putOn === undefined) return false;
  if (ingredient.owner.staple) return true;
  return today <= addDays(putOn, ingredient.owner.shelfLifeDays ?? freshShelfLifeDays);
}

// The keys of the fresh ingredients a recipe's lines name: what its session's end takes out.
export function usedUpBy(
  recipe: RecipeDocument,
  ingredientOf: (key: string) => Ingredient | undefined,
): string[] {
  return recipe.source.ingredients
    .map((line) => line.ingredientKey)
    .filter((key) => !ingredientOf(key)?.owner?.staple);
}
