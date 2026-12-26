// PROTOTYPE (#296): every frame to judge, from fixture recipes. The orders and session times are worked out
// by hand: the conductor (#299) doesn't exist yet.
import { readFileSync } from "node:fs";
import type { RecipeDocument } from "../../server/recipe.ts";
import type { Frame } from "../../server/renderer.ts";
import { openLiveOrFixtureStore } from "../../server/store.ts";
import { type BatchStep, batchStart, batchStep, type Dish, homeWithBatch } from "./screens.ts";

export type JudgedFrame = {
  name: string;
  title: string[];
  screen: string;
  highlightedStop?: number;
};

const store = openLiveOrFixtureStore(undefined);
const tofu: RecipeDocument = JSON.parse(
  readFileSync(new URL("./fixture-simmered-tofu.json", import.meta.url), "utf8"),
);
const dish = (id: string, multiplier = 1): Dish => {
  const recipe = id === tofu.id ? tofu : store.recipe(id);
  if (recipe === undefined) throw new Error(`no fixture ${id}`);
  return { recipe, multiplier };
};
const rice = dish("fixture-plain-rice");
const curry = dish("fixture-chicken-vegetable-curry");
const pickle = dish("fixture-cucumber-pickle");
const doubleRice = dish("fixture-plain-rice", 2);
const pork = dish("fixture-ginger-pork-bowl", 2);
const simmeredTofu = dish(tofu.id);
const pancake = dish("fixture-chicken-cabbage-pancake");

const stepOf = ({ recipe }: Dish, stepId: string) => {
  const step = recipe.source.steps.find(({ id }) => id === stepId);
  if (step === undefined) throw new Error(`no step ${stepId} in ${recipe.id}`);
  return step;
};
const orderOf = (...steps: [Dish, string][]) =>
  steps.map(([from, stepId]) => ({ ...from, step: stepOf(from, stepId) }));
const waitingAt = (from: Dish, stepId: string) => {
  const { timer } = stepOf(from, stepId);
  if (timer === undefined) throw new Error(`${stepId} has no minutes`);
  return { ...from, timer };
};

const threeDishes = orderOf(
  [rice, "rinse"],
  [rice, "soak"],
  [rice, "cook"],
  [curry, "cut"],
  [curry, "grate"],
  [curry, "brown"],
  [curry, "simmer"],
  [pickle, "rub"],
  [pickle, "press"],
  [curry, "season"],
  [curry, "finish"],
  [rice, "fluff"],
);
const fiveDishes = orderOf(
  [doubleRice, "rinse"],
  [doubleRice, "soak"],
  [doubleRice, "cook"],
  [curry, "cut"],
  [curry, "grate"],
  [curry, "brown"],
  [curry, "simmer"],
  [simmeredTofu, "cut"],
  [simmeredTofu, "simmer"],
  [pork, "grate"],
  [pork, "sear"],
  [pork, "glaze"],
  [pickle, "rub"],
  [pickle, "press"],
  [simmeredTofu, "rest"],
  [curry, "season"],
  [curry, "finish"],
  [doubleRice, "fluff"],
  [pork, "serve"],
);

const threePlanned = [rice, curry, pickle];
const sixPlanned = [doubleRice, curry, pork, pancake, simmeredTofu, pickle];
const oneWaiting: BatchStep = {
  order: threeDishes,
  position: 6,
  waiting: [waitingAt(rice, "cook")],
};
const threeWaiting: BatchStep = {
  order: fiveDishes,
  position: 10,
  waiting: [
    waitingAt(simmeredTofu, "simmer"),
    waitingAt(curry, "simmer"),
    waitingAt(doubleRice, "cook"),
  ],
};
const afterWait: BatchStep = {
  order: threeDishes,
  position: 9,
  waiting: [waitingAt(rice, "cook")],
  followsWait: stepOf(curry, "simmer"),
};
const onlyWaiting: BatchStep = {
  order: threeDishes,
  position: 11,
  waiting: [],
  followsWait: stepOf(rice, "cook"),
};
const drawn = (state: BatchStep, wording?: BatchStep["wording"]) =>
  batchStep({ ...state, wording }, store.ingredient);

