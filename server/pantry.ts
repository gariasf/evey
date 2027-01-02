// The pantry's on-hand rules, as pure functions of an ingredient and its pantry row.
// The store keeps the rows.
import type { Ingredient, RecipeDocument } from "./recipe.ts";

// The day a pantry row's ingredient was put on hand: null once taken out, undefined with no row.
export type PutOn = string | null | undefined;

export function isOnHand(ingredient: Ingredient | undefined, putOn: PutOn): boolean {
  return !ingredient?.owner?.shop || Boolean(putOn);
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
