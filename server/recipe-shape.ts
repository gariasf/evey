// What each field of a recipe document holds. Which ids and keys may refer to what is recipe.ts's.
import type { IngredientLine, RecipeDocument, Step, Timer } from "./recipe.ts";

type Shape = (
  | { expects: string; accepts: (value: unknown) => boolean }
  | { each: Shape }
  | { fields: Record<string, Shape> }
) & { optional?: true };

const text: Shape = {
  expects: "text",
  accepts: (value) => typeof value === "string" && value.trim() !== "",
};
const amount: Shape = {
  expects: "a number above 0",
  accepts: (value) => Number.isFinite(value) && Number(value) > 0,
};
const count: Shape = {
  expects: "a whole number above 0",
  accepts: (value) => Number.isSafeInteger(value) && Number(value) > 0,
};
const flag: Shape = { expects: "true or false", accepts: (value) => typeof value === "boolean" };
const webLink: Shape = {
  expects: "an http or https link",
  accepts: (value) =>
    typeof value === "string" && ["http:", "https:"].includes(URL.parse(value)?.protocol ?? ""),
};
const oneOf = (...values: string[]): Shape => ({
  expects: values.join(" or "),
  accepts: (value) => values.some((allowed) => allowed === value),
});
export const heatLevels = ["low", "medium-low", "medium", "medium-high", "high", "off"];
export const batchRatings = ["batch hero", "batch OK", "cook fresh"];
const heat: Shape = {
  expects: `${heatLevels.join(", ")}, a temperature such as 180 °C or a power such as 600 W`,
  accepts: (value) =>
    typeof value === "string" && (heatLevels.includes(value) || /^[1-9]\d* (°C|W)$/.test(value)),
};
const listOf = (each: Shape): Shape => ({ each });
const optional = (shape: Shape): Shape => ({ ...shape, optional: true });

const timer = {
  minutes: amount,
  upToMinutes: optional(amount),
  attention: optional(oneOf("walk-away", "hands-on")),
} satisfies Record<keyof Timer, Shape>;

const ingredientLine = {
  id: text,
  ingredientKey: text,
  quantity: optional(amount),
  unit: optional(text),
  note: optional(text),
  fixed: optional(flag),
  optional: optional(flag),
  subRecipeId: optional(text),
} satisfies Record<keyof IngredientLine, Shape>;

const step = {
  id: text,
  text,
  inputs: listOf(text),
  equipment: optional(listOf(text)),
  heat: optional(heat),
  timer: optional({ fields: timer }),
  roundCapacity: optional(count),
  doneCue: optional(text),
} satisfies Record<keyof Step, Shape>;

const reference = {
  author: text,
  link: optional(webLink),
  series: optional(text),
  day: optional(count),
} satisfies Record<keyof RecipeDocument["source"]["reference"], Shape>;

const source = {
  name: { fields: { romaji: text, english: text } },
  reference: { fields: reference },
  ingredients: listOf({ fields: ingredientLine }),
  steps: listOf({ fields: step }),
  displayOrder: listOf(text),
  notes: optional(listOf(text)),
} satisfies Record<keyof RecipeDocument["source"], Shape>;

const additions = {
  category: optional(text),
  batchRating: optional(oneOf(...batchRatings)),
  keepTime: optional({ fields: { days: optional(count), note: optional(text) } }),
  servings: optional(amount),
  handsOnMinutes: optional(amount),
  airFryerNote: optional(text),
  traditionalVersion: optional(text),
  tip: optional(text),
  sessionOrdering: optional(text),
  utensils: optional(listOf(text)),
  adaptation: optional(text),
} satisfies Record<keyof RecipeDocument["additions"], Shape>;

const recipeDocument = {
  schemaVersion: count,
  id: text,
  source: { fields: source },
  additions: { fields: additions },
} satisfies Record<keyof RecipeDocument, Shape>;

function shaped(shape: Shape, value: unknown, where: string, problems: string[]): unknown {
  if (value === undefined) {
    if (!shape.optional) problems.push(`${where}: missing`);
    return undefined;
  }
  if ("accepts" in shape) {
    if (!shape.accepts(value)) problems.push(`${where}: should be ${shape.expects}`);
    return value;
  }
  if ("each" in shape) {
    if (Array.isArray(value)) {
      return Array.from(value, (item, index) =>
        shaped(shape.each, item, `${where}[${index}]`, problems),
      );
    }
    problems.push(`${where}: should be a list`);
    return value;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    problems.push(`${where || "the document"}: should be an object`);
    return value;
  }
  return Object.fromEntries(
    Object.entries(shape.fields)
      .map(([name, field]) => [
        name,
        shaped(
          field,
          (value as Record<string, unknown>)[name],
          where === "" ? name : `${where}.${name}`,
          problems,
        ),
      ])
      .filter(([, held]) => held !== undefined),
  );
}

// Returns the value with only a recipe document's fields, which is one when there are no problems.
export function readShape(value: unknown): { document: RecipeDocument; problems: string[] } {
  const problems: string[] = [];
  const document = shaped({ fields: recipeDocument }, value, "", problems) as RecipeDocument;
  if (problems.length === 0 && document.source.reference.series === undefined) {
    if (document.source.reference.day !== undefined) {
      problems.push("source.reference.day: given without a series");
    }
  }
  return { document, problems };
}

// The same for a document's additions alone. A problem starts with its place in them, such as
// "keepTime.days", and ": ".
export function readAdditions(value: unknown): {
  additions: RecipeDocument["additions"];
  problems: string[];
} {
  const problems: string[] = [];
  const read = shaped({ fields: additions }, value, "", problems);
  return { additions: read as RecipeDocument["additions"], problems };
}
