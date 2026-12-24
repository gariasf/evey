// Reads a recipe document pasted with other text around it, and says what keeps it out of the
// corpus. Rules every stored recipe keeps are recipe.ts's; the store does the storing.
import { createHash } from "node:crypto";
import { breaches, type RecipeDocument, schemaVersion } from "./recipe.ts";
import { readShape } from "./recipe-shape.ts";
import type { Store } from "./store.ts";

export type PastedRecipe = { recipe: RecipeDocument } | { problems: string[] };

function documentTextIn(pastedText: string) {
  const start = pastedText.search(/\{\s*"/);
  if (start < 0) return "";
  const fromStart = pastedText.slice(start);
  let depth = 0;
  for (const { 0: token, index } of fromStart.matchAll(/"(?:[^"\\]|\\.)*"|[{}]/g)) {
    if (token === "{") depth++;
    if (token === "}") depth--;
    if (depth === 0) return fromStart.slice(0, index + 1);
  }
  return fromStart;
}

function missingEstimates({ source, additions }: RecipeDocument) {
  return [
    ...(additions.handsOnMinutes === undefined ? ["additions.handsOnMinutes: missing"] : []),
    ...source.steps.flatMap(({ timer }, index) =>
      timer && timer.attention === undefined
        ? [`source.steps[${index}].timer.attention: missing`]
        : [],
    ),
  ];
}

function missingSubRecipes({ source }: RecipeDocument, store: Pick<Store, "recipe">) {
  return source.ingredients.flatMap(({ subRecipeId }, index) =>
    subRecipeId !== undefined && store.recipe(subRecipeId) === undefined
      ? [`source.ingredients[${index}].subRecipeId: evey holds no such recipe`]
      : [],
  );
}

// The same document always gets the same id.
export function readPastedRecipe(
  pastedText: string,
  store: Pick<Store, "ingredient" | "recipe">,
): PastedRecipe {
  let parsed: Partial<RecipeDocument>;
  try {
    parsed = JSON.parse(documentTextIn(pastedText), (_name, value) => value ?? undefined);
  } catch (error) {
    return { problems: [`no JSON document that can be read: ${(error as Error).message}`] };
  }
  if (parsed.schemaVersion !== schemaVersion) {
    return { problems: [`schemaVersion: should be ${schemaVersion}`] };
  }
  const id = createHash("sha256").update(JSON.stringify(parsed)).digest("hex").slice(0, 12);
  const { document: recipe, problems: shapeProblems } = readShape({ ...parsed, id });
  if (shapeProblems.length > 0) return { problems: shapeProblems };
  const problems = [
    ...breaches(recipe, (key) => store.ingredient(key) !== undefined).map(
      ({ rule, where }) => `${rule}: ${where}`,
    ),
    ...missingEstimates(recipe),
    ...missingSubRecipes(recipe, store),
  ];
  return problems.length > 0 ? { problems } : { recipe };
}
