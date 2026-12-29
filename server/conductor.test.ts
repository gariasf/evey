import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type BatchSession,
  conduct,
  type Dish,
  type Press,
  sessionLength,
  type Turn,
} from "./conductor.ts";
import { equipmentKinds, type RecipeDocument, type Step } from "./recipe.ts";
import { type Random, randomFrom, wholeBetween } from "./seeded-random.ts";

const startMs = Date.parse("2026-12-06T10:00:00.000Z");
const at = (minutes: number) => new Date(startMs + minutes * 60_000);

const kitchen = { burners: 4 };

type StepSketch = Partial<Omit<Step, "id">>;
type DishSketch = RecipeDocument["additions"] & { multiplier?: number };

function dish(
  id: string,
  sketches: Record<string, StepSketch>,
  { multiplier = 1, ...additions }: DishSketch = {},
): Dish {
  const steps = Object.entries(sketches).map(([stepId, sketch]) => ({
    id: stepId,
    text: stepId,
    inputs: [],
    ...sketch,
  }));
  const recipe: RecipeDocument = {
    schemaVersion: 2,
    id,
    source: {
      name: { romaji: id, english: id },
      reference: { author: "Fixture Cook" },
      ingredients: [],
      steps,
      displayOrder: steps.map((step) => step.id),
    },
    additions,
  };
  return { recipe, multiplier };
}

const walkAway = (minutes: number, upToMinutes?: number) =>
  ({ minutes, upToMinutes, attention: "walk-away" }) as const;
const handsOn = (minutes: number) => ({ minutes, attention: "hands-on" }) as const;

// "rice rinse" pressed at 2 minutes is ["rice rinse", 2].
const pressed = (...presses: [string, number][]): Press[] =>
  presses.map(([named, minutes]) => {
    const [recipeId, stepId] = named.split(" ");
    return { recipeId, stepId, at: at(minutes) };
  });

function nowAt(session: BatchSession, minutes: number): string | undefined {
  const { now } = conduct(session, at(minutes));
  return now && `${now.recipeId} ${now.stepId}`;
}

const rice = () =>
  dish("rice", {
    rinse: { timer: handsOn(2) },
    cook: { inputs: ["rinse"], equipment: ["rice-cooker"], timer: walkAway(40) },
    fluff: { inputs: ["cook"], timer: handsOn(1) },
  });
const salad = () =>
  dish("salad", {
    slice: { timer: handsOn(5) },
    dress: { inputs: ["slice"], timer: handsOn(5) },
    toss: { inputs: ["dress"], timer: handsOn(5) },
  });

test("the dish with the longest way to go starts, its waits and rounds included, whichever was planned first", () => {
  const firstBeside = (other: Dish) =>
    nowAt({ dishes: [salad(), other], presses: [], counts: kitchen }, 0);
  assert.equal(firstBeside(rice()), "rice rinse");
  const marinated = dish("marinated", {
    rub: { timer: handsOn(2) },
    marinate: { inputs: ["rub"], timer: walkAway(45) },
    slice: { inputs: ["marinate"], timer: handsOn(1) },
  });
  assert.equal(firstBeside(marinated), "marinated rub");
  const pancakes = (multiplier: number) =>
    dish("pancakes", { fry: { timer: handsOn(8), roundCapacity: 1 } }, { multiplier });
  assert.equal(firstBeside(pancakes(1)), "salad slice");
  assert.equal(firstBeside(pancakes(2)), "pancakes fry");
});

test("the cook stays with the dish in hand unless another has clearly longer to go", () => {
  const twoSalads = (extraMinutes: number) => {
    const longer = dish("longer", { chop: { timer: handsOn(10 + extraMinutes) } });
    const presses = pressed(["salad slice", 5]);
    return { dishes: [longer, salad()], presses, counts: kitchen };
  };
  assert.equal(nowAt(twoSalads(2), 5), "salad dress");
  assert.equal(nowAt(twoSalads(8), 5), "longer chop");
});

