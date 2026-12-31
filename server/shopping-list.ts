// The shopping list, derived on each read from the plan, the ingredients' owner half and the pantry.
// pantry.ts holds the on-hand rules and scaling.ts the rounding.
import { dayOf } from "./days.ts";
import type { Ingredient } from "./recipe.ts";
import { quantityWithUnit, roundedQuantity } from "./scaling.ts";
import type { Shop, Store } from "./store.ts";

export type ShoppingLine = {
  ingredient: Ingredient;
  amounts: string | undefined;
  optional: boolean;
};
export type ShopLines = { shop: Shop; toBuy: ShoppingLine[]; onHand: ShoppingLine[] };

export function shoppingList(store: Store, now: Date): ShopLines[] {
  const today = dayOf(now);
  const flaggedOutKeys = store.flaggedOut();
  const totalsByUnitByKey = new Map<string, Map<string, number>>(
    flaggedOutKeys.map((key) => [key, new Map()]),
  );
  const neededKeys = new Set(flaggedOutKeys);
  for (const { recipe, multiplier } of store.plan(now)) {
    for (const line of recipe.source.ingredients) {
      if (line.subRecipeId !== undefined) continue;
      const key = store.shownKey(line.ingredientKey);
      if (!line.optional) neededKeys.add(key);
      const totalsByUnit = totalsByUnitByKey.get(key) ?? new Map<string, number>();
      totalsByUnitByKey.set(key, totalsByUnit);
      if (line.quantity === undefined) continue;
      const lineUnit = line.unit ?? "pc";
      const boughtGrams = store.ingredient(line.ingredientKey)?.units?.[lineUnit]?.boughtGrams;
      const unit = boughtGrams === undefined ? lineUnit : "g";
      const quantity = line.quantity * (line.fixed ? 1 : multiplier) * (boughtGrams ?? 1);
      totalsByUnit.set(unit, (totalsByUnit.get(unit) ?? 0) + quantity);
    }
  }

  const shopLinesById = new Map<string, ShopLines>(
    store.shops().map((shop) => [shop.id, { shop, toBuy: [], onHand: [] }]),
  );
  for (const [key, totalsByUnit] of totalsByUnitByKey) {
    const ingredient = store.ingredient(key);
    const shopLines = shopLinesById.get(ingredient?.owner?.shop ?? "");
    if (ingredient === undefined || shopLines === undefined) continue;
    const amounts = [...totalsByUnit]
      .map(([unit, total]) => quantityWithUnit(roundedQuantity(total, unit), unit))
      .join(" + ");
    const lines = store.onHand(key, today) ? shopLines.onHand : shopLines.toBuy;
    lines.push({ ingredient, amounts: amounts || undefined, optional: !neededKeys.has(key) });
  }
  return [...shopLinesById.values()]
    .filter(({ toBuy, onHand }) => toBuy.length + onHand.length > 0)
    .map(({ shop, toBuy, onHand }) => ({
      shop,
      toBuy: toBuy.sort(byName),
      onHand: onHand.sort(byName),
    }));
}

function byName(first: ShoppingLine, second: ShoppingLine) {
  return first.ingredient.name.localeCompare(second.ingredient.name);
}
