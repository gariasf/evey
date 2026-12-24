// The equipment and utensils the owner is asked about, and what a recipe needs that is not owned.
// The store keeps which are owned.
import { equipmentKinds, type RecipeDocument } from "./recipe.ts";
import { equipmentName, itemsToGetOut } from "./screens.ts";
import type { Store } from "./store.ts";

// Every equipment kind and every utensil a recipe names, by name.
export function ownableNames(store: Store): string[] {
  const kinds = Object.keys(equipmentKinds).map(equipmentName);
  const utensils = store.recipes().flatMap(({ additions }) => additions.utensils ?? []);
  return [...new Set([...kinds, ...utensils])].sort((first, second) => first.localeCompare(second));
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