test("a waiting dish is named with its minutes, and comes back at the first press after them", () => {
  const presses = pressed(["rice rinse", 2], ["rice cook", 3]);
  const session = { dishes: [rice(), salad()], presses, counts: kitchen };
  const waiting = conduct(session, at(3)).waiting;
  assert.deepEqual(waiting, [
    { recipeId: "rice", stepId: "cook", timer: walkAway(40), endsAt: at(43) },
  ]);
  assert.equal(nowAt(session, 3), "salad slice");
  session.presses.push(...pressed(["salad slice", 42]));
  assert.equal(nowAt(session, 42), "salad dress");
  session.presses.push(...pressed(["salad dress", 43]));
  assert.equal(nowAt(session, 43), "rice fluff");
  assert.deepEqual(conduct(session, at(43)).waiting, []);
});

test("a timer that doesn't say whether the cook stays is a wait", () => {
  const pickle = dish("pickle", { press: { timer: { minutes: 10 } } });
  const session = { dishes: [pickle], presses: pressed(["pickle press", 1]), counts: kitchen };
  assert.deepEqual(conduct(session, at(1)).waiting[0]?.endsAt, at(11));
});

test("food left in a pot comes back before the pot is used again, though its next step doesn't name it", () => {
  const pasta = dish("pasta", {
    boil: { equipment: ["pot"], timer: walkAway(10) },
    drain: { inputs: ["boil"], timer: handsOn(1) },
  });
  const presses = pressed(["pasta boil", 0]);
  const session = { dishes: [soup(), pasta], presses, counts: kitchen };
  assert.equal(nowAt(session, 10), "pasta drain");
});

const stew = () =>
  dish("stew", {
    brown: { equipment: ["pot"], timer: handsOn(5) },
    simmer: { inputs: ["brown"], equipment: ["pot"], timer: walkAway(20, 30) },
    season: { inputs: ["simmer"], equipment: ["pot"], timer: handsOn(2) },
  });
const soup = () =>
  dish("soup", {
    boil: { equipment: ["pot"], timer: handsOn(30) },
    serve: { inputs: ["boil"], timer: handsOn(1) },
  });

test("food waiting in a pot comes back from the low end of its range, before a longer dish goes on", () => {
  const roast = dish("roast", {
    chop: { timer: handsOn(16) },
    slice: { inputs: ["chop"], timer: handsOn(40) },
  });
  const presses = pressed(["stew brown", 5], ["stew simmer", 5], ["roast chop", 21]);
  const session = { dishes: [stew(), roast], presses, counts: kitchen };
  assert.equal(nowAt(session, 21), "roast slice");
  assert.equal(nowAt(session, 25), "stew season");
  assert.deepEqual(conduct(session, at(25)).now?.follows, {
    recipeId: "stew",
    stepId: "simmer",
    timer: walkAway(20, 30),
    endsAt: at(25),
  });
});

test("a pot is held from the first of its steps to the last, unless there is another", () => {
  const broth = dish("broth", {
    heat: { equipment: ["pot"], timer: handsOn(15) },
    strain: { inputs: ["heat"], timer: handsOn(10) },
  });
  const presses = pressed(["stew brown", 5], ["stew simmer", 5]);
  const session = { dishes: [stew(), broth, salad()], presses, counts: kitchen };
  assert.equal(nowAt(session, 5), "salad slice");
  assert.equal(nowAt({ ...session, counts: { burners: 4, pot: 2 } }, 5), "broth heat");
  assert.equal(nowAt({ ...session, counts: { burners: 1, pot: 2 } }, 5), "salad slice");
});

test("when only waiting is left, the step after the soonest wait comes, whichever dish the wait is for", () => {
  const presses = pressed(["stew brown", 5], ["stew simmer", 5]);
  const { now } = conduct({ dishes: [stew(), soup()], presses, counts: kitchen }, at(6));
  assert.deepEqual([now?.stepId, now?.follows?.endsAt], ["season", at(25)]);
  const bake = (id: string) => dish(id, { bake: { equipment: ["oven"], timer: walkAway(30) } });
  const second = conduct(
    { dishes: [bake("pie"), bake("tart")], presses: pressed(["pie bake", 1]), counts: kitchen },
    at(1),
  ).now;
  assert.deepEqual([second?.recipeId, second?.follows?.recipeId], ["tart", "pie"]);
  assert.deepEqual(second?.follows?.endsAt, at(31));
});

