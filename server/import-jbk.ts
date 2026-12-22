import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  equipmentKinds,
  type Ingredient,
  type RecipeDocument,
  type Step,
  schemaVersion,
} from "./recipe.ts";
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
  p?: number;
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
const roundGramsByKind: Record<string, number> = { "frying-pan": 500, fryer: 300 };
const stepKeywords = {
  offTheHeat: /^(serve|plate|top|garnish|over (warm )?rice)\b|\b(fridge|chill(ed|ing)?\b)/,
  fryer: /\b(deep|fr(y|ied)\b)|\d{3} ?°/,
  notFryer: /\b(stir|pan|shallow)-fry/,
  pan: /\b(fr(y|ied)\b|saut|brown|sear|glaz|toast|grill|scrambl|crisp|melt)|\bpan\b/,
  pot: /\b(boil(?!ing water)|simmer|blanch|poach|steam|bring to)|\bpot\b|into boiling|alcohol/,
  continuation: /\b(add|return|reduce|cook|until|heat|low|medium|high|cover)/,
  frying: /\b(fr(y|ied)\b|saut|brown|sear|glaz|toast|grill|scrambl|crisp|roll|flip)/,
  simmering: /\b(simmer|boil|steam|cover|uncover)/,
};
const chainKinds = ["frying-pan", "pot", "small-pot"];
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

function heldInput(step: Step, earlier: Step[]) {
  return earlier.find(
    (input) => step.inputs.includes(input.id) && chainKinds.includes(input.equipment?.[0] ?? ""),
  );
}

function stepEquipment(step: Step, jbkUtensils: string[], earlier: Step[]) {
  const lowercase = step.text.toLowerCase();
  const hasPan = jbkUtensils.includes("pan");
  const hasPot = jbkUtensils.includes("pot") || jbkUtensils.includes("smallpot");
  const potKind =
    jbkUtensils.includes("smallpot") &&
    (!jbkUtensils.includes("pot") || lowercase.includes("alcohol"))
      ? "small-pot"
      : "pot";
  if (stepKeywords.offTheHeat.test(lowercase)) return undefined;
  if (lowercase.includes("microwave")) return ["microwave"];
  if (
    jbkUtensils.includes("deepfry") &&
    stepKeywords.fryer.test(lowercase) &&
    !stepKeywords.notFryer.test(lowercase)
  ) {
    return ["fryer"];
  }
  if (stepKeywords.pan.test(lowercase)) return [hasPan || !hasPot ? "frying-pan" : potKind];
  if (stepKeywords.pot.test(lowercase)) return [hasPot || !hasPan ? potKind : "frying-pan"];
  if (stepKeywords.continuation.test(lowercase)) return heldInput(step, earlier)?.equipment;
  return undefined;
}

function inferredSteps(recipe: JbkRecipe): Step[] {
  const foodGrams = new Map<string, number>();
  const steps: Step[] = [];
  for (const [index, [text, jbkInputs, minutes]] of recipe.s.entries()) {
    const step: Step = {
      id: `s${index}`,
      text,
      inputs: jbkInputs.map((input) => (typeof input === "number" ? `i${input}` : input)),
    };
    foodGrams.set(
      step.id,
      jbkInputs.reduce<number>((grams, input) => {
        if (typeof input === "string") return grams + (foodGrams.get(input) ?? 0);
        const [, quantity, unit] = recipe.i[input];
        return grams + (unit === "g" && quantity ? quantity : 0);
      }, 0),
    );
    step.equipment = stepEquipment(step, recipe.u, steps);
    if (minutes) step.timer = { minutes };
    steps.push(step);
  }
  for (const step of steps) {
    const consumer = steps.find((later) => later.inputs.includes(step.id));
    const held = heldInput(step, steps);
    if (!step.equipment && held && consumer?.equipment?.[0] === held.equipment?.[0]) {
      step.equipment = held.equipment;
    }
  }
  for (const step of steps) {
    const lowercase = step.text.toLowerCase();
    const kind = step.equipment?.[0] ?? "";
    const frying =
      stepKeywords.frying.test(lowercase) &&
      !stepKeywords.simmering.test(lowercase) &&
      equipmentKinds[kind]?.onBurner;
    if (step.timer) step.timer.attention = frying ? "hands-on" : "walk-away";
    const grams = foodGrams.get(step.id) ?? 0;
    if (frying && roundGramsByKind[kind] && grams > 0) {
      step.roundCapacity = Math.max(1, Math.floor(roundGramsByKind[kind] / grams));
    }
  }
  return steps;
}

function recipeDocument(recipe: JbkRecipe, id: string, shippedSet: ShippedSet): RecipeDocument {
  const steps = inferredSteps(recipe);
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
    owner: store.ingredient(ingredientKey(key))?.owner ?? {
      shelfName,
      ...(shop !== "-" && { shop }),
      staple: stapleByBuyCode[buyCode],
    },
  });
}
const idsByDay = new Map(
  store
    .recipes()
    .filter((recipe) => recipe.source.reference.series === series)
    .map((recipe) => [recipe.source.reference.day, recipe.id]),
);
const rejections: string[] = [];
const passiveMinuteFlags: string[] = [];
for (const recipe of shippedSet.recipes) {
  const id = idsByDay.get(recipe.d) ?? randomBytes(6).toString("hex");
  const document = recipeDocument(recipe, id, shippedSet);
  const broken = store.importRecipe(document);
  if (broken.length > 0) rejections.push(`${id} (day ${recipe.d}): ${broken.join(", ")}`);
  const walkAwayMinutes = document.source.steps
    .filter((step) => step.timer?.attention === "walk-away")
    .reduce((total, step) => total + (step.timer?.minutes ?? 0), 0);
  if (recipe.p !== undefined && recipe.p !== walkAwayMinutes) {
    passiveMinuteFlags.push(`${id} (day ${recipe.d}): passive minutes disagree with timers`);
  }
}
store.close();
console.log(
  `${shippedSet.recipes.length - rejections.length} imported, ${rejections.length} rejected`,
);
for (const line of [...rejections, ...passiveMinuteFlags]) console.log(line);
