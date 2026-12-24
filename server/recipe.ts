export const schemaVersion = 2;

export const equipmentKinds: Record<string, { onBurner: boolean }> = {
  "frying-pan": { onBurner: true },
  pot: { onBurner: true },
  "small-pot": { onBurner: true },
  fryer: { onBurner: true },
  oven: { onBurner: false },
  "rice-cooker": { onBurner: false },
  microwave: { onBurner: false },
  "air-fryer": { onBurner: false },
};

export type IngredientLine = {
  id: string;
  ingredientKey: string;
  quantity?: number;
  unit?: string;
  note?: string;
  fixed?: boolean;
  subRecipeId?: string;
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
    reference: { author: string; link: string; series?: string; day?: number };
    ingredients: IngredientLine[];
    steps: Step[];
    displayOrder: string[];
    notes?: string[];
  };
  additions: {
    category?: string;
    batchRating?: "batch hero" | "batch OK" | "cook fresh";
    keepTime?: { days?: number; note?: string };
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
  units?: Record<string, { label: string; boughtGrams: number }>;
  owner?: OwnerHalf;
};

export type OwnerHalf = {
  shelfName?: string;
  shop?: string;
  staple: boolean;
  shelfLifeDays?: number;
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

export type Rule =
  | "known schema version"
  | "document shape"
  | "unique ids"
  | "known ingredient keys"
  | "known equipment kinds"
  | "display order lists each step once"
  | "known inputs"
  | "a step with no inputs names equipment"
  | "no cycles"
  | "no reference to a later step"
  | "each ingredient line used once"
  | "one root"
  | "each step output used once";

const isText = (value: unknown) => typeof value === "string";
const isFilledText = (value: unknown) => typeof value === "string" && value.trim() !== "";
const isTextList = (value: unknown) => Array.isArray(value) && value.every(isText);

function hasShape({ id, source, additions }: RecipeDocument) {
  return (
    isText(id) &&
    typeof additions === "object" &&
    additions !== null &&
    isText(source?.name?.romaji) &&
    isText(source.name.english) &&
    isFilledText(source.reference?.author) &&
    isFilledText(source.reference.link) &&
    (source.reference.series === undefined
      ? source.reference.day === undefined
      : isFilledText(source.reference.series)) &&
    ["number", "undefined"].includes(typeof source.reference.day) &&
    Array.isArray(source.ingredients) &&
    source.ingredients.every((line) => isText(line?.id) && isText(line.ingredientKey)) &&
    Array.isArray(source.steps) &&
    source.steps.every(
      (step) =>
        isText(step?.id) &&
        isText(step.text) &&
        isTextList(step.inputs) &&
        (step.equipment === undefined || isTextList(step.equipment)),
    ) &&
    isTextList(source.displayOrder)
  );
}

export function brokenRules(
  document: RecipeDocument,
  isKnownIngredient: (key: string) => boolean,
): Rule[] {
  if (document?.schemaVersion !== schemaVersion) return ["known schema version"];
  if (!hasShape(document)) return ["document shape"];
  const { ingredients, steps, displayOrder } = document.source;
  const broken = new Set<Rule>();
  const ids = [...ingredients, ...steps].map((item) => item.id);
  if (new Set(ids).size !== ids.length) broken.add("unique ids");
  if (!ingredients.every((line) => isKnownIngredient(line.ingredientKey))) {
    broken.add("known ingredient keys");
  }
  const namedKinds = steps.flatMap((step) => step.equipment ?? []);
  if (!namedKinds.every((kind) => Object.hasOwn(equipmentKinds, kind))) {
    broken.add("known equipment kinds");
  }
  const stepIds = steps.map((step) => step.id);
  if (JSON.stringify([...displayOrder].sort()) !== JSON.stringify(stepIds.sort())) {
    broken.add("display order lists each step once");
  }
  if (steps.some((step) => step.inputs.length === 0 && !step.equipment?.length)) {
    broken.add("a step with no inputs names equipment");
  }

  const stepsById = new Map(steps.map((step) => [step.id, step]));
  const displayPosition = new Map(displayOrder.map((id, index) => [id, index]));
  const useCounts = new Map(ids.map((id) => [id, 0]));
  for (const step of steps) {
    for (const input of step.inputs) {
      const useCount = useCounts.get(input);
      if (useCount === undefined) broken.add("known inputs");
      else useCounts.set(input, useCount + 1);
      if ((displayPosition.get(input) ?? -1) >= (displayPosition.get(step.id) ?? Infinity)) {
        broken.add(
          feedsInto(step.id, input, stepsById) ? "no cycles" : "no reference to a later step",
        );
      }
    }
  }
  if (!ingredients.every((line) => useCounts.get(line.id) === 1)) {
    broken.add("each ingredient line used once");
  }
  if (steps.filter((step) => useCounts.get(step.id) === 0).length !== 1) broken.add("one root");
  if (steps.some((step) => (useCounts.get(step.id) ?? 0) > 1)) {
    broken.add("each step output used once");
  }
  return [...broken];
}
