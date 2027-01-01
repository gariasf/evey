// How a food evey doesn't hold joins as an ingredient: whether evey holds its name, the key it gets, and
// its owner half, the assistant's choice included. recipe-import.ts reads the ones a recipe brings.
import type { Ingredient, OwnerHalf, ShownIngredient } from "./recipe.ts";
import { plainText, type Shop } from "./store.ts";

export type KindAndShop = { kind?: "staple" | "fresh"; shop?: string };

export const tidyName = (name: string) => name.normalize("NFC").trim().replace(/\s+/g, " ");

// Whether a new ingredient may have this key: lower-case words joined by dashes.
export const isKey = (text: string) => /^[\p{Ll}\d]+(-[\p{Ll}\d]+)*$/u.test(text);

function keyFor(name: string): string | undefined {
  const words = tidyName(name)
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu);
  const key = words?.join("-") ?? "";
  return isKey(key) ? key : undefined;
}

// The ingredients called this, also as another name, in any letter case. Without any, those whose name
// makes the same key, and without those the one that has it.
export function ingredientsNamed<Held extends ShownIngredient>(
  ingredients: Held[],
  givenName: string,
) {
  const withNameThat = (fits: (named: Ingredient) => boolean) =>
    ingredients.filter((ingredient) => [ingredient, ...(ingredient.otherNames ?? [])].some(fits));
  const name = plainText(tidyName(givenName));
  const called = withNameThat((named) => plainText(named.name) === name);
  const key = keyFor(givenName);
  if (called.length > 0 || key === undefined) return called;
  const spelledAlike = withNameThat((named) => keyFor(named.name) === key);
  if (spelledAlike.length > 0) return spelledAlike;
  return withNameThat((named) => keyFor(named.key) === key);
}

// Undefined for a name that makes no key: one with no letters, or with some a key can't hold.
export function ingredientFrom(givenName: string, owner: OwnerHalf): Ingredient | undefined {
  const key = keyFor(givenName);
  return key === undefined ? undefined : { key, name: tidyName(givenName), owner };
}

// The owner half an ingredient starts with until someone chooses.
export function startingOwnerHalf(shops: Shop[]): OwnerHalf {
  return { staple: false, ...(shops.length > 0 && { shop: shops[0].id }) };
}

// Undefined without a kind, or when the owner has shops and the choice names none of them.
export function chosenOwnerHalf(
  choice: KindAndShop | undefined,
  shops: Shop[],
): OwnerHalf | undefined {
  if (choice?.kind === undefined) return undefined;
  const staple = choice.kind === "staple";
  if (shops.length === 0) return { staple };
  const shop = shops.find(({ name }) => plainText(name) === plainText(choice.shop ?? ""));
  return shop && { staple, shop: shop.id };
}

// What to tell the assistant when chosenOwnerHalf is undefined.
export function choiceNeeded(shops: Shop[]): string {
  if (shops.length === 0) return "give its kind in newIngredients";
  const shopNames = shops.map(({ name }) => name).join(", ");
  return `give its kind and shop in newIngredients, the shop one of ${shopNames}`;
}

// What the assistant is told an ingredient joined as.
export function joinedAs({ name, catalanName, spanishName, owner }: Ingredient, shops: Shop[]) {
  const shop = shops.find(({ id }) => id === owner?.shop)?.name;
  return { name, catalanName, spanishName, kind: owner?.staple ? "staple" : "fresh", shop };
}
