// The conductor: which recipes a batch session can take, and which step comes next in one, worked out
// from what was pressed so far.
// It keeps nothing between answers; session.ts makes the presses and holds the step on screen.
import {
  equipmentKinds,
  type RecipeDocument,
  type Step,
  stepsInDisplayOrder,
  type Timer,
} from "./recipe.ts";
import { roundCount } from "./scaling.ts";

const minuteMs = 60_000;
const clearlyMoreUrgentMinutes = 4;
const nearlyOverMinutes = 3;
const extraMultipleShare = 0.5;
const shortestEstimateMinutes = 1;
const shortestChillAfterSessionMinutes = 30;
const turnsShownAhead = 2;
const shortestLongWaitMinutes = 120;

export type Dish = { recipe: RecipeDocument; multiplier: number };
// One Next: a step done, or one round of it.
export type Press = { recipeId: string; stepId: string; at: Date };
export type BatchSession = {
  // A finished dish too, until its last wait is over.
  dishes: Dish[];
  // In the order made.
  presses: Press[];
  // How many there are of each equipment kind, and of "burners", as the store counts them.
  counts: Record<string, number>;
};

export type Wait = { recipeId: string; stepId: string; timer: Timer; endsAt: Date };
// A step for the cook to do, or one round of it. follows is the wait it comes after, over or not.
export type Turn = { recipeId: string; stepId: string; round: number; follows?: Wait };

type Counts = BatchSession["counts"];
// A step as this session cooks it: its rounds at the dish's multiplier, its estimate, what it holds.
type Task = {
  recipeId: string;
  step: Step;
  kinds: string[];
  inputs: Task[];
  parent?: Task;
  // In use until the next step starts; of two inputs in the same kind, only the first hands it on.
  kindsHandedOn: string[];
  readyFirst: Task[];
  rounds: number;
  roundMinutes: number;
};
// endsAtMs is when the latest round ends, its wait included.
type Progress = Map<Task, { roundsDone: number; endsAtMs: number }>;
type State = { tasks: Task[]; counts: Counts; progress: Progress; recipeInHand?: string };

const isOnBurner = (kind: string) => equipmentKinds[kind].onBurner;

export function isWalkAway({ step }: { step: Step }): boolean {
  return step.timer !== undefined && step.timer.attention !== "hands-on";
}

const isLongWalkAway = (step: Step) =>
  isWalkAway({ step }) && (step.timer?.minutes ?? 0) >= shortestLongWaitMinutes;

// Whether the recipe is on or past a long walk-away step, and no step after that needs equipment.
export function hasOnlyServingLeft(
  { source }: RecipeDocument,
  stepsDone: string[],
  currentStepId: string | null | undefined,
): boolean {
  const stepsInOrder = stepsInDisplayOrder(source);
  const lastWithEquipment = stepsInOrder.findLastIndex((step) => step.equipment?.length);
  return stepsInOrder.some(
    (step, position) =>
      isLongWalkAway(step) &&
      position >= lastWithEquipment &&
      (step.id === currentStepId || stepsDone.includes(step.id)),
  );
}

// Undefined for a recipe that can join a batch session.
export function reasonToStayOut({
  source,
  additions,
}: RecipeDocument): "cook fresh" | "long wait" | undefined {
  if (additions.batchRating === "cook fresh") return "cook fresh";
  const hasLongWait = source.steps.some(
    (step) => isLongWalkAway(step) && source.steps.some(({ inputs }) => inputs.includes(step.id)),
  );
  return hasLongWait ? "long wait" : undefined;
}

function cookMinutes(task: Task): number {
  return isWalkAway(task) ? 0 : task.roundMinutes;
}

// Equipment that is not owned never blocks a session.
function countOf(counts: Counts, name: string): number {
  return counts[name] || 1;
}

export function untimedStepMinutes({ recipe, multiplier }: Dish): number {
  const { steps } = recipe.source;
  const handsOnTimerMinutes = steps.reduce(
    (sum, { timer }) => sum + (timer?.attention === "hands-on" ? timer.minutes : 0),
    0,
  );
  const untimedCount = steps.filter(({ timer }) => timer === undefined).length;
  const spreadMinutes = (recipe.additions.handsOnMinutes ?? 0) - handsOnTimerMinutes;
  const minutes = Math.max(shortestEstimateMinutes, spreadMinutes / untimedCount);
  return minutes * (1 + (multiplier - 1) * extraMultipleShare);
}

