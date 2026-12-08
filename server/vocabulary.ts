import { readFileSync } from "node:fs";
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
export type Gloss =
  | { localWord: string; textIndex: number; end: number }
  | { howTo: string; label: string };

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

function formsPattern(word: string) {
  const eachWord = word
    .trim()
    .split(/\s+/)
    .map((part) => `(?:${regularForms(part).map(RegExp.escape).join("|")})`);
  return new RegExp(`(?<![\\p{L}\\p{N}-])${eachWord.join("\\s+")}(?![\\p{L}\\p{N}-])`, "giu");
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
      if (entry.localWord) return [{ localWord: entry.localWord, textIndex, end }];
      return entry.howTo ? [{ howTo: entry.howTo, label: entry.word }] : [];
    });
  });
  const noAmountGlosses = ingredientLines.flatMap((line): Gloss[] => {
    if (line.quantity !== undefined) return [];
    const entry = vocabulary.find(
      (held) =>
        "noAmountIngredientKey" in held && held.noAmountIngredientKey === line.ingredientKey,
    );
    return entry?.howTo && !entry.known ? [{ howTo: entry.howTo, label: line.name }] : [];
  });
  return [...wordGlosses, ...noAmountGlosses];
}

const isText = (value: unknown) => typeof value === "string" && value.trim() !== "";

function isVocabularyEntry(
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
  const [command, heldWord] = process.argv.slice(2);
  const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
  try {
    if (command !== "load" && command !== "correct") {
      throw new Error(
        "Usage: npm run vocabulary -- load < <vocabulary file>, or correct [<held word>] < <entry file>",
      );
    }
    const read: unknown = JSON.parse(readFileSync(0, "utf8"));
    const entries = command === "load" && Array.isArray(read) ? read : [read];
    const refusedIndex = entries.findIndex(
      (entry) => !isVocabularyEntry(entry, (key) => store.ingredient(key) !== undefined),
    );
    if (refusedIndex >= 0) {
      throw new Error(
        `Entry ${refusedIndex + 1} isn't a vocabulary entry: a word with at most one of localWord and howTo, or a noAmountIngredientKey the store holds with at most a howTo`,
      );
    }
    if (command === "load") {
      store.loadVocabulary(entries);
      console.log(`${entries.length} entries loaded`);
    } else if (store.correctVocabularyEntry(entries[0], heldWord)) {
      console.log("1 entry corrected");
    } else {
      throw new Error("The vocabulary holds no such entry");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    store.close();
  }
}