export const judgedFrames: JudgedFrame[] = [
  {
    name: "1-home-three-planned",
    title: ["1 · Home", "3 planned, nothing picked"],
    screen: await homeWithBatch(threePlanned, 3, "last row, first stop"),
  },
  {
    name: "2a-home-six-last-stop",
    title: ["2A · Home, 6 planned", "after 1 Move: row is the last stop"],
    screen: await homeWithBatch(sixPlanned, 5, "last row, last stop"),
    highlightedStop: 0,
  },
  {
    name: "2b-home-six-first-stop",
    title: ["2B · Home, 6 planned", "after 1 Move: row is the first stop"],
    screen: await homeWithBatch(sixPlanned, 5, "last row, first stop"),
    highlightedStop: 0,
  },
  {
    name: "2c-home-six-top-row",
    title: ["2C · Home, 6 planned", "row at the top, nothing picked"],
    screen: await homeWithBatch(sixPlanned, 5, "top row, first stop"),
  },
  {
    name: "3-batch-start-three",
    title: ["3 · Batch start", "3 dishes"],
    screen: await batchStart([rice, curry, pickle], [], { totalMinutes: 85, handsOnMinutes: 40 }),
  },
  {
    name: "4-batch-start-five",
    title: ["4 · Batch start", "5 dishes, 1 left out"],
    screen: await batchStart(
      [doubleRice, curry, pork, simmeredTofu, pickle],
      [{ dish: pancake, reason: "cook fresh" }],
      { totalMinutes: 95, handsOnMinutes: 75 },
    ),
  },
  {
    name: "5a-one-waiting-step-number",
    title: ["5A · One dish waiting", "“from step 6”"],
    screen: await drawn(oneWaiting, { earlier: "step number" }),
  },
  {
    name: "5b-one-waiting-step-words",
    title: ["5B · One dish waiting", "“from:” the step's words"],
    screen: await drawn(oneWaiting, { earlier: "its words" }),
  },
  {
    name: "6-three-waiting",
    title: ["6 · Three dishes waiting"],
    screen: await drawn(threeWaiting),
  },
  {
    name: "7a-after-wait-names-dish",
    title: ["7A · After a wait", "“When … is done”"],
    screen: await drawn(afterWait, { wait: "names the dish" }),
  },
  {
    name: "7b-after-wait-names-wait",
    title: ["7B · After a wait", "“After the wait”"],
    screen: await drawn(afterWait, { wait: "names the wait" }),
  },
  {
    name: "7c-after-wait-without-next",
    title: ["7C · After a wait", "7B without “Next”, larger step"],
    screen: await drawn({ ...afterWait, givesUpNext: true }, { wait: "names the wait" }),
  },
  {
    name: "8a-only-waiting-names-dish",
    title: ["8A · Only waiting is left", "“When … is done”"],
    screen: await drawn(onlyWaiting, { wait: "names the dish" }),
  },
  {
    name: "8b-only-waiting-names-wait",
    title: ["8B · Only waiting is left", "“After the wait”"],
    screen: await drawn(onlyWaiting, { wait: "names the wait" }),
  },
];

// As the firmware's invertRectangle does for a Move.
export function highlighted(frame: Frame, stopIndex: number | undefined): Frame {
  if (stopIndex === undefined) return frame;
  const stop = frame.stops[stopIndex];
  const bits = frame.bits.slice();
  for (let y = stop.y; y < stop.y + stop.height; y++) {
    for (let x = stop.x; x < stop.x + stop.width; x++) {
      bits[(y * frame.width + x) >> 3] ^= 0x80 >> (x & 7);
    }
  }
  return { ...frame, bits };
}