// Food goes on a burner only when all its pan needs up to its first wait is ready.
function readyBefore(task: Task): Task[] {
  const isHandedOver = (kind: string) =>
    task.inputs.some((input) => input.kindsHandedOn.includes(kind));
  const ready = [...task.inputs];
  if (!task.kinds.some((kind) => isOnBurner(kind) && !isHandedOver(kind))) return ready;
  let onBurner = task;
  while (onBurner.parent && !isWalkAway(onBurner) && onBurner.kindsHandedOn.some(isOnBurner)) {
    onBurner = onBurner.parent;
    ready.push(...onBurner.inputs.filter((input) => input.kindsHandedOn.length === 0));
  }
  return ready;
}

function tasksOf(dish: Dish, counts: Counts): Task[] {
  const { recipe, multiplier } = dish;
  const airFryerStandsIn =
    counts.fryer === 0 && counts["air-fryer"] > 0 && Boolean(recipe.additions.airFryerNote);
  const untimedMinutes = untimedStepMinutes(dish);
  const stepsById = new Map(recipe.source.steps.map((step) => [step.id, step]));
  const tasksById = new Map<string, Task>();
  for (const id of recipe.source.displayOrder) {
    const step = stepsById.get(id);
    if (step === undefined) continue;
    const kinds = (step.equipment ?? []).map((kind) =>
      kind === "fryer" && airFryerStandsIn ? "air-fryer" : kind,
    );
    const rounds = roundCount(step, multiplier);
    const task: Task = {
      recipeId: recipe.id,
      step,
      kinds: [...new Set(kinds)],
      inputs: step.inputs.flatMap((input) => tasksById.get(input) ?? []),
      kindsHandedOn: [],
      readyFirst: [],
      rounds,
      roundMinutes: step.timer?.minutes ?? untimedMinutes / rounds,
    };
    for (const input of task.inputs) input.parent = task;
    for (const kind of task.kinds) {
      task.inputs.find((input) => input.kinds.includes(kind))?.kindsHandedOn.push(kind);
    }
    tasksById.set(id, task);
  }
  const tasks = [...tasksById.values()];
  for (const task of tasks) task.readyFirst = readyBefore(task);
  return tasks;
}

// inUse names a kind once for each other step that has it in use.
function fits({ kinds }: Task, inUse: string[], counts: Counts): boolean {
  const burnersNeeded = kinds.filter(isOnBurner).length;
  const burnersFree = countOf(counts, "burners") - inUse.filter(isOnBurner).length;
  if (burnersNeeded > 0 && burnersNeeded > burnersFree) return false;
  return kinds.every(
    (kind) => inUse.filter((other) => other === kind).length < countOf(counts, kind),
  );
}

function takesMoreThanItWasHanded({ kindsHandedOn, inputs }: Task): boolean {
  return kindsHandedOn.some((kind) => !inputs.some((input) => input.kindsHandedOn.includes(kind)));
}

function canBeDoneInSomeOrder(tasks: Task[], started: Set<Task>, counts: Counts): boolean {
  const done = new Set(started);
  for (;;) {
    const startable = tasks.filter((task) => {
      if (done.has(task) || !task.readyFirst.every((earlier) => done.has(earlier))) return false;
      const inUse = [...done].flatMap(({ parent, kindsHandedOn }) =>
        parent === undefined || parent === task || done.has(parent) ? [] : kindsHandedOn,
      );
      return fits(task, inUse, counts);
    });
    const harmless = startable.filter((task) => !takesMoreThanItWasHanded(task));
    if (harmless.length === 0) {
      return (
        tasks.every((task) => done.has(task)) ||
        startable.some((task) => canBeDoneInSomeOrder(tasks, new Set([...done, task]), counts))
      );
    }
    for (const task of harmless) done.add(task);
  }
}

// These steps and all that feeds them, less those started.
function stillToDo(tasks: Task[], started: Set<Task>): Set<Task> {
  const found = new Set<Task>();
  const add = (task: Task) => {
    if (started.has(task) || found.has(task)) return;
    found.add(task);
    task.inputs.forEach(add);
  };
  tasks.forEach(add);
  return found;
}

function stepsUntilNothingIsHeld(started: Set<Task>): Task[] {
  const holding = [...started].flatMap((task) => {
    const later: Task[] = [];
    for (let holder = task; holder.parent && holder.kindsHandedOn.length > 0; ) {
      holder = holder.parent;
      later.push(holder);
    }
    return later;
  });
  return [...stillToDo(holding, started)];
}

function endsAtMsOf({ progress }: State, task: Task): number {
  return progress.get(task)?.endsAtMs ?? 0;
}

function roundsLeftOf({ progress }: State, task: Task): number {
  return task.rounds - (progress.get(task)?.roundsDone ?? 0);
}

function hasStarted({ progress }: State, task: Task | undefined): boolean {
  return task !== undefined && progress.has(task);
}