test("food goes on a burner only once all its pan needs up to its first wait is ready", () => {
  const fried = dish("fried", {
    sear: { equipment: ["frying-pan"], timer: handsOn(30) },
    grate: { timer: handsOn(3) },
    glaze: { inputs: ["sear", "grate"], equipment: ["frying-pan"], timer: walkAway(10) },
    chop: { timer: handsOn(3) },
    finish: { inputs: ["glaze", "chop"], equipment: ["frying-pan"], timer: handsOn(2) },
    slice: { timer: handsOn(3) },
    toss: { inputs: ["finish", "slice"], equipment: ["frying-pan"], timer: handsOn(2) },
  });
  const session = { dishes: [fried], presses: pressed(), counts: kitchen };
  assert.equal(nowAt(session, 0), "fried grate");
  session.presses.push(...pressed(["fried grate", 3]));
  assert.equal(nowAt(session, 3), "fried sear");
  session.presses.push(...pressed(["fried sear", 33], ["fried glaze", 33], ["fried chop", 43]));
  assert.equal(nowAt(session, 43), "fried finish");
});

test("while food waits in its pan, work that ends before the wait comes first, and in its last 3 minutes nothing longer", () => {
  const long = dish("long", { knead: { timer: handsOn(25) } });
  const short = dish("short", { mix: { timer: handsOn(8) } });
  const presses = pressed(["stew brown", 5], ["stew simmer", 5]);
  const session = { dishes: [stew(), long, short], presses, counts: kitchen };
  assert.equal(nowAt(session, 5), "short mix");
  assert.equal(nowAt(session, 20), "long knead");
  const { now } = conduct(session, at(22));
  assert.deepEqual([now?.stepId, now?.follows?.endsAt], ["season", at(25)]);
  const unchopped = dish("stew", {
    chop: { timer: handsOn(10) },
    brown: { equipment: ["pot"], timer: handsOn(5) },
    simmer: { inputs: ["brown"], equipment: ["pot"], timer: walkAway(20) },
    season: { inputs: ["simmer", "chop"], equipment: ["pot"], timer: handsOn(2) },
  });
  const marinating = dish("stew", {
    marinate: { timer: walkAway(60) },
    simmer: { equipment: ["pot"], timer: walkAway(20) },
    season: { inputs: ["simmer", "marinate"], equipment: ["pot"], timer: handsOn(2) },
  });
  const marinated = pressed(["stew marinate", 5], ["stew simmer", 5]);
  const beside = { dishes: [marinating, long], presses: marinated, counts: kitchen };
  assert.equal(conduct(beside, at(22)).now?.follows, undefined);
  const prepLeft = conduct({ ...session, dishes: [unchopped, long] }, at(22)).now;
  assert.deepEqual([prepLeft?.stepId, prepLeft?.follows], ["chop", undefined]);
});

test("a kind at 0 counts as one, and so do burners", () => {
  const cooked = (counts: BatchSession["counts"]) => {
    const session = { dishes: [stew(), soup()], presses: pressed(), counts };
    assert.equal(nowAt(session, 0), "soup boil");
    session.presses.push(...pressed(["soup boil", 30]));
    assert.equal(nowAt(session, 30), "stew brown");
  };
  cooked({ burners: 0, pot: 0 });
  cooked({ burners: 1, pot: 1 });
});

test("an owned air fryer stands in for a fryer at 0 where the recipe has an air-fryer note", () => {
  const sauce = dish("sauce", { simmer: { equipment: ["pot"], timer: walkAway(60) } });
  const waitsForTheBurner = (counts: BatchSession["counts"], airFryerNote?: string) => {
    const fry = { equipment: ["fryer"], timer: handsOn(9) };
    const fritters = dish("fritters", { fry }, { airFryerNote });
    const presses = pressed(["sauce simmer", 0]);
    const { now } = conduct({ dishes: [sauce, fritters], presses, counts }, at(1));
    assert.equal(now?.stepId, "fry");
    return now.follows !== undefined;
  };
  const note = "180 °C for 9 minutes";
  assert.equal(waitsForTheBurner({ burners: 1, fryer: 0, "air-fryer": 1 }, note), false);
  assert.equal(waitsForTheBurner({ burners: 1, fryer: 0, "air-fryer": 1 }), true);
  assert.equal(waitsForTheBurner({ burners: 1, fryer: 0, "air-fryer": 0 }, note), true);
  assert.equal(waitsForTheBurner({ burners: 1, fryer: 1, "air-fryer": 1 }, note), true);
});

