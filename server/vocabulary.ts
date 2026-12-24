import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { RecipeDocument } from "./recipe.ts";
import { openLiveOrFixtureStore } from "./store.ts";

export type VocabularyEntry =
  | { word: string; localWord?: string; howTo?: string }
  | { noAmountIngredientKey: string; howTo?: string };
export type HeldEntry = VocabularyEntry & { known: boolean };
export type ShownIngredientLine = {
  text: string;
  name: string;
  ingredientKey: string;
  quantity?: number;
};
export type Gloss = (
  | { localWord: string; textIndex: number; wordEnd: number }
  | { howTo: string; label: string }
) & { entry: HeldEntry };

const shortestInflectedLength = 3;
const isInflected = (word: string) => word.length >= shortestInflectedLength;

function regularForms(word: string): string[] {
  const stem = word.slice(0, -1);
  const forms = [word, `${word}s`, `${word}ing`];
  if (/(?:[sxzo]|ch|sh)$/i.test(word)) forms.push(`${word}es`);
  if (/[^aeiou]y$/i.test(word)) forms.push(`${stem}ies`, `${stem}ied`);
  if (/e$/i.test(word)) forms.push(`${word}d`, `${stem}ing`);
  else forms.push(`${word}ed`);
  if (/[^aeiou][aeiou][^aeiouwxy]$/i.test(word)) {
    forms.push(`${word}${word.at(-1)}ed`, `${word}${word.at(-1)}ing`);
  }
  return forms;
}

// Every word the given one may be a form of, itself included, whether or not such a word exists.
function possibleBases(word: string): string[] {
  const endings = /(?:ss|eed)$/.test(word) ? [] : ["s", "es", "ed", "ing"];
  const stems = endings.flatMap((ending) => {
    const stem = word.slice(0, -ending.length);
    return word.endsWith(ending) && /[aeiouy]/i.test(stem) ? [stem] : [];
  });
  const bases = stems.flatMap((stem) => [
    stem,
    `${stem}e`,
    stem.replace(/i$/, "y"),
    stem.replace(/([^aeiou])\1$/, "$1"),
  ]);
  return [
    word,
    ...new Set(bases.filter((base) => isInflected(base) && regularForms(base).includes(word))),
  ];
}

function formsPattern(word: string) {
  const eachWord = word
    .trim()
    .split(/\s+/)
    .map((part) => (isInflected(part) ? possibleBases(part).flatMap(regularForms) : [part]))
    .map((forms) => `(?:${forms.map(RegExp.escape).join("|")})`);
  return new RegExp(`(?<![\\p{L}\\p{N}])${eachWord.join("\\s+")}(?![\\p{L}\\p{N}])`, "giu");
}

// Plain English that no recipe needs explained. A word with a meaning of its own in a kitchen, such
// as rest or fold, stays out.
const ordinaryWords = `
  the this that these those they them their you your yourself its itself our who which what when
  where while why how one two three four five six seven eight nine ten first second third half
  once twice and but nor yet not for from with without within into onto out off over under above
  below between underneath beneath behind beside against around about across along through
  throughout during before after until since because though although unless than then there here
  again also too very just only even still quite rather much many more most less least few several
  some any all both each every either neither other another same such enough almost nearly are was
  were been being have has had does did done doing can could may might must shall should will
  would let get got give given gives take taken make made keep kept put use need want like prefer
  try look see seen sure start begin end finish continue stop repeat leave left go going gone come
  become came happen happens help allow ensure avoid miss notice find found place bring move push
  hold reach remain depend include call say tell think know mean work seem small smaller smallest
  large larger largest big bigger long longer short shorter wide wider width thick thicker
  thickness high higher low lower good better best nice easy extra whole main next last later
  early earlier side bottom middle centre center edge inside outside internal external surface
  part piece way time times minute hour day night week moment spot area amount number bit lot lots
  kind type sort couple remaining possible necessary optional desired ready right wrong away back
  forward together apart aside further already always never often sometimes usually occasionally
  immediately quickly slowly gently carefully lightly loosely tightly evenly completely fully
  mostly slightly roughly thoroughly rapidly naturally freshly otherwise however instead else etc
  maybe perhaps careful except ingredient ingredients recipe mixture his her she old new
  everything nothing something anything whether upon via cannot finally different similar eleven
  twelve fifteen twenty thirty
`
  .trim()
  .split(/\s+/);

export type NewWords = { words: string[]; noAmountIngredientKeys: string[] };

const stepTexts = ({ source }: RecipeDocument) =>
  source.steps.flatMap(({ text, doneCue }) => (doneCue === undefined ? [text] : [text, doneCue]));

