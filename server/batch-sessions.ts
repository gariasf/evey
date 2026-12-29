// How well the conductor does on batch sessions drawn from the corpus: a report of totals, cooked at
// a pace and with step times that its estimates don't know.
import {
  type BatchSession,
  conduct,
  type Dish,
  isWalkAway,
  type Press,
  reasonToStayOut,
  runsAfterSession,
  untimedStepMinutes,
} from "./conductor.ts";
import type { RecipeDocument, Step } from "./recipe.ts";
import { type Random, randomFrom, wholeBetween } from "./seeded-random.ts";
import { openLiveOrFixtureStore, type Store } from "./store.ts";

const minuteMs = 60_000;
const sessionCount = 1000;
const fewestDishes = 3;
const mostDishes = 5;
const fastestPace = 0.8;
const slowestPace = 1.6;
const stepNoiseSpread = 0.3;

type Counts = BatchSession["counts"];
// One of each equipment kind, as a kind with no count is one.
const kitchens: Record<string, Counts> = {
  "4 burners": { burners: 4 },
  "1 burner": { burners: 1 },
};

// minutes is how long the step really takes: 0 for one that runs after the session.
type DrawnStep = { recipeId: string; step: Step; parent?: DrawnStep; minutes: number };
type DrawnSession = { dishes: Dish[]; steps: DrawnStep[] };
// Minutes from the session's start, a wait included in its step.
type Cooked = Map<DrawnStep, { startsAtMinutes: number; endsAtMinutes: number }>;
type CookSession = (session: DrawnSession, counts: Counts) => Cooked;

function normalFrom(random: Random): number {
  return Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
}

function drawSteps(dish: Dish, pace: number, random: Random): DrawnStep[] {
  const { id: recipeId, source } = dish.recipe;
  const drawn = source.steps.map((step): DrawnStep => {
    const noise = Math.exp(stepNoiseSpread * normalFrom(random));
    const minutes = step.timer?.minutes ?? untimedStepMinutes(dish) * pace * noise;
    return { recipeId, step, minutes };
  });
  for (const drawnStep of drawn) {
    drawnStep.parent = drawn.find(({ step }) => step.inputs.includes(drawnStep.step.id));
    if (runsAfterSession(drawnStep)) drawnStep.minutes = 0;
  }
  return drawn;
}

function drawSession(recipes: RecipeDocument[], random: Random): DrawnSession {
  const left = [...recipes];
  const dishCount = Math.min(left.length, wholeBetween(random, fewestDishes, mostDishes));
  const dishes = Array.from({ length: dishCount }, () => {
    const [recipe] = left.splice(wholeBetween(random, 0, left.length - 1), 1);
    return { recipe, multiplier: 1 };
  });
  const pace = fastestPace + random() * (slowestPace - fastestPace);
  return { dishes, steps: dishes.flatMap((dish) => drawSteps(dish, pace, random)) };
}

function cookWithConductor({ dishes, steps }: DrawnSession, counts: Counts): Cooked {
  const presses: Press[] = [];
  const cooked: Cooked = new Map();
  let momentMs = 0;
  for (;;) {
    const { now } = conduct({ dishes, presses, counts }, new Date(momentMs));
    const drawnStep = steps.find(
      ({ recipeId, step }) => recipeId === now?.recipeId && step.id === now.stepId,
    );
    if (now === undefined || drawnStep === undefined) return cooked;
    const startsAtMs = Math.max(momentMs, now.follows?.endsAt.getTime() ?? 0);
    const endsAtMs = startsAtMs + Math.round(drawnStep.minutes * minuteMs);
    momentMs = isWalkAway(drawnStep) ? startsAtMs : endsAtMs;
    presses.push({ recipeId: now.recipeId, stepId: now.stepId, at: new Date(momentMs) });
    cooked.set(drawnStep, {
      startsAtMinutes: startsAtMs / minuteMs,
      endsAtMinutes: endsAtMs / minuteMs,
    });
  }
}

function minutesToDishEnd({ minutes, parent }: DrawnStep): number {
  return minutes + (parent ? minutesToDishEnd(parent) : 0);
}

function minutesOverLowerBound({ steps }: DrawnSession, cooked: Cooked): number {
  const cookMinutes = steps
    .filter((drawnStep) => !isWalkAway(drawnStep))
    .reduce((sum, { minutes }) => sum + minutes, 0);
  const lowerBoundMinutes = Math.max(cookMinutes, ...steps.map(minutesToDishEnd));
  const endsAtMinutes = Math.max(...[...cooked.values()].map((step) => step.endsAtMinutes));
  return Math.max(0, endsAtMinutes - lowerBoundMinutes);
}

// The longest that food sits in any equipment, from the end of its range to its next step.
function minutesPastWait({ steps }: DrawnSession, cooked: Cooked): number {
  const pastWaitMinutes = steps.flatMap((drawnStep) => {
    const { timer, equipment, inputs } = drawnStep.step;
    const next = drawnStep.parent && cooked.get(drawnStep.parent);
    const wait = cooked.get(drawnStep);
    const holdsFood = inputs.length > 0 && Boolean(equipment?.length);
    if (!timer || !holdsFood || !isWalkAway(drawnStep) || !next || !wait) return [];
    return (
      next.startsAtMinutes -
      wait.endsAtMinutes -
      ((timer.upToMinutes ?? timer.minutes) - timer.minutes)
    );
  });
  return Math.max(0, ...pastWaitMinutes);
}

function medianAndP90(values: number[]): string {
  const ascending = values.toSorted((first, second) => first - second);
  return [0.5, 0.9]
    .map((share) => ascending[Math.floor(share * ascending.length)].toFixed(1))
    .join(" / ");
}

export function batchSessionsReport(
  store: Pick<Store, "recipes">,
  seed = 1,
  cookSession: CookSession = cookWithConductor,
): string {
  const recipes = store.recipes();
  const joining = recipes.filter((recipe) => reasonToStayOut(recipe) === undefined);
  const joiningLabel = `${joining.length} of ${recipes.length} recipes`;
  if (joining.length < fewestDishes) {
    return `${joiningLabel} can join, too few for a session of ${fewestDishes} dishes`;
  }
  const random = randomFrom(seed);
  const sessions = Array.from({ length: sessionCount }, () => drawSession(joining, random));
  const cookedPerKitchen = Object.values(kitchens).map((counts) =>
    sessions.map((session) => ({ session, cooked: cookSession(session, counts) })),
  );
  const row = (label: string, columns: string[]) =>
    [label.padEnd(25), ...columns.map((column) => column.padEnd(11))].join("  ").trimEnd();
  const figures = (label: string, minutesOf: (session: DrawnSession, cooked: Cooked) => number) =>
    row(
      label,
      cookedPerKitchen.map((inKitchen) =>
        medianAndP90(inKitchen.map(({ session, cooked }) => minutesOf(session, cooked))),
      ),
    );
  return [
    `${sessionCount} sessions of ${fewestDishes} to ${mostDishes} dishes, from the ${joiningLabel} that can join`,
    row("minutes, median / p90", Object.keys(kitchens)),
    figures("over the lower bound", minutesOverLowerBound),
    figures("food past its wait", minutesPastWait),
  ].join("\n");
}

if (import.meta.main) {
  const store = openLiveOrFixtureStore(process.env.EVEY_LIVE_STORE_PATH);
  console.log(batchSessionsReport(store, Number(process.argv[2] ?? 1)));
  store.close();
}
