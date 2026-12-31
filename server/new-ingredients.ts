// How a food evey doesn't hold joins as an ingredient: whether evey holds its name, the key it gets, and
// its owner half, the assistant's choice included. recipe-import.ts reads the ones a recipe brings.
import type { Ingredient, OwnerHalf } from "./recipe.ts";
import { plainText, type Shop } from "./store.ts";

export type KindAndShop = { kind?: "staple" | "fresh"; shop?: string };

const tidyName = (name: string) => name.normalize("NFC").trim().replace(/\s+/g, " ");

// Empty for a name with no letter or digit a key can hold.
const keyFor = (name: string) =>
  (plainText(name.normalize("NFC")).match(/[\p{Ll}\d]+/gu) ?? []).join("-");

// The ingredients called this, in any letter case, or without any the one whose key it makes.
export function ingredientsNamed<Held extends Ingredient>(ingredients: Held[], givenName: string) {
  const name = plainText(tidyName(givenName));
  const called = ingredients.filter((ingredient) => plainText(ingredient.name) === name);
  if (called.length > 0) return called;
  const key = keyFor(givenName);
  return ingredients.filter((ingredient) => key !== "" && keyFor(ingredient.key) === key);
}

// Undefined for a name that makes no key.
export function ingredientFrom(givenName: string, owner: OwnerHalf): Ingredient | undefined {
  const key = keyFor(givenName);
  return key === "" ? undefined : { key, name: tidyName(givenName), owner };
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
export function joinedAs({ name, owner }: Ingredient, shops: Shop[]) {
  const shop = shops.find(({ id }) => id === owner?.shop)?.name;
  return { name, kind: owner?.staple ? "staple" : "fresh", shop };
}
