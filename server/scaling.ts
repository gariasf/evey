import type { IngredientLine, Step } from "./recipe.ts";

const metricUnits = new Set(["g", "ml", "mlraw"]);
const quarterGlyphs = ["", "¼", "½", "¾"];

export function scaledQuantity(
  { quantity, unit, fixed }: IngredientLine,
  multiplier: number,
): string | undefined {
  if (quantity === undefined) return undefined;
  if (fixed || multiplier === 1) return String(quantity);
  const scaled = quantity * multiplier;
  if (metricUnits.has(unit ?? "")) {
    return String(scaled > 50 ? Math.round(scaled / 5) * 5 : Math.round(scaled));
  }
  const quarters = Math.max(1, Math.round(scaled * 4));
  const whole = Math.floor(quarters / 4);
  const fraction = quarterGlyphs[quarters % 4];
  return `${whole > 0 || fraction === "" ? whole : ""}${fraction}`;
}

export function roundCount({ roundCapacity }: Pick<Step, "roundCapacity">, multiplier: number) {
  return roundCapacity ? Math.ceil(multiplier / roundCapacity) : 1;
}
