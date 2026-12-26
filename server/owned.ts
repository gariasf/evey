// The utensils the owner is asked about, and what a recipe needs that is not owned. The store keeps
// what is owned, and how many of each equipment kind.
import { equipmentKinds, equipmentName, type RecipeDocument } from "./recipe.ts";
import { itemsToGetOut } from "./screens.ts";
import type { Store } from "./store.ts";

// Every utensil a recipe names, by name, except one that is an equipment kind too.
export function utensilNames(store: Store): string[] {
  const kindNames = Object.keys(equipmentKinds).map(equipmentName);
  const utensils = store.recipes().flatMap(({ additions }) => additions.utensils ?? []);
  return [...new Set(utensils)]
    .filter((name) => !kindNames.includes(name))
    .sort((first, second) => first.localeCompare(second));
}

// The equipment and utensils the recipe needs that are not owned, by name.
export function notOwned(store: Store, recipe: RecipeDocument): string[] {
  const airFryerStandsIn = Boolean(recipe.additions.airFryerNote) && store.isOwned("air fryer");
  const itemsNotOwned = itemsToGetOut(recipe).filter(
    (name) => !store.isOwned(name) && !(name === "fryer" && airFryerStandsIn),
  );
  return [...new Set(itemsNotOwned)];
}

// "needs: mortar · small pot", or undefined when everything the recipe needs is owned.
export function needsLabel(itemsNotOwned: string[]): string | undefined {
  return itemsNotOwned.length > 0 ? `needs: ${itemsNotOwned.join(" · ")}` : undefined;
}
