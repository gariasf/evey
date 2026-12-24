// The diet rules: which foods the owner's diet excludes, and where a recipe names one.
import type { Breach, Ingredient, RecipeDocument } from "./recipe.ts";
import { formsPattern } from "./word-forms.ts";

export const startingExcludedFoods = [
  "abalone",
  "clam",
  "cockle",
  "crab",
  "crabmeat",
  "crabstick",
  "crawfish",
  "crayfish",
  "krill",
  "langoustine",
  "lobster",
  "mussel",
  "oyster",
  "prawn",
  "scallop",
  "scampi",
  "seafood mix",
  "shellfish",
  "shrimp",
  "surimi",
  "whelk",
];

// Phrases that hold an excluded food's word and none of the food.
const harmlessPhrases: Record<string, string[]> = {
  crab: ["crab apple"],
  oyster: ["oyster mushroom"],
  scallop: ["scalloped"],
};

export const excludedFoodName = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

function names(text: string, food: string) {
  const searched = (harmlessPhrases[food] ?? []).reduce(
    (remaining, phrase) => remaining.replace(formsPattern(phrase), ";"),
    text,
  );
  return formsPattern(food).test(searched);
}

// The adaptation note and the source's notes are left out, since they may name what was replaced.
export function dietBreaches(
  { source }: RecipeDocument,
  excludedFoods: string[],
  ingredientByKey: (key: string) => Ingredient | undefined,
): Breach[] {
  const lineTexts = source.ingredients.map(({ id, ingredientKey, note }) => {
    const ingredient = ingredientByKey(ingredientKey);
    const texts = [ingredientKey.replaceAll("-", " "), ingredient?.name];
    return {
      where: `ingredient line ${id}`,
      text: [...texts, ingredient?.owner?.shelfName, note].filter(Boolean).join("; "),
    };
  });
  const stepTexts = source.steps.map(({ id, text, doneCue }) => ({
    where: `step ${id}`,
    text: [text, doneCue].filter(Boolean).join("; "),
  }));
  return [...lineTexts, ...stepTexts].flatMap(({ where, text }) =>
    excludedFoods
      .filter((food) => names(text, food))
      .map((food): Breach => ({ rule: "no excluded food", where: `${food} in ${where}` })),
  );
}
