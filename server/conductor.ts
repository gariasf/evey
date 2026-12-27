// The conductor: which step comes next in a batch session, worked out from what was pressed so far.
// It keeps nothing between answers; session.ts makes the presses and holds the step on screen.
import { equipmentKinds, type RecipeDocument, type Step, type Timer } from "./recipe.ts";
import { roundCount } from "./scaling.ts";

const minuteMs = 60_000;
const clearlyMoreUrgentMinutes = 4;
const nearlyOverMinutes = 3;
const extraMultipleShare = 0.5;
const shortestEstimateMinutes = 1;
const shortestChillAfterSessionMinutes = 30;
const turnsShownAhead = 2;

export type Dish = { recipe: RecipeDocument; multiplier: number };
// One Next: a step done, or one round of it.
export type Press = { recipeId: string; stepId: string; at: Date };
// Presses are in the order made. A finished dish stays in dishes until its last wait is over.
// counts is the store's: how many there are of each equipment kind, and of "burners".
export type BatchSession = { dishes: Dish[]; presses: Press[]; counts: Record<string, number> };

export type Wait = { recipeId: string; stepId: string; timer: Timer; endsAt: Date };
// A step for the cook to do, or one round of it. follows is the wait it comes after, over or not.
export type Turn = { recipeId: string; stepId: string; round: number; follows?: Wait };

type Counts = BatchSession["counts"];
type Task = {
  recipeId: string;
  step: Step;
  kinds: string[];
  inputs: Task[];
  parent?: Task;
  // The equipment that stays in use from this step's end to the start of the one it feeds. Of two
  // steps that feed it in the same kind of pan, the first keeps its own.
  handsOver: string[];
  readyFirst: Task[];
  rounds: number;
  roundMinutes: number;
};
// endsAtMs is when the latest round ends, its wait included.
type Progress = Map<Task, { roundsDone: number; endsAtMs: number }>;
type State = { tasks: Task[]; counts: Counts; progress: Progress; recipeInHand?: string };

const isOnBurner = (kind: string) => equipmentKinds[kind].onBurner;

function isWalkAway({ step }: Task): boolean {
  return step.timer !== undefined && step.timer.attention !== "hands-on";
}

function cookMinutes(task: Task): number {
  return isWalkAway(task) ? 0 : task.roundMinutes;
}

// Equipment that is not owned counts as one, so it never blocks a session.
function countOf(counts: Counts, name: string): number {
  return counts[name] || 1;
}

function untimedStepMinutes({ recipe, multiplier }: Dish): number {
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
    task.inputs.some((input) => input.handsOver.includes(kind));
  const ready = [...task.inputs];
  if (!task.kinds.some((kind) => isOnBurner(kind) && !isHandedOver(kind))) return ready;
  let onBurner = task;
  while (onBurner.parent && !isWalkAway(onBurner) && onBurner.handsOver.some(isOnBurner)) {
    onBurner = onBurner.parent;
    ready.push(...onBurner.inputs.filter((input) => input.handsOver.length === 0));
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
      handsOver: [],
      readyFirst: [],
      rounds,
      roundMinutes: step.timer?.minutes ?? untimedMinutes / rounds,
    };
    for (const input of task.inputs) input.parent = task;
    for (const kind of task.kinds) {
      task.inputs.find((input) => input.kinds.includes(kind))?.handsOver.push(kind);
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

function takesMoreThanItWasHanded({ handsOver, inputs }: Task): boolean {
  return handsOver.some((kind) => !inputs.some((input) => input.handsOver.includes(kind)));
}

// Whether some order does these steps within the equipment, given those started and every wait over.
function canAllBeDone(tasks: Task[], started: Set<Task>, counts: Counts): boolean {
  const done = new Set(started);
  for (;;) {
    const startable = tasks.filter((task) => {
      if (done.has(task) || !task.readyFirst.every((earlier) => done.has(earlier))) return false;
      const inUse = [...done].flatMap(({ parent, handsOver }) =>
        parent === undefined || parent === task || done.has(parent) ? [] : handsOver,
      );
      return fits(task, inUse, counts);
    });
    const harmless = startable.filter((task) => !takesMoreThanItWasHanded(task));
    if (harmless.length === 0) {
      return (
        tasks.every((task) => done.has(task)) ||
        startable.some((task) => canAllBeDone(tasks, new Set([...done, task]), counts))
      );
    }
    for (const task of harmless) done.add(task);
  }
}

// The steps that food already in a pan, pot or appliance needs until its equipment is free again.
function neededByHeldFood(started: Set<Task>): Task[] {
  const needed = new Set<Task>();
  const need = (task: Task) => {
    if (started.has(task) || needed.has(task)) return;
    needed.add(task);
    task.inputs.forEach(need);
  };
  for (const task of started) {
    for (let holder = task; holder.parent && holder.handsOver.length > 0; holder = holder.parent) {
      need(holder.parent);
    }
  }
  return [...needed];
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
    return other.parent === task || hasStarted(state, other.parent) ? [] : other.handsOver;
  });
  if (!fits(task, inUse, state.counts)) return false;
  if (!takesMoreThanItWasHanded(task)) return true;
  const started = new Set([...state.progress.keys(), task]);
  return canAllBeDone(neededByHeldFood(started), started, state.counts);
}

function runsAfterSession(task: Task): boolean {
  return (
    isWalkAway(task) &&
    task.parent === undefined &&
    task.kinds.length === 0 &&
    task.roundMinutes >= shortestChillAfterSessionMinutes
  );
}