test("a walk-away last step finishes its dish at its Next, and holds its equipment until its minutes are over", () => {
  const pie = dish("pie", { bake: { equipment: ["oven"], timer: walkAway(30) } });
  const tart = dish("tart", { bake: { equipment: ["oven"], timer: walkAway(10) } });
  const presses = pressed(["pie bake", 1]);
  const alone = conduct({ dishes: [pie], presses, counts: kitchen }, at(1));
  assert.equal(alone.now, undefined);
  assert.deepEqual(
    alone.waiting.map(({ recipeId, timer }) => [recipeId, timer.minutes]),
    [["pie", 30]],
  );
  const beside = { dishes: [pie, tart, salad()], presses, counts: kitchen };
  assert.equal(nowAt(beside, 1), "salad slice");
  assert.equal(nowAt({ ...beside, dishes: [pie, tart] }, 31), "tart bake");
  const { now, waiting } = conduct({ ...beside, dishes: [pie, tart] }, at(31));
  assert.deepEqual([now?.follows, waiting], [undefined, []]);
});

test("a walk-away step in rounds waits after each round, and each round is a Next of its own", () => {
  const buns = dish(
    "buns",
    {
      steam: { equipment: ["pot"], timer: walkAway(12), roundCapacity: 1 },
      serve: { inputs: ["steam"], timer: handsOn(1) },
    },
    { multiplier: 2 },
  );
  const session = { dishes: [buns, salad()], presses: pressed(["buns steam", 0]), counts: kitchen };
  assert.equal(nowAt(session, 0), "salad slice");
  const { now } = conduct(session, at(12));
  assert.deepEqual([now?.stepId, now?.round, now?.follows?.endsAt], ["steam", 2, at(12)]);
  session.presses.push(...pressed(["buns steam", 13]));
  assert.equal(nowAt(session, 13), "salad slice");
  session.dishes.pop();
  assert.equal(nowAt(session, 25), "buns serve");
});

test("the last minutes of a round's wait are kept free for its next round, whatever later steps still need", () => {
  const buns = dish(
    "buns",
    {
      steam: { equipment: ["pot"], timer: walkAway(10), roundCapacity: 1 },
      mix: { timer: handsOn(12) },
      glaze: { inputs: ["steam", "mix"], equipment: ["pot"], timer: walkAway(5) },
    },
    { multiplier: 2 },
  );
  const steamed = pressed(["buns steam", 0]);
  const { now } = conduct({ dishes: [buns], presses: steamed, counts: kitchen }, at(8));
  assert.deepEqual([now?.stepId, now?.round, now?.follows?.endsAt], ["steam", 2, at(10)]);
});

test("Next on the step after a wait ends that wait, however early", () => {
  const presses = pressed(["stew brown", 5], ["stew simmer", 5], ["stew season", 10]);
  const session = { dishes: [stew(), soup()], presses, counts: kitchen };
  assert.deepEqual(conduct(session, at(10)).waiting, []);
  assert.equal(nowAt(session, 10), "soup boil");
});

test("the next two steps are the ones an average cook would be given", () => {
  const { now, upcoming } = conduct(
    { dishes: [rice(), salad()], presses: [], counts: kitchen },
    at(0),
  );
  const named = (turn?: Turn) => `${turn?.recipeId} ${turn?.stepId}`;
  assert.deepEqual([now, ...upcoming].map(named), ["rice rinse", "rice cook", "salad slice"]);
});

test("given the current step, the next two steps are those after that one, whichever would be chosen now", () => {
  const session = {
    dishes: [rice(), salad()],
    presses: pressed(["rice rinse", 0]),
    counts: kitchen,
  };
  const stepsAt = (current?: { recipeId: string; stepId: string }) => {
    const { now, upcoming } = conduct(session, at(0), current);
    return [now, ...upcoming].map((turn) => `${turn?.recipeId} ${turn?.stepId}`);
  };
  assert.deepEqual(stepsAt(), ["rice cook", "salad slice", "salad dress"]);
  const slice = { recipeId: "salad", stepId: "slice" };
  assert.deepEqual(stepsAt(slice), ["salad slice", "rice cook", "salad dress"]);
});

