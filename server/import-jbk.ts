import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Ingredient, type RecipeDocument, schemaVersion } from "./recipe.ts";
import { openStore } from "./store.ts";

type JbkRecipe = {
  d: number;
  n: string;
  en: string;
  c: string;
  sv?: string;
  b: 1 | 2 | 3;
  k: string;
  t: number;
  af?: 1;
  i: [key: string, quantity: number | null, unit: string, note?: string][];
  s: [text: string, inputs: (number | string)[], minutes?: number][];
  u: string[];
  tr?: string;
  tip?: string;
  x?: string;
  v: string;
};

type ShippedSet = {
  recipes: JbkRecipe[];
  ingredients: Record<string, [name: string, shelfName: string, shop: string, buyCode: 0 | 1 | 2]>;
  utensils: Record<string, [label: string, ownedByDefault: 0 | 1]>;
  airFryerNote: string;
};

const author = "Shota Horii";
const series = "100 Tesco Japanese Recipe";
const batchRatings = { 3: "batch hero", 2: "batch OK", 1: "cook fresh" } as const;
const equipmentKindByUtensilKey: Record<string, string> = {
  pan: "frying-pan",
  pot: "pot",
  smallpot: "small-pot",
  deepfry: "fryer",
  airfryer: "air-fryer",
  microwave: "microwave",
};
const stapleByBuyCode = { 0: false, 1: true, 2: true } as const;
const unitsByIngredientKey: Record<string, Ingredient["units"]> = {
  rice: {
    g: { label: "g cooked", boughtGrams: 1 / 2.2 },
    mlraw: { label: "ml raw", boughtGrams: 0.83 },
  },
};

function readShippedSet(checkoutPath: string): ShippedSet {
  const pagePath = join(checkoutPath, "dist", "batch-kitchen.html");
  const page = readFileSync(pagePath, "utf8");
  const dataJson = page.match(/const DATA = (.*);\nconst \{ R, ING, UT \} = DATA;/)?.[1];
  const airFryerNoteJson = page.match(/const AF_NOTE = (".*");/)?.[1];
  if (!dataJson || !airFryerNoteJson) throw new Error(`No shipped set in ${pagePath}`);
  const { R, ING, UT } = JSON.parse(dataJson);
  return { recipes: R, ingredients: ING, utensils: UT, airFryerNote: JSON.parse(airFryerNoteJson) };
}

const ingredientKey = (jbkKey: string) => jbkKey.replaceAll(" ", "-");

function keepTime(text: string) {
  const days = [...text.matchAll(/(\d+)(?:[–-]\d+)? days?\b/g)].map((match) => Number(match[1]));
  return days.length > 0 ? { days: Math.min(...days), note: text } : { note: text };
}

function recipeDocument(recipe: JbkRecipe, id: string, shippedSet: ShippedSet): RecipeDocument {
  const steps = recipe.s.map(([text, inputs, minutes], index) => ({
    id: `s${index}`,
    text,
    inputs: inputs.map((input) => (typeof input === "number" ? `i${input}` : input)),
    timer: minutes ? { minutes } : undefined,
  }));
  const servingsCount = recipe.sv?.match(/^(\d+)(?:[–-]\d+)?$/)?.[1];
  return {
    schemaVersion,
    id,
    source: {
      name: { romaji: recipe.n, english: recipe.en },
      reference: {
        author,
        series,
        day: recipe.d,
        video: `https://www.tiktok.com/@aisletotokyo/video/${recipe.v}`,
      },
      ingredients: recipe.i.map(([key, quantity, unit, note], index) => ({
        id: `i${index}`,
        ingredientKey: ingredientKey(key),
        quantity: quantity ?? undefined,
        unit: unit || undefined,
        note,
      })),
      steps,
      displayOrder: steps.map((step) => step.id),
    },
    additions: {
      category: recipe.c,
      batchRating: batchRatings[recipe.b],
      keepTime: keepTime(recipe.k),
      servings: servingsCount === undefined ? undefined : Number(servingsCount),
      handsOnMinutes: recipe.t,
      airFryerNote: recipe.af ? shippedSet.airFryerNote : undefined,
      traditionalVersion: recipe.tr,
      tip: recipe.tip,
      utensils: recipe.u
        .filter((key) => !Object.hasOwn(equipmentKindByUtensilKey, key))
        .map((key) => shippedSet.utensils[key])
        .map(([label]) => label),
      adaptation: recipe.x && `${recipe.x} Keeps the no-shellfish rule.`,
    },
  };
}

const [checkoutPath] = process.argv.slice(2);
const liveStorePath = process.env.EVEY_LIVE_STORE_PATH;
if (!checkoutPath || !liveStorePath) {
  console.error("Usage: EVEY_LIVE_STORE_PATH=<live store> npm run import:jbk -- <jbk path>");
  process.exit(1);
}

const shippedSet = readShippedSet(checkoutPath);
const store = openStore(liveStorePath);
for (const [key, [name, shelfName, shop, buyCode]] of Object.entries(shippedSet.ingredients)) {
  store.putIngredient({
    key: ingredientKey(key),
    name,
    units: unitsByIngredientKey[key],
    owner: { shelfName, shop, staple: stapleByBuyCode[buyCode] },
  });
}
const idsByDay = new Map(
  store
    .recipes()
    .filter((recipe) => recipe.source.reference.series === series)
    .map((recipe) => [recipe.source.reference.day, recipe.id]),
);
const rejections: string[] = [];
for (const recipe of shippedSet.recipes) {
  const id = idsByDay.get(recipe.d) ?? randomBytes(6).toString("hex");
  const broken = store.importRecipe(recipeDocument(recipe, id, shippedSet));
  if (broken.length > 0) rejections.push(`${id} (day ${recipe.d}): ${broken.join(", ")}`);
}
store.close();
console.log(
  `${shippedSet.recipes.length - rejections.length} imported, ${rejections.length} rejected`,
);
for (const rejection of rejections) console.log(rejection);
