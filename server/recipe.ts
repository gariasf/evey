export const schemaVersion = 1;

export const equipmentKinds: Record<string, { burner: boolean }> = {
  "frying-pan": { burner: true },
  pot: { burner: true },
  "small-pot": { burner: true },
  fryer: { burner: true },
  oven: { burner: false },
  "rice-cooker": { burner: false },
  microwave: { burner: false },
  "air-fryer": { burner: false },
};

export type IngredientLine = {
  id: string;
  ingredient: string;
  quantity?: number;
  unit?: string;
  note?: string;
  fixed?: boolean;
  recipe?: string;
};

export type Timer = {
  minutes: number;
  upToMinutes?: number;
  attention?: "walk-away" | "hands-on";
};

export type Step = {
  id: string;
  text: string;
  inputs: string[];
  equipment?: string[];
  timer?: Timer;
  roundCapacity?: number;
  doneCue?: string;
};

export type RecipeDocument = {
  schemaVersion: typeof schemaVersion;
  id: string;
  source: {
    name: { romaji: string; english: string };
    reference: { author: string; series: string; day: number; video: string };
    ingredients: IngredientLine[];
    steps: Step[];
    displayOrder: string[];
    notes?: string[];
  };
  additions: {
    category?: string;
    batchRating?: "batch hero" | "batch OK" | "cook fresh";
    keepTime?: { days: number; note?: string };
    servings?: number;
    handsOnMinutes?: number;
    airFryerNote?: string;
    traditionalVersion?: string;
    tip?: string;
    sessionOrdering?: string;
    utensils?: string[];
    adaptation?: string;
  };
};

export type Ingredient = {
  key: string;
  name: string;
  owner?: { shelfName?: string; shop?: string; staple: boolean };
};

function feedsInto(upstream: string, downstream: string, stepsById: Map<string, Step>) {
  const pending = [downstream];
  const visited = new Set<string>();
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (id === upstream) return true;
    if (visited.has(id)) continue;
    visited.add(id);
    pending.push(...(stepsById.get(id)?.inputs ?? []));
  }
  return false;
}

export function brokenRules(
  document: RecipeDocument,
  isKnownIngredient: (key: string) => boolean,
): string[] {
  if (document.schemaVersion !== schemaVersion) return ["known schema version"];
  const { ingredients, steps, displayOrder } = document.source;
  const broken = new Set<string>();
  const ids = [...ingredients, ...steps].map((item) => item.id);
  if (new Set(ids).size !== ids.length) broken.add("unique ids");
  if (!ingredients.every((line) => isKnownIngredient(line.ingredient))) {
    broken.add("known ingredient keys");
  }
  const kinds = steps.flatMap((step) => step.equipment ?? []);
  if (!kinds.every((kind) => Object.hasOwn(equipmentKinds, kind))) {
    broken.add("known equipment kinds");
  }
  const stepIds = steps.map((step) => step.id);
  if (JSON.stringify([...displayOrder].sort()) !== JSON.stringify(stepIds.sort())) {
    broken.add("display order lists each step once");
  }

  const stepsById = new Map(steps.map((step) => [step.id, step]));
  const position = new Map(displayOrder.map((id, index) => [id, index]));
  const uses = new Map(ids.map((id) => [id, 0]));
  for (const step of steps) {
    for (const input of step.inputs) {
      const useCount = uses.get(input);
      if (useCount === undefined) broken.add("known inputs");
      else uses.set(input, useCount + 1);
      if ((position.get(input) ?? -1) >= (position.get(step.id) ?? Infinity)) {
        broken.add(
          feedsInto(step.id, input, stepsById) ? "no cycles" : "no reference to a later step",
        );
      }
    }
  }
  if (!ingredients.every((line) => uses.get(line.id) === 1)) {
    broken.add("each ingredient line used once");
  }
  if (steps.filter((step) => uses.get(step.id) === 0).length !== 1) broken.add("one root");
  if (steps.some((step) => (uses.get(step.id) ?? 0) > 1)) broken.add("each step output used once");
  return [...broken];
}