test("a step in rounds is one of the next two steps once, and not one while its own round is on", () => {
  const cutlets = dish(
    "cutlets",
    {
      bread: { timer: handsOn(5) },
      fry: { inputs: ["bread"], equipment: ["frying-pan"], timer: handsOn(3), roundCapacity: 1 },
      drain: { inputs: ["fry"], timer: handsOn(1) },
      serve: { inputs: ["drain"], timer: handsOn(1) },
    },
    { multiplier: 3 },
  );
  const upcomingAfter = (...presses: [string, number][]) =>
    conduct(
      { dishes: [cutlets], presses: pressed(...presses), counts: kitchen },
      at(10),
    ).upcoming.map(({ stepId }) => stepId);
  assert.deepEqual(upcomingAfter(), ["fry", "drain"]);
  assert.deepEqual(upcomingAfter(["cutlets bread", 5]), ["drain", "serve"]);
});

test("the session's length is its estimates cooked to the end, and more at a higher multiplier", () => {
  const curry = (multiplier: number) =>
    dish(
      "curry",
      {
        cut: {},
        brown: { inputs: ["cut"], equipment: ["pot"], timer: handsOn(8), roundCapacity: 1 },
        simmer: { inputs: ["brown"], equipment: ["pot"], timer: walkAway(20, 25) },
        serve: { inputs: ["simmer"] },
      },
      { multiplier, handsOnMinutes: 28 },
    );
  const lengthOf = (...dishes: Dish[]) => sessionLength({ dishes, counts: kitchen });
  assert.deepEqual(lengthOf(curry(1)), { minutes: 48, handsOnMinutes: 28 });
  assert.deepEqual(lengthOf(curry(2)), { minutes: 66, handsOnMinutes: 46 });
  assert.deepEqual(lengthOf(curry(1), salad()), { minutes: 48, handsOnMinutes: 43 });
  const inRounds = dish(
    "rounds",
    { shape: { roundCapacity: 1 } },
    { multiplier: 3, handsOnMinutes: 9 },
  );
  assert.equal(lengthOf(inRounds).minutes, 18);
  const cooled = (minutes: number, equipment: string[]) =>
    dish("cooled", {
      mix: { timer: handsOn(5) },
      cool: { inputs: ["mix"], equipment, timer: walkAway(minutes) },
    });
  assert.equal(lengthOf(cooled(20, [])).minutes, 25);
  assert.equal(lengthOf(cooled(60, ["oven"])).minutes, 65);
  assert.equal(lengthOf(cooled(60, [])).minutes, 5);
});

test("no step starts that would leave two dishes each holding what the other needs", () => {
  const first = dish("first", {
    toast: { equipment: ["oven"], timer: walkAway(1) },
    marinate: { timer: walkAway(15) },
    melt: { inputs: ["marinate"], equipment: ["microwave"], timer: walkAway(3) },
    bake: { inputs: ["toast", "melt"], equipment: ["oven"], timer: walkAway(10) },
  });
  const second = dish("second", {
    thaw: { equipment: ["microwave"], timer: walkAway(9) },
    crisp: { equipment: ["oven"], timer: walkAway(3) },
    warm: { inputs: ["thaw", "crisp"], equipment: ["microwave"], timer: walkAway(9) },
  });
  const presses = pressed(["first toast", 0], ["first marinate", 0]);
  const session = { dishes: [first, second], presses, counts: kitchen };
  const { now } = conduct(session, at(2));
  assert.deepEqual([now?.stepId, now?.follows?.stepId], ["melt", "marinate"]);
  assert.equal(nowAt({ ...session, counts: { ...kitchen, microwave: 2 } }, 2), "second thaw");
});

test("an hour's simmer starts before another pan's steps that its dish needs only after it", () => {
  const braise = dish("braise", {
    sear: { equipment: ["frying-pan"], timer: handsOn(5) },
    glaze: { inputs: ["sear"], equipment: ["frying-pan"], timer: handsOn(5) },
    simmer: { equipment: ["pot"], timer: walkAway(60) },
    finish: { inputs: ["simmer", "glaze"], equipment: ["pot"], timer: handsOn(5) },
  });
  assert.equal(nowAt({ dishes: [braise], presses: [], counts: kitchen }, 0), "braise simmer");
});

