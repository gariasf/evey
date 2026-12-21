// The shopping list, derived on each read from the plan, the ingredients' owner half and the pantry.
// pantry.ts holds the on-hand rules and scaling.ts the rounding.
import { dayOf } from "./leftovers.ts";
import type { Ingredient } from "./recipe.ts";
import { roundedQuantity } from "./scaling.ts";
import type { Shop, Store } from "./store.ts";

// amounts is "" when no planned line gives the ingredient a quantity.
export type ShoppingLine = { ingredient: Ingredient; shelfName: string; amounts: string };
export type ShopLines = { shop: Shop; toBuy: ShoppingLine[]; onHand: ShoppingLine[] };

export function shoppingList(store: Store, now: Date): ShopLines[] {
  const today = dayOf(now);
  const totalsByUnitByKey = new Map<string, Map<string, number>>(
    store.flaggedOut().map((key) => [key, new Map()]),
  );
  for (const { recipe, multiplier } of store.plan(now)) {
    for (const line of recipe.source.ingredients) {
      if (line.subRecipeId !== undefined) continue;
      const totalsByUnit = totalsByUnitByKey.get(line.ingredientKey) ?? new Map<string, number>();
      totalsByUnitByKey.set(line.ingredientKey, totalsByUnit);
      if (line.quantity === undefined) continue;
      const lineUnit = line.unit ?? "";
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
      .map(([unit, total]) => {
        const quantity = roundedQuantity(total, unit);
        return unit && unit !== "pc" ? `${quantity} ${unit}` : quantity;
      })
      .join(" + ");
    const shelfName = ingredient.owner?.shelfName ?? ingredient.name;
    const lines = store.onHand(key, today) ? shopLines.onHand : shopLines.toBuy;
    lines.push({ ingredient, shelfName, amounts });
  }
  return [...shopLinesById.values()]
    .filter(({ toBuy, onHand }) => toBuy.length + onHand.length > 0)
    .map(({ shop, toBuy, onHand }) => ({
      shop,
      toBuy: toBuy.sort(byShelfName),
      onHand: onHand.sort(byShelfName),
    }));
}

function byShelfName(first: ShoppingLine, second: ShoppingLine) {
  return first.shelfName.localeCompare(second.shelfName);
}
