// Reads a recipe document pasted with other text around it, and says what keeps it out of the
// corpus. Rules every stored recipe keeps are recipe.ts's; the store does the storing.
import { randomBytes } from "node:crypto";
import { breaches, type RecipeDocument } from "./recipe.ts";
import { readShape } from "./recipe-shape.ts";
import type { Store } from "./store.ts";

export type PastedRecipe = { recipe: RecipeDocument } | { problems: string[] };

// What the time to eating needs, which a recipe already in the corpus may lack.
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

export function readPastedRecipe(
  pastedText: string,
  store: Pick<Store, "ingredient" | "recipe">,
): PastedRecipe {
  let parsed: object;
  try {
    const documentText = pastedText.slice(pastedText.indexOf("{"), pastedText.lastIndexOf("}") + 1);
    parsed = JSON.parse(documentText, (_name, value) => value ?? undefined);
  } catch (error) {
    return { problems: [`no JSON document that can be read: ${(error as Error).message}`] };
  }
  const recipe = readShape({ ...parsed, id: randomBytes(6).toString("hex") }).document;
  const broken = breaches(recipe, (key) => store.ingredient(key) !== undefined);
  const problems = broken.map(({ rule, where }) =>
    rule === "document shape" ? where : `${rule}: ${where}`,
  );
  const unreadable = broken.some(
    ({ rule }) => rule === "document shape" || rule === "known schema version",
  );
  if (!unreadable) problems.push(...missingEstimates(recipe), ...missingSubRecipes(recipe, store));
  return problems.length > 0 ? { problems } : { recipe };
}