test("a dish whose steps need more pans at once than there are still finishes", () => {
  const both = dish("both", {
    boil: { equipment: ["pot"], timer: handsOn(5) },
    fry: { equipment: ["frying-pan"], timer: handsOn(5) },
    toss: { inputs: ["boil", "fry"], equipment: ["pot", "frying-pan"], timer: handsOn(5) },
  });
  assert.equal(sessionLength({ dishes: [both], counts: { burners: 1 } }).minutes, 15);
});

test("counts lowered during a session never leave the cook without a step", () => {
  const presses = pressed(["stew brown", 5], ["broth heat", 10], ["stew simmer", 10]);
  const broth = dish("broth", {
    heat: { equipment: ["pot"], timer: handsOn(5) },
    boil: { inputs: ["heat"], equipment: ["pot"], timer: handsOn(5) },
  });
  const session = { dishes: [stew(), broth], presses, counts: { burners: 4, pot: 1 } };
  assert.equal(nowAt(session, 30), "stew season");
});

const oneOf = <Item>(random: Random, items: Item[]) =>
  items[wholeBetween(random, 0, items.length - 1)];

const kinds = Object.keys(equipmentKinds);
const appliances = kinds.filter((kind) => !equipmentKinds[kind].onBurner);

function randomEquipment(random: Random, inputs: StepSketch[]): string[] {
  const kindsBefore = inputs.flatMap(({ equipment }) => equipment ?? []);
  if (kindsBefore.length > 0 && random() < 0.6) return [oneOf(random, kindsBefore)];
  if (random() < 0.4) return [];
  const kind = random() < 0.5 ? "frying-pan" : oneOf(random, kinds);
  // Only a step whose inputs hand on no equipment names two, so that one of each always cooks a dish.
  return kindsBefore.length === 0 && random() < 0.15 ? [kind, oneOf(random, appliances)] : [kind];
}

function randomDish(random: Random, id: string): Dish {
  const sketches: Record<string, StepSketch> = {};
  const unusedStepIds: string[] = [];
  const stepCount = wholeBetween(random, 1, 9);
  for (let index = 1; index <= stepCount; index += 1) {
    const inputCount = index === stepCount ? unusedStepIds.length : wholeBetween(random, 0, 2);
    const inputs = unusedStepIds.splice(0, inputCount);
    const minutes = wholeBetween(random, 1, 40);
    const timer = { minutes, attention: oneOf(random, ["walk-away", "hands-on"] as const) };
    sketches[`step${index}`] = {
      inputs,
      equipment: randomEquipment(
        random,
        inputs.map((input) => sketches[input]),
      ),
      timer: random() < 0.6 ? timer : undefined,
      roundCapacity: random() < 0.3 ? wholeBetween(random, 1, 2) : undefined,
    };
    unusedStepIds.splice(wholeBetween(random, 0, unusedStepIds.length), 0, `step${index}`);
  }
  return dish(id, sketches, {
    multiplier: wholeBetween(random, 1, 4),
    handsOnMinutes: wholeBetween(random, 5, 60),
    airFryerNote: random() < 0.5 ? "180 °C" : undefined,
  });
}

function randomSession(random: Random): BatchSession {
  const dishes = Array.from({ length: wholeBetween(random, 2, 5) }, (_, index) =>
    randomDish(random, `dish${index + 1}`),
  );
  const most = oneOf(random, [1, 1, 2]);
  const counts = Object.fromEntries(kinds.map((kind) => [kind, wholeBetween(random, 0, most)]));
  return { dishes, presses: [], counts: { ...counts, burners: oneOf(random, [0, 1, 1, 2, 4]) } };
}

type Cooked = { startsMs: number[]; endsMs: number[] };

