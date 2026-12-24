import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { RecipeDocument } from "./recipe.ts";
import { openStore } from "./store.ts";
import { glosses, type HeldEntry, newWords } from "./vocabulary.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-vocabulary-"));
after(() => rmSync(temporaryDirectory, { recursive: true }));

const heldEntry = (entry: object) => ({ known: false, ...entry }) as HeldEntry;

test("a word's regular forms are glossed, and a longer word holding it is not", () => {
  const vocabulary = [
    heldEntry({ word: "simmer", howTo: "simmer how-to" }),
    heldEntry({ word: "slice", howTo: "slice how-to" }),
    heldEntry({ word: "fry", howTo: "fry how-to" }),
    heldEntry({ word: "chop", howTo: "chop how-to" }),
    heldEntry({ word: "dish", howTo: "dish how-to" }),
  ];
  const glossedWords = (text: string) =>
    glosses(vocabulary, [text], []).map((gloss) => "label" in gloss && gloss.label);
  for (const text of ["Simmer", "it simmers", "simmered", "keep simmering."]) {
    assert.deepEqual(glossedWords(text), ["simmer"], text);
  }
  assert.deepEqual(glossedWords("sliced, then slicing more"), ["slice"]);
  assert.deepEqual(glossedWords("fries"), ["fry"]);
  assert.deepEqual(glossedWords("fried"), ["fry"]);
  assert.deepEqual(glossedWords("chopped"), ["chop"]);
  assert.deepEqual(glossedWords("chopping"), ["chop"]);
  assert.deepEqual(glossedWords("two dishes"), ["dish"]);
  assert.deepEqual(glossedWords("golden-fried"), ["fry"]);
  assert.deepEqual(glossedWords("a shimmering dishcloth"), []);
});

test("a no-amount entry glosses its ingredient's line only when the line gives no quantity", () => {
  const vocabulary = [heldEntry({ noAmountIngredientKey: "oil", howTo: "oil how-to" })];
  const line = { text: " Frying oil", name: "Frying oil", ingredientKey: "oil" };
  assert.deepEqual(glosses(vocabulary, ["Fry"], [line]), [
    { howTo: "oil how-to", label: "Frying oil", entry: vocabulary[0] },
  ]);
  assert.deepEqual(
    glosses(vocabulary, ["Fry"], [{ ...line, text: "2 tbsp Frying oil", quantity: 2 }]),
    [],
  );
  assert.deepEqual(glosses(vocabulary, ["Fry"], [{ ...line, ingredientKey: "butter" }]), []);
});

test("glosses come in the order their words appear, once per word, then the no-amount how-tos in line order", () => {
  const vocabulary = [
    heldEntry({ noAmountIngredientKey: "salt", howTo: "salt how-to" }),
    heldEntry({ noAmountIngredientKey: "oil", howTo: "oil how-to" }),
    heldEntry({ word: "golden", howTo: "golden how-to" }),
    heldEntry({ word: "tbsp", localWord: "local spoon" }),
    heldEntry({ word: "flip", howTo: "flip how-to" }),
    heldEntry({ word: "sear", localWord: "local sear" }),
  ];
  const lines = [
    { text: " Frying oil", name: "Frying oil", ingredientKey: "oil" },
    { text: "2 tbsp butter, for searing", name: "butter", ingredientKey: "butter", quantity: 2 },
    { text: " salt", name: "salt", ingredientKey: "salt" },
  ];
  assert.deepEqual(
    glosses(vocabulary, ["Sear, flipping once, and sear again", "until golden"], lines),
    [
      { localWord: "local sear", textIndex: 0, wordEnd: 4, entry: vocabulary[5] },
      { howTo: "flip how-to", label: "flip", entry: vocabulary[4] },
      { howTo: "golden how-to", label: "golden", entry: vocabulary[2] },
      { localWord: "local spoon", textIndex: 3, wordEnd: 6, entry: vocabulary[3] },
      { howTo: "oil how-to", label: "Frying oil", entry: vocabulary[1] },
      { howTo: "salt how-to", label: "salt", entry: vocabulary[0] },
    ],
  );
});

