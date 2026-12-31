// The diet rules: which foods the owner's diet excludes, and where a recipe names one.
import type { Breach, RecipeDocument, ShownIngredient } from "./recipe.ts";

export const startingExcludedFoods = [
  "abalone",
  "chikuwa",
  "clam",
  "cockle",
  "conch",
  "crab",
  "crabcake",
  "crabmeat",
  "crabstick",
  "crawfish",
  "crayfish",
  "kamaboko",
  "kanikama",
  "krill",
  "langoustine",
  "lobster",
  "mussel",
  "oyster",
  "prawn",
  "scallop",
  "scampi",
  "seafood",
  "shellfish",
  "shrimp",
  "surimi",
  "whelk",
  "winkle",
];

// Phrases that hold an excluded food's word and none of the food.
const harmlessPhrases = new Map([
  ["crab", ["crab apple"]],
  ["lobster", ["lobster mushroom"]],
  ["oyster", ["oyster mushroom", "king oyster", "vegetarian oyster sauce", "vegan oyster sauce"]],
]);

// A word without its plural ending. Both sides of a comparison are cut the same way, so what is
// left need not be a word.
const stem = (word: string) =>
  word
    .replace(/(?<![su])s$/, "")
    .replace(/e$/, "")
    .replace(/y$/, "i");

const stemsIn = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map(stem);

// Where a phrase stands among the words, also when one side writes it as a single word.
function findPhrase(words: string[], phrase: string) {
  const wanted = stemsIn(phrase).join("");
  for (let start = 0; start < words.length; start++) {
    let joined = "";
    for (let end = start; end < words.length && joined.length < wanted.length; end++) {
      joined += words[end];
      if (joined === wanted) return { start, end };
    }
  }
}

function names(text: string, food: string) {
  const words = stemsIn(text);
  for (const phrase of harmlessPhrases.get(food) ?? []) {
    for (let found = findPhrase(words, phrase); found; found = findPhrase(words, phrase)) {
      words.splice(found.start, found.end - found.start + 1, "");
    }
  }
  return findPhrase(words, food) !== undefined;
}

// Every name of a food counts, whichever the recipe uses. The adaptation note and the source's notes
// are left out, since they may name what was replaced.
export function dietBreaches(
  { source }: RecipeDocument,
  excludedFoods: string[],
  ingredientByKey: (key: string) => ShownIngredient | undefined,
): Breach[] {
  const lines = source.ingredients.map(({ id, ingredientKey, unit, note }) => {
    const ingredient = ingredientByKey(ingredientKey);
    const otherNames = ingredient?.otherNames ?? [];
    const foodNames = [ingredient, ...otherNames].flatMap((named) => [named?.key, named?.name]);
    const texts = [ingredientKey, ...foodNames, unit, note];
    return { where: `ingredient line ${id}`, texts };
  });
  const steps = source.steps.map(({ id, text, doneCue }) => ({
    where: `step ${id}`,
    texts: [text, doneCue],
  }));
  return [...lines, ...steps].flatMap(({ where, texts }) =>
    excludedFoods
      .filter((food) => texts.some((text) => text && names(text, food)))
      .map((food): Breach => ({ rule: "no excluded food", where: `${food} in ${where}` })),
  );
}