// Cooks a session to its end and answers when each step's rounds started and ended, waits included.
function cookToTheEnd(session: BatchSession, random: Random): Map<string, Cooked> {
  const pace = 0.5 + random() * 1.5;
  const mostPresses = session.dishes.reduce(
    (sum, { recipe, multiplier }) => sum + recipe.source.steps.length * multiplier,
    0,
  );
  const cooked = new Map<string, Cooked>();
  let momentMs = startMs;
  for (let presses = 0; ; presses += 1) {
    const { now } = conduct(session, new Date(momentMs));
    if (now === undefined) return cooked;
    assert.ok(presses <= mostPresses, "the session never ends");
    const { recipeId, stepId, follows } = now;
    const { recipe } = session.dishes.find((other) => other.recipe.id === recipeId) as Dish;
    const { timer } = recipe.source.steps.find((other) => other.id === stepId) as Step;
    const startsMs = Math.max(momentMs, follows?.endsAt.getTime() ?? 0);
    const isWalkAway = timer?.attention === "walk-away";
    const minutes = timer && !isWalkAway ? timer.minutes : wholeBetween(random, 0, 15);
    momentMs = startsMs + Math.round(minutes * pace * 60_000);
    session.presses.push({ recipeId, stepId, at: new Date(momentMs) });
    const step = cooked.get(`${recipeId} ${stepId}`) ?? { startsMs: [], endsMs: [] };
    step.startsMs.push(startsMs);
    step.endsMs.push(momentMs + (isWalkAway ? timer.minutes * 60_000 : 0));
    cooked.set(`${recipeId} ${stepId}`, step);
  }
}

function assertCookedWithinTheKitchen(
  { dishes, counts }: BatchSession,
  cooked: Map<string, Cooked>,
) {
  const inUse: { names: string[]; fromMs: number; untilMs: number }[] = [];
  for (const { recipe, multiplier } of dishes) {
    const isStoodInFor =
      counts.fryer === 0 && counts["air-fryer"] > 0 && recipe.additions.airFryerNote !== undefined;
    const kindsOf = ({ equipment = [] }: Step) =>
      new Set(equipment.map((kind) => (kind === "fryer" && isStoodInFor ? "air-fryer" : kind)));
    const cookedStep = (stepId: string) => {
      const step = cooked.get(`${recipe.id} ${stepId}`);
      return step ?? assert.fail(`${recipe.id} ${stepId} never came`);
    };
    const { steps } = recipe.source;
    for (const step of steps) {
      const { startsMs, endsMs } = cookedStep(step.id);
      const named = `${recipe.id} ${step.id}`;
      assert.equal(
        startsMs.length,
        Math.ceil(multiplier / (step.roundCapacity ?? multiplier)),
        named,
      );
      for (const input of step.inputs) {
        assert.ok(startsMs[0] >= Math.max(...cookedStep(input).endsMs), `${named} before ${input}`);
      }
      for (const [round, endMs] of endsMs.slice(0, -1).entries()) {
        assert.ok(startsMs[round + 1] >= endMs, `${named} before its round ${round + 1} is over`);
      }
      const next = steps.find(({ inputs }) => inputs.includes(step.id));
      for (const kind of kindsOf(step)) {
        // Of two inputs in the same kind of pan, the first keeps its own for the next step.
        const isKept =
          next !== undefined &&
          kindsOf(next).has(kind) &&
          next.inputs.find((input) => namesKind(input, kind)) === step.id;
        inUse.push({
          names: equipmentKinds[kind].onBurner ? [kind, "burners"] : [kind],
          fromMs: startsMs[0],
          untilMs: isKept ? cookedStep(next.id).startsMs[0] : (endsMs.at(-1) as number),
        });
      }
    }
    function namesKind(stepId: string, kind: string) {
      return kindsOf(steps.find(({ id }) => id === stepId) as Step).has(kind);
    }
  }
  for (const { fromMs: momentMs } of inUse) {
    const names = inUse
      .filter(({ fromMs, untilMs }) => fromMs <= momentMs && momentMs < untilMs)
      .flatMap((use) => use.names);
    for (const name of new Set(names)) {
      const count = names.filter((other) => other === name).length;
      assert.ok(count <= (counts[name] || 1), `${count} ${name} in use of ${counts[name]}`);
    }
  }
}

const seedToRepeat = process.env.EVEY_CONDUCTOR_SEED;
const seeds = seedToRepeat
  ? [Number(seedToRepeat)]
  : Array.from({ length: 2000 }, (_, seed) => seed);

test("random sessions in random kitchens stay within the equipment, do every step in order and finish", () => {
  for (const seed of seeds) {
    const random = randomFrom(seed);
    const session = randomSession(random);
    try {
      assertCookedWithinTheKitchen(session, cookToTheEnd(session, random));
    } catch (error) {
      const { message } = error as Error;
      throw new Error(`seed ${seed}: ${message} (EVEY_CONDUCTOR_SEED=${seed} repeats it)`, {
        cause: error,
      });
    }
  }
});
