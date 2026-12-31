// Reads a recipe document, pasted with other text around it or sent by the assistant, and says what
// keeps it out of the corpus. Rules every stored recipe keeps are recipe.ts's; the store does the storing.
import { dietBreaches } from "./diet-rules.ts";
import { ingredientsNamed, isKey, startingOwnerHalf } from "./new-ingredients.ts";
import {
  type Breach,
  breaches,
  contentHash,
  equipmentKinds,
  type Ingredient,
  type RecipeDocument,
  schemaVersion,
} from "./recipe.ts";
import { readShape } from "./recipe-shape.ts";
import type { Renderer } from "./renderer.ts";
import { unfitSteps } from "./step-sizes.ts";
import type { Shop, Store } from "./store.ts";

// newIngredients are the ones evey doesn't know, as they join when the owner changes nothing.
// replaces is the recipe evey holds under the id the pasted document names.
export type ReadRecipe = {
  recipe: RecipeDocument;
  newIngredients: Ingredient[];
  replaces?: RecipeDocument;
};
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
    ...source.steps.flatMap(({ equipment = [], heat, timer }, index) => [
      ...(heat === undefined && equipment.some((kind) => equipmentKinds[kind]?.needsHeat)
        ? [`source.steps[${index}].heat: missing`]
        : []),
      ...(timer && timer.attention === undefined
        ? [`source.steps[${index}].timer.attention: missing`]
        : []),
    ]),
  ];
}

function missingSubRecipes({ id, source }: RecipeDocument, store: Pick<Store, "recipe">) {
  return source.ingredients.flatMap(({ subRecipeId }, index) =>
    subRecipeId !== undefined && (subRecipeId === id || store.recipe(subRecipeId) === undefined)
      ? [`source.ingredients[${index}].subRecipeId: evey holds no such other recipe`]
      : [],
  );
}

function unknownKeys({ source }: RecipeDocument, store: Pick<Store, "ingredient">) {
  const keys = new Set(source.ingredients.map(({ ingredientKey }) => ingredientKey));
  return [...keys].filter((key) => store.ingredient(key) === undefined);
}

function malformedKeys(keys: string[]) {
  return keys
    .filter((key) => !isKey(key))
    .map((key) => `new ingredient key: ${key} should be lower-case words joined by dashes`);
}

function newIngredient(key: string, shops: Shop[]): Ingredient {
  return { key, name: key.replaceAll("-", " "), owner: startingOwnerHalf(shops) };
}

const breachText = ({ rule, where }: Breach) => `${rule}: ${where}`;

// Finds an ingredient among the recipe's new ones and those evey knows.
export function ingredientLookup(
  { newIngredients }: Pick<ReadRecipe, "newIngredients">,
  store: Pick<Store, "ingredient">,
) {
  const newByKey = new Map(newIngredients.map((ingredient) => [ingredient.key, ingredient]));
  return (key: string) => newByKey.get(key) ?? store.ingredient(key);
}

export function dietProblems(
  read: Pick<ReadRecipe, "recipe" | "newIngredients">,
  store: Pick<Store, "excludedFoods" | "ingredient">,
): string[] {
  const ingredientByKey = ingredientLookup(read, store);
  return dietBreaches(read.recipe, store.excludedFoods(), ingredientByKey).map(breachText);
}

// What stops a recipe that evey could store and the terminal couldn't show whole, also once the links of
// its ingredients are taken back.
export async function fitProblems(
  read: ReadRecipe,
  store: Pick<Store, "ingredient" | "ingredientWithKey" | "shownKey">,
  renderer: Renderer,
): Promise<string[]> {
  const { recipe } = read;
  const isLinked = recipe.source.ingredients.some(
    ({ ingredientKey }) => store.shownKey(ingredientKey) !== ingredientKey,
  );
  const lookups = [store.ingredient, ...(isLinked ? [store.ingredientWithKey] : [])];
  const stepIds = new Set<string>();
  for (const ingredient of lookups) {
    const ingredientByKey = ingredientLookup(read, { ingredient });
    for (const id of await unfitSteps(recipe, ingredientByKey, renderer)) stepIds.add(id);
  }
  return [...stepIds].map((id) => `too long for the terminal, split it in two: step ${id}`);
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

// A new key made of an other name means the ingredient evey holds that name for.
function withKeysOfOtherNames(
  recipe: RecipeDocument,
  store: Pick<Store, "ingredient" | "ingredients">,
): RecipeDocument {
  const allOtherNames = store.ingredients().flatMap(({ otherNames = [] }) => otherNames);
  const keysByPastedKey = new Map<string, string>();
  for (const key of unknownKeys(recipe, store)) {
    const [named] = ingredientsNamed(allOtherNames, key);
    if (named) keysByPastedKey.set(key, named.key);
  }
  return withIngredientKeys(recipe, keysByPastedKey);
}

// A document keeps the id of a recipe evey holds. Any other gets one made from its text, so the same
// document always gets the same id.
export function readPastedRecipe(
  pastedText: string,
  store: Pick<Store, "excludedFoods" | "ingredient" | "ingredients" | "recipe" | "shops">,
): PastedRecipe {
  let parsed: Partial<RecipeDocument>;
  try {
    parsed = JSON.parse(
      documentTextIn(pastedText.normalize("NFC")),
      (_name, value) => value ?? undefined,
    );
  } catch (error) {
    return { problems: [`no JSON document that can be read: ${(error as Error).message}`] };
  }
  if (parsed.schemaVersion !== schemaVersion) {
    return { problems: [`schemaVersion: should be ${schemaVersion}`] };
  }
  const replaces = typeof parsed.id === "string" ? store.recipe(parsed.id) : undefined;
  const id = replaces?.id ?? contentHash(parsed);
  const { document, problems: shapeProblems } = readShape({ ...parsed, id });
  if (shapeProblems.length > 0) return { problems: shapeProblems };
  const recipe = withKeysOfOtherNames(document, store);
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
  return {
    recipe,
    newIngredients: newKeys.map((key) => newIngredient(key, shops)),
    replaces,
  };
}
