// Reads a recipe document pasted with other text around it, and says what keeps it out of the
// corpus. Rules every stored recipe keeps are recipe.ts's; the store does the storing.
import { createHash } from "node:crypto";
import { dietBreaches } from "./diet-rules.ts";
import {
  type Breach,
  breaches,
  type Ingredient,
  type RecipeDocument,
  schemaVersion,
} from "./recipe.ts";
import { readShape } from "./recipe-shape.ts";
import type { Shop, Store } from "./store.ts";

// newIngredients are the ones evey doesn't know, as they join when the owner changes nothing.
export type ReadRecipe = { recipe: RecipeDocument; newIngredients: Ingredient[] };
export type PastedRecipe = ReadRecipe | { problems: string[] };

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

function unknownKeys({ source }: RecipeDocument, store: Pick<Store, "ingredient">) {
  const keys = new Set(source.ingredients.map(({ ingredientKey }) => ingredientKey));
  return [...keys].filter((key) => store.ingredient(key) === undefined);
}

function malformedKeys(keys: string[]) {
  return keys
    .filter((key) => !/^[\p{Ll}\d]+(-[\p{Ll}\d]+)*$/u.test(key))
    .map((key) => `new ingredient key: ${key} should be lower-case words joined by dashes`);
}

function newIngredient(key: string, shops: Shop[]): Ingredient {
  const owner = { staple: false, ...(shops.length > 0 && { shop: shops[0].id }) };
  return { key, name: key.replaceAll("-", " "), owner };
}

const breachText = ({ rule, where }: Breach) => `${rule}: ${where}`;

export function dietProblems(
  { recipe, newIngredients }: ReadRecipe,
  store: Pick<Store, "excludedFoods" | "ingredient">,
): string[] {
  const newByKey = new Map(newIngredients.map((ingredient) => [ingredient.key, ingredient]));
  return dietBreaches(
    recipe,
    store.excludedFoods(),
    (key) => newByKey.get(key) ?? store.ingredient(key),
  ).map(breachText);
}

export function withIngredientKeys(
  recipe: RecipeDocument,
  keysByPastedKey: Map<string, string>,
): RecipeDocument {
  const ingredients = recipe.source.ingredients.map((line) => ({
    ...line,
    ingredientKey: keysByPastedKey.get(line.ingredientKey) ?? line.ingredientKey,
  }));
  return { ...recipe, source: { ...recipe.source, ingredients } };
}

// The same document always gets the same id.
export function readPastedRecipe(
  pastedText: string,
  store: Pick<Store, "excludedFoods" | "ingredient" | "recipe" | "shops">,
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
  const newKeys = unknownKeys(recipe, store);
  const problems = [
    ...breaches(recipe, () => true).map(breachText),
    ...dietProblems({ recipe, newIngredients: [] }, store),
    ...malformedKeys(newKeys),
    ...missingEstimates(recipe),
    ...missingSubRecipes(recipe, store),
  ];
  if (problems.length > 0) return { problems };
  const shops = store.shops();
  return { recipe, newIngredients: newKeys.map((key) => newIngredient(key, shops)) };
}