function isUnderWay(state: State, task: Task, atMs: number): boolean {
  const taskProgress = state.progress.get(task);
  if (taskProgress === undefined || hasStarted(state, task.parent)) return false;
  return taskProgress.roundsDone < task.rounds || taskProgress.endsAtMs > atMs;
}

function isReady(state: State, task: Task, atMs: number): boolean {
  const taskProgress = state.progress.get(task);
  if (taskProgress) return taskProgress.endsAtMs <= atMs;
  return task.readyFirst.every(
    (earlier) => hasStarted(state, earlier) && !isUnderWay(state, earlier, atMs),
  );
}

function canStart(state: State, task: Task, atMs: number): boolean {
  if (!isReady(state, task, atMs)) return false;
  if (hasStarted(state, task)) return true;
  const inUse = [...state.progress.keys()].flatMap((other) => {
    if (isUnderWay(state, other, atMs)) return other.kinds;
    return other.parent === task || hasStarted(state, other.parent) ? [] : other.kindsHandedOn;
  });
  if (!fits(task, inUse, state.counts)) return false;
  if (!takesMoreThanItWasHanded(task)) return true;
  const started = new Set([...state.progress.keys(), task]);
  return canBeDoneInSomeOrder(stepsUntilNothingIsHeld(started), started, state.counts);
}

// A last chill in no equipment, which the session's length leaves out.
export function runsAfterSession({ step, parent }: { step: Step; parent?: object }): boolean {
  return (
    isWalkAway({ step }) &&
    parent === undefined &&
    !step.equipment?.length &&
    (step.timer?.minutes ?? 0) >= shortestChillAfterSessionMinutes
  );
}

function minutesToDishEnd(state: State, task: Task): number {
  const ownMinutes = runsAfterSession(task) ? 0 : roundsLeftOf(state, task) * task.roundMinutes;
  return ownMinutes + (task.parent ? minutesToDishEnd(state, task.parent) : 0);
}

function waitsUnderWay(state: State, atMs: number): Task[] {
  return state.tasks
    .filter((task) => isWalkAway(task) && isUnderWay(state, task, atMs))
    .filter((task) => endsAtMsOf(state, task) > atMs)
    .sort((first, second) => endsAtMsOf(state, first) - endsAtMsOf(state, second));
}

function leavesFoodInEquipment(task: Task): boolean {
  return task.kindsHandedOn.length > 0 || (isWalkAway(task) && task.kinds.length > 0);
}

// The next round or step of food on a burner, when that is on a burner too.
function nextOnBurner(state: State, task: Task): Task | undefined {
  const next = roundsLeftOf(state, task) > 0 ? task : task.parent;
  return task.kinds.some(isOnBurner) && next?.kinds.some(isOnBurner) ? next : undefined;
}

// Undefined when it is better to wait: food in a pan needs the cook before any of these would end.
function mostUrgent(state: State, startable: Task[], atMs: number): Task | undefined {
  const started = new Set(state.progress.keys());
  const nextForFood = [...started].flatMap((task) =>
    task.parent && leavesFoodInEquipment(task) ? [task.parent] : [],
  );
  const neededForFood = stillToDo(nextForFood, started);
  const isUsingItsPan = (task: Task) =>
    started.has(task) || task.inputs.some((input) => input.kindsHandedOn.length > 0);
  const rank = (task: Task) => (isUsingItsPan(task) ? 2 : neededForFood.has(task) ? 1 : 0);
  const urgencyMinutes = (task: Task) =>
    isUsingItsPan(task)
      ? -cookMinutes(task)
      : minutesToDishEnd(state, task) +
        (task.recipeId === state.recipeInHand ? clearlyMoreUrgentMinutes : 0);
  const ranked = startable.toSorted(
    (first, second) => rank(second) - rank(first) || urgencyMinutes(second) - urgencyMinutes(first),
  );
  const [first] = ranked;
  if (first === undefined || isUsingItsPan(first)) return first;
  const waitInPan = waitsUnderWay(state, atMs).find((task) => nextOnBurner(state, task));
  const next = waitInPan && nextOnBurner(state, waitInPan);
  if (waitInPan === undefined || next === undefined) return first;
  const waitEndsAtMs = endsAtMsOf(state, waitInPan);
  const minutesLeft = (waitEndsAtMs - atMs) / minuteMs;
  const isCookNeededSoon = minutesLeft <= nearlyOverMinutes && isReady(state, next, waitEndsAtMs);
  const endsInTime = ranked.find((task) => cookMinutes(task) <= minutesLeft);
  return endsInTime ?? (isCookNeededSoon ? undefined : first);
}

