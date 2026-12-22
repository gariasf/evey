// The pantry's on-hand rules, as pure functions of an ingredient, its pantry row and a day.
// The store keeps the rows.
import { addDays } from "./days.ts";
import type { Ingredient, RecipeDocument } from "./recipe.ts";

// The day a pantry row's ingredient was put on hand: null once taken out, undefined with no row.
export type PutOn = string | null | undefined;

export function isOnHand(
  ingredient: Ingredient | undefined,
  putOn: PutOn,
  today: string,
  freshShelfLifeDays: number,
): boolean {
  if (!ingredient?.owner?.shop) return true;
  if (!putOn || today < putOn) return false;
  const lastDay = lastDayOnHand(ingredient, putOn, freshShelfLifeDays);
  return lastDay === undefined || today <= lastDay;
}

// The last day of a fresh ingredient's shelf life, past ones included; undefined for one not put on
// hand, a staple and one with no shop.
export function lastDayOnHand(
  ingredient: Ingredient | undefined,
  putOn: PutOn,
  freshShelfLifeDays: number,
): string | undefined {
  if (!putOn || !ingredient?.owner?.shop || ingredient.owner.staple) return undefined;
  return addDays(putOn, ingredient.owner.shelfLifeDays ?? freshShelfLifeDays);
}

export function isFlaggedOut(ingredient: Ingredient | undefined, putOn: PutOn): boolean {
  return putOn === null && Boolean(ingredient?.owner?.shop && ingredient.owner.staple);
}

export function freshIngredientKeys(
  recipe: RecipeDocument,
  ingredientOf: (key: string) => Ingredient | undefined,
): string[] {
  return recipe.source.ingredients
    .map((line) => line.ingredientKey)
    .filter((key) => !ingredientOf(key)?.owner?.staple);
}
