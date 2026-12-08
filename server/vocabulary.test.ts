import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { openStore } from "./store.ts";
import { glosses, type HeldEntry } from "./vocabulary.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-vocabulary-"));
after(() => rmSync(temporaryDirectory, { recursive: true }));

const held = (entry: object) => ({ known: false, ...entry }) as HeldEntry;

test("a word's regular forms are glossed, and a longer word holding it is not", () => {
  const vocabulary = [
    held({ word: "simmer", howTo: "simmer how-to" }),
    held({ word: "slice", howTo: "slice how-to" }),
    held({ word: "fry", howTo: "fry how-to" }),
    held({ word: "chop", howTo: "chop how-to" }),
    held({ word: "dish", howTo: "dish how-to" }),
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
  assert.deepEqual(glossedWords("a shimmering, stir-fried dishcloth"), []);
});

test("a no-amount entry glosses its ingredient's line only when the line gives no quantity", () => {
  const vocabulary = [held({ noAmountIngredientKey: "oil", howTo: "oil how-to" })];
  const line = { text: " Frying oil", name: "Frying oil", ingredientKey: "oil" };
  assert.deepEqual(glosses(vocabulary, ["Fry"], [line]), [
    { howTo: "oil how-to", label: "Frying oil" },
  ]);
  assert.deepEqual(
    glosses(vocabulary, ["Fry"], [{ ...line, text: "2 tbsp Frying oil", quantity: 2 }]),
    [],
  );
  assert.deepEqual(glosses(vocabulary, ["Fry"], [{ ...line, ingredientKey: "butter" }]), []);
});

test("glosses come in the order their words appear, once per word, then the no-amount how-tos in line order", () => {
  const vocabulary = [
    held({ noAmountIngredientKey: "salt", howTo: "salt how-to" }),
    held({ noAmountIngredientKey: "oil", howTo: "oil how-to" }),
    held({ word: "golden", howTo: "golden how-to" }),
    held({ word: "tbsp", localWord: "local spoon" }),
    held({ word: "flip", howTo: "flip how-to" }),
    held({ word: "sear", localWord: "local sear" }),
  ];
  const lines = [
    { text: " Frying oil", name: "Frying oil", ingredientKey: "oil" },
    { text: "2 tbsp butter, for searing", name: "butter", ingredientKey: "butter", quantity: 2 },
    { text: " salt", name: "salt", ingredientKey: "salt" },
  ];
  assert.deepEqual(
    glosses(vocabulary, ["Sear, flipping once, and sear again", "until golden"], lines),
    [
      { localWord: "local sear", textIndex: 0, end: 4 },
      { howTo: "flip how-to", label: "flip" },
      { howTo: "golden how-to", label: "golden" },
      { localWord: "local spoon", textIndex: 3, end: 6 },
      { howTo: "oil how-to", label: "Frying oil" },
      { howTo: "salt how-to", label: "salt" },
    ],
  );
});

test("a word marked known, or held with no gloss, shows nothing, and the longer of two entries on the same words wins", () => {
  const vocabulary = [
    held({ word: "boil", howTo: "boil how-to" }),
    held({ word: "boiling water" }),
    held({ word: "bring to a boil", howTo: "bring how-to" }),
    held({ word: "whisk", howTo: "whisk how-to", known: true }),
    held({ noAmountIngredientKey: "salt", howTo: "salt how-to", known: true }),
  ];
  const salt = { text: " salt", name: "salt", ingredientKey: "salt" };
  assert.deepEqual(glosses(vocabulary, ["Whisk into boiling water"], [salt]), []);
  assert.deepEqual(glosses(vocabulary, ["Bring to a boil, then boil gently"], []), [
    { howTo: "bring how-to", label: "bring to a boil" },
    { howTo: "boil how-to", label: "boil" },
  ]);
});

test("the load command fills a live store from a vocabulary file, and the correct command replaces one entry", () => {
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
  const held = () => {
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
  for (const refused of [{ word: "simmer", howto: "misspelt field" }, unknownIngredient]) {
    const result = run([...file, refused], "load");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Entry 4 /);
    assert.doesNotMatch(result.stderr, /simmer|butter/, "a refusal names no word");
  }
  assert.deepEqual(held(), []);

  const loaded = run(file, "load");
  assert.equal(loaded.stdout, "3 entries loaded\n");
  assert.equal(run(file, "load").status, 1, "a second load is refused");

  const corrected = run(
    { word: "reduce the sauce", howTo: "boil until it coats a spoon" },
    "correct",
    "reduce",
  );
  assert.equal(corrected.stdout, "1 entry corrected\n");
  assert.equal(run({ word: "fold" }, "correct").status, 1, "a word not held is refused");
  assert.deepEqual(
    held().map((entry) => ("word" in entry ? entry.word : entry.noAmountIngredientKey)),
    ["simmer", "reduce the sauce", "oil"],
  );
});