// startsAtMs is later than atMs, at a wait's end, when only waiting is left.
function pick(
  state: State,
  atMs: number,
  candidates = state.tasks,
): { task: Task; startsAtMs: number } | undefined {
  const left = candidates.filter((task) => roundsLeftOf(state, task) > 0);
  const waitEndsMs = waitsUnderWay(state, atMs).map((task) => endsAtMsOf(state, task));
  // Counts lowered mid-session, or a step for more pans than there are, can leave nothing that fits.
  for (const isAllowed of [canStart, isReady]) {
    for (const startsAtMs of [atMs, ...waitEndsMs]) {
      const startable = left.filter((task) => isAllowed(state, task, startsAtMs));
      const task = mostUrgent(state, startable, startsAtMs);
      if (task) return { task, startsAtMs };
    }
  }
  return undefined;
}

function press(state: State, task: Task, atMs: number) {
  const roundsDone = task.rounds - roundsLeftOf(state, task) + 1;
  const waitMs = isWalkAway(task) ? task.roundMinutes * minuteMs : 0;
  state.progress.set(task, { roundsDone, endsAtMs: atMs + waitMs });
  state.recipeInHand = task.recipeId;
}

function stateAfter({ dishes, presses, counts }: BatchSession): State {
  const tasks = dishes.flatMap((dish) => tasksOf(dish, counts));
  const state: State = { tasks, counts, progress: new Map() };
  for (const { recipeId, stepId, at } of presses) {
    const task = tasks.find((other) => other.recipeId === recipeId && other.step.id === stepId);
    if (task) press(state, task, at.getTime());
  }
  return state;
}

function waitsOf(state: State, tasks: Task[]): Wait[] {
  return tasks.filter(isWalkAway).flatMap((task) => {
    const { recipeId, step } = task;
    const endsAt = new Date(endsAtMsOf(state, task));
    return step.timer ? [{ recipeId, stepId: step.id, timer: step.timer, endsAt }] : [];
  });
}

function waitBefore(state: State, task: Task, atMs: number, startsAtMs: number): Wait | undefined {
  const own = hasStarted(state, task) ? [task] : task.inputs;
  const ending = waitsUnderWay(state, atMs).filter(
    (other) => endsAtMsOf(state, other) === startsAtMs,
  );
  return waitsOf(state, [...own, ...ending]).sort(
    (first, second) => second.endsAt.getTime() - first.endsAt.getTime(),
  )[0];
}

function* turnsFrom(
  state: State,
  atMs: number,
  current?: Task,
): Generator<{ turn: Turn; task: Task }> {
  let momentMs = atMs;
  const first = pick(state, momentMs, current && [current]);
  for (let next = first; next; next = pick(state, momentMs)) {
    const { task, startsAtMs } = next;
    const turn = {
      recipeId: task.recipeId,
      stepId: task.step.id,
      round: task.rounds - roundsLeftOf(state, task) + 1,
      follows: waitBefore(state, task, momentMs, startsAtMs),
    };
    momentMs = startsAtMs + cookMinutes(task) * minuteMs;
    press(state, task, momentMs);
    yield { turn, task };
  }
}

// now is undefined once every dish has had its last Next. upcoming names each step once, whatever its
// rounds, and never the step of now. Given the current step, now is that one instead of a choice.
export function conduct(
  session: BatchSession,
  at: Date,
  current?: { recipeId: string; stepId?: string | null },
): { now?: Turn; upcoming: Turn[]; waiting: Wait[] } {
  const state = stateAfter(session);
  const currentTask = state.tasks.find(
    ({ recipeId, step }) => recipeId === current?.recipeId && step.id === current.stepId,
  );
  const waiting = waitsOf(state, waitsUnderWay(state, at.getTime()));
  const turnByTask = new Map<Task, Turn>();
  for (const { turn, task } of turnsFrom(state, at.getTime(), currentTask)) {
    if (!turnByTask.has(task)) turnByTask.set(task, turn);
    if (turnByTask.size > turnsShownAhead) break;
  }
  const [now, ...upcoming] = turnByTask.values();
  return { now, upcoming, waiting };
}

// Estimates for the whole session, not rounded.
export function sessionLength({ dishes, counts }: Omit<BatchSession, "presses">): {
  minutes: number;
  handsOnMinutes: number;
} {
  const state = stateAfter({ dishes, counts, presses: [] });
  const tasks = [...turnsFrom(state, 0)].map(({ task }) => task);
  const endsMs = state.tasks
    .filter((task) => !runsAfterSession(task))
    .map((task) => endsAtMsOf(state, task));
  return {
    minutes: Math.max(0, ...endsMs) / minuteMs,
    handsOnMinutes: tasks.reduce((sum, task) => sum + cookMinutes(task), 0),
  };
}
