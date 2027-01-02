import { createHash } from "node:crypto";
import { readShape } from "./recipe-shape.ts";

export const schemaVersion = 2;

export const equipmentKinds: Record<string, { onBurner: boolean; needsHeat: boolean }> = {
  "frying-pan": { onBurner: true, needsHeat: true },
  pot: { onBurner: true, needsHeat: true },
  "small-pot": { onBurner: true, needsHeat: true },
  fryer: { onBurner: true, needsHeat: true },
  oven: { onBurner: false, needsHeat: true },
  "rice-cooker": { onBurner: false, needsHeat: false },
  microwave: { onBurner: false, needsHeat: true },
  "air-fryer": { onBurner: false, needsHeat: true },
};

export const equipmentName = (kind: string) => kind.replaceAll("-", " ");

export const equipmentKindNamed = (name: string) =>
  Object.keys(equipmentKinds).find((kind) => equipmentName(kind) === name);

// Changes whenever anything in the document does.
export const contentHash = (document: object) =>
  createHash("sha256").update(JSON.stringify(document)).digest("hex").slice(0, 12);

export type IngredientLine = {
  id: string;
  ingredientKey: string;
  quantity?: number;
  unit?: string;
  note?: string;
  fixed?: boolean;
  optional?: boolean;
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
  heat?: string;
  timer?: Timer;
  roundCapacity?: number;
  doneCue?: string;
};

export type RecipeDocument = {
  schemaVersion: typeof schemaVersion;
  id: string;
  source: {
    name: { romaji: string; english: string };
    reference: { author: string; link?: string; series?: string; day?: number };
    ingredients: IngredientLine[];
    steps: Step[];
    displayOrder: string[];
    notes?: string[];
  };
  additions: {
    batchRating?: "batch hero" | "batch OK" | "cook fresh";
    keepTime?: { days?: number; note?: string };
    servings?: number;
    handsOnMinutes?: number;
    airFryerNote?: string;
    traditionalVersion?: string;
    tip?: string;
    utensils?: string[];
    adaptation?: string;
  };
};

export type Ingredient = LocalNames & {
  key: string;
  name: string;
  units?: Record<string, { label: string; boughtGrams: number }>;
  owner?: OwnerHalf;
};

// What shops call the food in Catalan and Spanish: shown, and never matched.
export type LocalNames = { catalanName?: string; spanishName?: string };
export type LocalNameField = keyof LocalNames;

// An ingredient evey shows, with those linked to it as other names of the same food.
export type ShownIngredient = Ingredient & { otherNames?: Ingredient[] };

export type OwnerHalf = {
  shop?: string;
  staple: boolean;
  shelfLifeDays?: number;
};

export function stepsInDisplayOrder({ steps, displayOrder }: RecipeDocument["source"]) {
  const stepById = new Map(steps.map((step) => [step.id, step]));
  return displayOrder.flatMap((id) => stepById.get(id) ?? []);
}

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
  | "each step output used once"
  | "no excluded food";

export type Breach = { rule: Rule; where: string };

// Names each step or line that breaks a rule, in a document of the right version and shape.
export function breaches(
  document: RecipeDocument,
  isKnownIngredient: (key: string) => boolean,
): Breach[] {
  const { ingredients, steps, displayOrder } = document.source;
  const found: Breach[] = [];
  const report = (rule: Rule, where: string[]) => {
    for (const place of new Set(where)) found.push({ rule, where: place });
  };
  const ids = [...ingredients, ...steps].map((item) => item.id);
  report(
    "unique ids",
    ids.filter((id, index) => ids.indexOf(id) !== index),
  );
  report(
    "known ingredient keys",
    ingredients
      .filter((line) => !isKnownIngredient(line.ingredientKey))
      .map((line) => `${line.ingredientKey} in ${line.id}`),
  );
  report(
    "known equipment kinds",
    steps.flatMap(({ id, equipment = [] }) =>
      equipment
        .filter((kind) => !Object.hasOwn(equipmentKinds, kind))
        .map((kind) => `${kind} in ${id}`),
    ),
  );
  const stepIds = steps.map((step) => step.id);
  report("display order lists each step once", [
    ...stepIds.filter((id) => !displayOrder.includes(id)),
    ...displayOrder.filter(
      (id, index) => !stepIds.includes(id) || displayOrder.indexOf(id) !== index,
    ),
  ]);
  report(
    "a step with no inputs names equipment",
    steps
      .filter((step) => step.inputs.length === 0 && !step.equipment?.length)
      .map((step) => step.id),
  );

  const stepsById = new Map(steps.map((step) => [step.id, step]));
  const displayPosition = new Map(displayOrder.map((id, index) => [id, index]));
  const useCounts = new Map(ids.map((id) => [id, 0]));
  for (const step of steps) {
    for (const input of step.inputs) {
      const useCount = useCounts.get(input);
      if (useCount === undefined) report("known inputs", [`${input} in ${step.id}`]);
      else useCounts.set(input, useCount + 1);
      if ((displayPosition.get(input) ?? -1) >= (displayPosition.get(step.id) ?? Infinity)) {
        report(
          feedsInto(step.id, input, stepsById) ? "no cycles" : "no reference to a later step",
          [`${input} in ${step.id}`],
        );
      }
    }
  }
  report(
    "each ingredient line used once",
    ingredients.map((line) => line.id).filter((id) => useCounts.get(id) !== 1),
  );
  const rootIds = stepIds.filter((id) => useCounts.get(id) === 0);
  if (rootIds.length !== 1) report("one root", [rootIds.join(", ") || "none"]);
  report(
    "each step output used once",
    stepIds.filter((id) => (useCounts.get(id) ?? 0) > 1),
  );
  return found;
}

export function brokenRules(
  document: RecipeDocument,
  isKnownIngredient: (key: string) => boolean,
): Rule[] {
  if (document?.schemaVersion !== schemaVersion) return ["known schema version"];
  if (readShape(document).problems.length > 0) return ["document shape"];
  return [...new Set(breaches(document, isKnownIngredient).map(({ rule }) => rule))];
}

export function byEnglishName(first: RecipeDocument, second: RecipeDocument) {
  return first.source.name.english.localeCompare(second.source.name.english);
}