const wordsIn = (text: string) =>
  [...text.toLowerCase().matchAll(/(?<![\p{L}\p{N}])\p{L}+(?:['’]\p{L}+)*(?![\p{L}\p{N}])/gu)]
    .map(([word]) => word.replace(/['’]s$/, ""))
    .filter((word) => isInflected(word) && !/['’]/.test(word));

const noAmountKeys = ({ source }: RecipeDocument) =>
  source.ingredients.flatMap(({ quantity, ingredientKey }) =>
    quantity === undefined ? [ingredientKey] : [],
  );

// What the recipe says that no held recipe does and the vocabulary doesn't hold, ordinary words
// aside. An ingredient with no amount is new unless the vocabulary or an earlier version of the recipe has it.
export function newWords(
  recipe: RecipeDocument,
  heldRecipes: RecipeDocument[],
  vocabulary: VocabularyEntry[],
): NewWords {
  const seenWords = [...ordinaryWords, ...heldRecipes.flatMap(stepTexts).flatMap(wordsIn)];
  const seenBases = new Set(seenWords.flatMap(possibleBases));
  const heldPatterns = vocabulary.flatMap((entry) =>
    "word" in entry ? [formsPattern(entry.word)] : [],
  );
  const words: string[] = [];
  for (const text of stepTexts(recipe)) {
    const unheldText = heldPatterns.reduce((rest, pattern) => rest.replace(pattern, " "), text);
    for (const word of wordsIn(unheldText)) {
      const bases = possibleBases(word);
      if (!bases.some((base) => seenBases.has(base))) words.push(word);
      for (const base of bases) seenBases.add(base);
    }
  }
  const heldVersion = heldRecipes.find(({ id }) => id === recipe.id);
  const heldKeys = new Set([
    ...vocabulary.flatMap((entry) =>
      "noAmountIngredientKey" in entry ? [entry.noAmountIngredientKey] : [],
    ),
    ...(heldVersion ? noAmountKeys(heldVersion) : []),
  ]);
  const newKeys = new Set(noAmountKeys(recipe).filter((key) => !heldKeys.has(key)));
  return { words, noAmountIngredientKeys: [...newKeys] };
}

export function glosses(
  vocabulary: HeldEntry[],
  stepTexts: string[],
  ingredientLines: ShownIngredientLine[],
): Gloss[] {
  const texts = [...stepTexts, ...ingredientLines.map((line) => line.text)];
  const glossed = new Set<HeldEntry>();
  const wordGlosses = texts.flatMap((text, textIndex) => {
    const matches = vocabulary.flatMap((entry) =>
      "word" in entry
        ? [...text.matchAll(formsPattern(entry.word))].map((match) => ({
            entry,
            start: match.index,
            end: match.index + match[0].length,
          }))
        : [],
    );
    matches.sort((first, second) => first.start - second.start || second.end - first.end);
    let coveredTo = 0;
    return matches.flatMap(({ entry, start, end }): Gloss[] => {
      if (start < coveredTo) return [];
      coveredTo = end;
      if (entry.known || glossed.has(entry)) return [];
      glossed.add(entry);
      if (entry.localWord) return [{ localWord: entry.localWord, textIndex, wordEnd: end, entry }];
      return entry.howTo ? [{ howTo: entry.howTo, label: entry.word, entry }] : [];
    });
  });
  const noAmountGlosses = ingredientLines.flatMap((line): Gloss[] => {
    if (line.quantity !== undefined) return [];
    const entry = vocabulary.find(
      (heldEntry) =>
        "noAmountIngredientKey" in heldEntry &&
        heldEntry.noAmountIngredientKey === line.ingredientKey,
    );
    return entry?.howTo && !entry.known ? [{ howTo: entry.howTo, label: line.name, entry }] : [];
  });
  return [...wordGlosses, ...noAmountGlosses];
}

const entryShape =
  "isn't a vocabulary entry: a word with at most one of localWord and howTo, or a noAmountIngredientKey the store holds with at most a howTo";

const isText = (value: unknown) => typeof value === "string" && value.trim() !== "";

export function isVocabularyEntry(
  value: unknown,
  isKnownIngredient: (key: string) => boolean,
): value is VocabularyEntry {
  if (typeof value !== "object" || value === null) return false;
  const { word, noAmountIngredientKey, localWord, howTo, ...otherFields } = value as Record<
    string,
    unknown
  >;
  if (Object.keys(otherFields).length > 0) return false;
  if (![localWord, howTo].every((gloss) => gloss === undefined || isText(gloss))) return false;
  if (noAmountIngredientKey === undefined) {
    return isText(word) && (localWord === undefined || howTo === undefined);
  }
  return (
    word === undefined &&
    localWord === undefined &&
    typeof noAmountIngredientKey === "string" &&
    isKnownIngredient(noAmountIngredientKey)
  );
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    options: { "no-amount": { type: "boolean", default: false } },
    allowPositionals: true,
  });
  const [command, heldWordOrKey] = positionals;
  const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
  const isEntry = (value: unknown) =>
    isVocabularyEntry(value, (key) => store.ingredient(key) !== undefined);
  try {
    if (command === "load" && heldWordOrKey === undefined) {
      const parsedInput: unknown = JSON.parse(readFileSync(0, "utf8"));
      const entries = Array.isArray(parsedInput) ? parsedInput : [parsedInput];
      const refusedIndex = entries.findIndex((entry) => !isEntry(entry));
      if (refusedIndex >= 0) throw new Error(`Entry ${refusedIndex + 1} ${entryShape}`);
      store.loadVocabulary(entries);
      console.log(`${entries.length} entries loaded`);
    } else if (command === "correct" && heldWordOrKey !== undefined) {
      const changes: unknown = JSON.parse(readFileSync(0, "utf8"));
      const heldAs = values["no-amount"]
        ? { noAmountIngredientKey: heldWordOrKey }
        : { word: heldWordOrKey };
      const corrected = store.correctVocabularyEntry(heldAs, (heldEntry) => {
        const { known, ...entry } = Object.fromEntries(
          Object.entries({ ...heldEntry, ...(changes as object) }).filter(
            ([, value]) => value !== null,
          ),
        );
        if (typeof known !== "boolean" || !isEntry(entry)) {
          throw new Error(`The corrected entry ${entryShape}, and known is true or false`);
        }
        return { ...entry, known };
      });
      if (!corrected) throw new Error("The vocabulary holds no such entry");
      console.log("1 entry corrected");
    } else {
      throw new Error(
        "Usage: npm run vocabulary -- load < <vocabulary file>, or correct [--no-amount] <held word or ingredient key> < <changes file>",
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    store.close();
  }
}