test("a word marked known, or held with no gloss, shows nothing; the longer of two entries on the same words wins; a short word takes no forms", () => {
  const vocabulary = [
    heldEntry({ word: "boil", howTo: "boil how-to" }),
    heldEntry({ word: "boiling water" }),
    heldEntry({ word: "bring to a boil", howTo: "bring how-to" }),
    heldEntry({ word: "fry", howTo: "fry how-to" }),
    heldEntry({ word: "stir-fry" }),
    heldEntry({ word: "a little", howTo: "little how-to" }),
    heldEntry({ word: "whisk", howTo: "whisk how-to", known: true }),
    heldEntry({ noAmountIngredientKey: "salt", howTo: "salt how-to", known: true }),
  ];
  const salt = { text: " salt", name: "salt", ingredientKey: "salt" };
  assert.deepEqual(glosses(vocabulary, ["Whisk into boiling water"], [salt]), []);
  assert.deepEqual(glosses(vocabulary, ["Stir-fried, with as little oil as it takes"], []), []);
  assert.deepEqual(glosses(vocabulary, ["Fry in a little oil"], []), [
    { howTo: "fry how-to", label: "fry", entry: vocabulary[3] },
    { howTo: "little how-to", label: "a little", entry: vocabulary[5] },
  ]);
  assert.deepEqual(glosses(vocabulary, ["Bring to a boil, then boil gently"], []), [
    { howTo: "bring how-to", label: "bring to a boil", entry: vocabulary[2] },
    { howTo: "boil how-to", label: "boil", entry: vocabulary[0] },
  ]);
});

test("the load command fills a live store from a vocabulary file, and the correct command changes one entry as the store holds it", () => {
  const storePath = join(temporaryDirectory, "commands.sqlite");
  const seeded = openStore(storePath);
  seeded.putIngredient({ key: "oil", name: "frying oil" });
  seeded.close();
  const run = (input: unknown, ...commandArguments: string[]) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL("vocabulary.ts", import.meta.url)), ...commandArguments],
      {
        env: { ...process.env, EVEY_LIVE_STORE_PATH: storePath },
        input: JSON.stringify(input),
        encoding: "utf8",
      },
    );
  const heldVocabulary = () => {
    const store = openStore(storePath);
    const vocabulary = store.vocabulary();
    store.close();
    return vocabulary;
  };
  const file = [
    { word: "simmer", howTo: "small bubbles at the edge" },
    { word: "reduce", howTo: "boil until thick" },
    { noAmountIngredientKey: "oil", howTo: "enough to coat the pan" },
  ];

  const unknownIngredient = { noAmountIngredientKey: "butter", howTo: "a knob" };
  const refusedEntries = [
    { word: "simmer", howto: "misspelt field" },
    { word: "simmer", known: true },
    unknownIngredient,
  ];
  for (const refused of refusedEntries) {
    const result = run([...file, refused], "load");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Entry 4 /);
    assert.doesNotMatch(result.stderr, /simmer|butter/, "a refusal names no word");
  }
  assert.deepEqual(heldVocabulary(), []);

  assert.equal(run(file, "load").stdout, "3 entries loaded\n");
  assert.equal(run(file, "load").status, 1, "a second load is refused");

  assert.equal(run({ known: true }, "correct", "simmer").stdout, "1 entry corrected\n");
  assert.equal(run({ localWord: "local word", howTo: null }, "correct", "Simmer").status, 0);
  assert.deepEqual(heldVocabulary()[0], { word: "simmer", localWord: "local word", known: true });

  assert.equal(run({ known: false }, "correct", "simmer").status, 0);
  assert.equal(run({ word: "reduce the sauce" }, "correct", "reduce").status, 0);
  assert.equal(run({ howTo: "a thin film" }, "correct", "--no-amount", "oil").status, 0);
  assert.equal(run({ howTo: "never held" }, "correct", "fold").status, 1);
  assert.equal(run({ localWord: "local word" }, "correct", "reduce the sauce").status, 1);
  assert.equal(run({ known: "yes" }, "correct", "simmer").status, 1);
  assert.deepEqual(heldVocabulary(), [
    { word: "simmer", localWord: "local word", known: false },
    { word: "reduce the sauce", howTo: "boil until thick", known: false },
    { noAmountIngredientKey: "oil", howTo: "a thin film", known: false },
  ]);
});