// From the start of this step to the end of its dish.
function minutesToGo(state: State, task: Task): number {
  const roundsLeft = task.rounds - (state.progress.get(task)?.roundsDone ?? 0);
  const ownMinutes = runsAfterSession(task) ? 0 : roundsLeft * task.roundMinutes;
  return ownMinutes + (task.parent ? minutesToGo(state, task.parent) : 0);
}

function waitsUnderWay(state: State, atMs: number): Task[] {
  return state.tasks
    .filter((task) => isWalkAway(task) && isUnderWay(state, task, atMs))
    .filter((task) => endOf(state, task) > atMs)
    .sort((first, second) => endOf(state, first) - endOf(state, second));
}

function endOf({ progress }: State, task: Task): number {
  return progress.get(task)?.endsAtMs ?? 0;
}

// Undefined when nothing can start, or when all that can would keep the cook from food in a pan whose
// wait is nearly over.
function mostUrgent(state: State, startable: Task[], atMs: number): Task | undefined {
  const goesOnWithHeldFood = (task: Task) =>
    hasStarted(state, task) || task.inputs.some((input) => input.handsOver.length > 0);
  const needed = new Set(neededByHeldFood(new Set(state.progress.keys())));
  const rank = (task: Task) => (goesOnWithHeldFood(task) ? 2 : needed.has(task) ? 1 : 0);
  const urgencyMinutes = (task: Task) =>
    goesOnWithHeldFood(task)
      ? -cookMinutes(task)
      : minutesToGo(state, task) +
        (task.recipeId === state.recipeInHand ? clearlyMoreUrgentMinutes : 0);
  const ranked = startable.toSorted(
    (first, second) => rank(second) - rank(first) || urgencyMinutes(second) - urgencyMinutes(first),
  );
  const [first] = ranked;
  const waitInPan = waitsUnderWay(state, atMs).find((task) => task.handsOver.some(isOnBurner));
  if (first === undefined || goesOnWithHeldFood(first) || waitInPan === undefined) return first;
  const minutesLeft = (endOf(state, waitInPan) - atMs) / minuteMs;
  const endsInTime = ranked.find((task) => cookMinutes(task) <= minutesLeft);
  const isNextStepPrepared = waitInPan.parent?.inputs.every((input) => hasStarted(state, input));
  const isNeededSoon = minutesLeft <= nearlyOverMinutes && isNextStepPrepared;
  return endsInTime ?? (isNeededSoon ? undefined : first);
}

// The next step and the first moment it can start, which is a wait's end when only waiting is left.
function pick(state: State, atMs: number): { task: Task; startsAtMs: number } | undefined {
  const left = state.tasks.filter(
    (task) => (state.progress.get(task)?.roundsDone ?? 0) < task.rounds,
  );
  const moments = [atMs, ...waitsUnderWay(state, atMs).map((task) => endOf(state, task))];
  // Counts lowered mid-session, or a dish that needs more than the kitchen has, can leave no step
  // that fits: then one that is ready comes.
  for (const isAllowed of [canStart, isReady]) {
    for (const startsAtMs of moments) {
      const startable = left.filter((task) => isAllowed(state, task, startsAtMs));
      const task = mostUrgent(state, startable, startsAtMs);
      if (task) return { task, startsAtMs };
    }
  }
  return undefined;
}

function press(state: State, task: Task, atMs: number) {
  const roundsDone = (state.progress.get(task)?.roundsDone ?? 0) + 1;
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
    const endsAt = new Date(endOf(state, task));
    return step.timer ? [{ recipeId, stepId: step.id, timer: step.timer, endsAt }] : [];
  });
}

// The wait a step comes after: its food's own, or the one that frees its equipment if that ends later.
function waitBefore(state: State, task: Task, atMs: number, startsAtMs: number): Wait | undefined {
  const own = hasStarted(state, task) ? [task] : task.inputs;
  const ending = waitsUnderWay(state, atMs).filter((other) => endOf(state, other) === startsAtMs);
  return waitsOf(state, [...own, ...ending]).sort(
    (first, second) => second.endsAt.getTime() - first.endsAt.getTime(),
  )[0];
}

// Every step still to do, in the order this cook is likely to do them, pressing Next on each in turn.
function* turnsFrom(state: State, atMs: number): Generator<{ turn: Turn; task: Task }> {
  let momentMs = atMs;
  for (let next = pick(state, momentMs); next; next = pick(state, momentMs)) {
    const { task, startsAtMs } = next;
    const turn = {
      recipeId: task.recipeId,
      stepId: task.step.id,
      round: (state.progress.get(task)?.roundsDone ?? 0) + 1,
      follows: waitBefore(state, task, momentMs, startsAtMs),
    };
    momentMs = startsAtMs + cookMinutes(task) * minuteMs;
    press(state, task, momentMs);
    yield { turn, task };
  }
}

// now is undefined once every dish has had its last Next.
export function conduct(
  session: BatchSession,
  at: Date,
): { now?: Turn; upcoming: Turn[]; waiting: Wait[] } {
  const state = stateAfter(session);
  const waiting = waitsOf(state, waitsUnderWay(state, at.getTime()));
  const [now, ...upcoming] = turnsFrom(state, at.getTime())
    .take(1 + turnsShownAhead)
    .map(({ turn }) => turn);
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
    .map((task) => endOf(state, task));
  return {
    minutes: Math.max(0, ...endsMs) / minuteMs,
    handsOnMinutes: tasks.reduce((sum, task) => sum + cookMinutes(task), 0),
  };
}