function recipeSaying(id: string, texts: string[], noAmountKeys: string[] = []) {
  const ingredients = [
    ...noAmountKeys.map((key) => ({ id: key, ingredientKey: key })),
    { id: "rice", ingredientKey: "rice", quantity: 1 },
  ];
  const steps = texts.map((text, index) => ({ id: `step-${index}`, text, inputs: [] }));
  return { id, source: { ingredients, steps } } as unknown as RecipeDocument;
}
const wordsNewTo = (heldTexts: string[], texts: string[], vocabulary: HeldEntry[] = []) =>
  newWords(recipeSaying("new", texts), [recipeSaying("held", heldTexts)], vocabulary).words;

test("a word new to the corpus is listed once, as first seen, and an entry for it glosses its other forms", () => {
  for (const texts of [
    ["Deglaze", "deglazing"],
    ["Sprinkling", "sprinkle", "sprinkled"],
    ["Scored", "score"],
    ["Fried", "fry", "fries"],
    ["Basted", "baste"],
    ["Simmering", "simmers"],
    ["Tossed", "toss"],
    ["Chopped", "chop"],
    ["Patties", "patty"],
    ["Sautéing", "sauté"],
    ["String"],
    ["Pan's", "pans", "10min"],
  ]) {
    const [firstSeen] = texts[0].toLowerCase().split("'");
    assert.deepEqual(wordsNewTo([], texts), [firstSeen], texts.join());
    const vocabulary = [heldEntry({ word: firstSeen, howTo: "how-to" })];
    for (const text of texts.filter((other) => other !== "10min")) {
      assert.equal(glosses(vocabulary, [text], []).length, 1, text);
    }
  }
});

test("a word that only looks like a form of another is its own", () => {
  assert.deepEqual(wordsNewTo(["until you see the base"], ["Seed"]), ["seed"]);
  assert.deepEqual(glosses([heldEntry({ word: "seed", howTo: "how-to" })], ["see"], []), []);
});

test("a word is not listed when a held recipe has it in another form or the vocabulary holds it", () => {
  assert.deepEqual(wordsNewTo(["Keep searing"], ["Sear, seared, sears"]), []);
  const vocabulary = [heldEntry({ word: "deep fry" }), heldEntry({ word: "toss", known: true })];
  assert.deepEqual(wordsNewTo([], ["Deep fried, tossed, in at 5 cm"], vocabulary), []);
});

test("ordinary words and contractions are not listed, and cooking words beside them are", () => {
  const texts = ["If you've time, sear both sides and don't stop", "Then deglaze using the wine"];
  assert.deepEqual(wordsNewTo([], texts), ["sear", "deglaze", "wine"]);
});

test("an ingredient with no amount is listed until the vocabulary, or the version being corrected, has it", () => {
  const recipe = recipeSaying("new", [], ["salt", "pepper", "oil"]);
  const held = [recipeSaying("new", [], ["pepper"]), recipeSaying("other", [], ["oil"])];
  const vocabulary = [heldEntry({ noAmountIngredientKey: "salt" })];
  assert.deepEqual(newWords(recipe, held, vocabulary).noAmountIngredientKeys, ["oil"]);
});
