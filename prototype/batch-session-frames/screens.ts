// PROTOTYPE (#296): the four new frames of a batch session, drawn from states written by hand in frames.ts.
import { html, raw } from "hono/html";
import type { Ingredient, RecipeDocument, Step, Timer } from "../../server/recipe.ts";
import {
  equipmentWithHeat,
  frameStyle,
  hasOwnName,
  ingredientLabel,
  itemsToGetOut,
  keyLabelStyle,
  keyLabels,
  largestStepPx,
  minutesText,
  multiplierBadge,
  sessionHeadStyle,
  shrinkToFit,
  stepUnfitMessage,
} from "../../server/screens.ts";

export type Dish = { recipe: RecipeDocument; multiplier: number };
export type DishStep = Dish & { step: Step };
type IngredientByKey = (key: string) => Ingredient | undefined;

function page(style: string, body: unknown) {
  return html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${raw(frameStyle)}
${raw(style)}
</style>
</head>
<body>
${body}
</body>
</html>`;
}

const nameOf = ({ recipe }: Dish) => recipe.source.name.romaji;

function dishLabel(dish: Dish) {
  const { name } = dish.recipe.source;
  return html`<b>${name.romaji}</b>${multiplierBadge(dish.multiplier)}${hasOwnName(name) && ` · ${name.english}`}`;
}

export type BatchRow = "last row, last stop" | "last row, first stop" | "top row, first stop";

const mostPlannedOnHome = 4;

export async function homeWithBatch(plan: Dish[], joiningCount: number, batchRow: BatchRow) {
  const [first, ...later] = plan.slice(0, mostPlannedOnHome);
  const hiddenCount = plan.length - 1 - later.length;
  const batch = html`<div class="batch" data-stop>Cook ${joiningCount} together</div>`;
  const planned = html`<div class="plan">
<div class="label">Planned</div>
<div data-stop>
<h1>${nameOf(first)}${multiplierBadge(first.multiplier)}</h1>
${hasOwnName(first.recipe.source.name) && html`<div class="english">${first.recipe.source.name.english}</div>`}
</div>
<ul>${later.map((dish) => html`<li data-stop>${dishLabel(dish)}</li>`)}${hiddenCount > 0 && html`<li>+${hiddenCount} more</li>`}</ul>
</div>`;
  const style = `${keyLabelStyle}
body { display: flex; flex-direction: column; }
.plan { padding: 20px 24px 14px; border-bottom: 2px solid #000; }
.label { font-size: 20px; line-height: 1.3; }
h1 { font-size: 39px; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.multiplier { background: #000; color: #fff; padding: 0 8px; }
.english { font-size: 24px; line-height: 1.3; }
ul { list-style: none; margin-top: 3px; font-size: 24px; line-height: 1.4; }
li { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.batch { padding: 12px 24px; border-bottom: 2px solid #000; font-size: 27px; font-weight: bold; line-height: 1.3; }
${batchRow === "last row, first stop" ? ".batch { order: 1; }" : ""}
${batchRow === "top row, first stop" ? ".batch { padding: 34px 24px 6px; } .plan { padding-top: 10px; }" : ""}`;
  const keys = keyLabels({ left: "Pick", right: "Open" });
  return String(
    await page(
      style,
      batchRow === "last row, last stop"
        ? html`${planned}${batch}${keys}`
        : html`${batch}${planned}${keys}`,
    ),
  );
}

export function durationText(minutes: number) {
  const hours = Math.floor(minutes / 60);
  return [hours > 0 && `${hours} h`, minutes % 60 > 0 && `${minutes % 60} min`]
    .filter(Boolean)
    .join(" ");
}

export async function batchStart(
  joining: Dish[],
  stayingOut: { dish: Dish; reason: string }[],
  { totalMinutes, handsOnMinutes }: { totalMinutes: number; handsOnMinutes: number },
) {
  const utensils = new Set(joining.flatMap(({ recipe }) => recipe.additions.utensils ?? []));
  const equipment = new Set(joining.flatMap(({ recipe }) => itemsToGetOut(recipe))).difference(
    utensils,
  );
  const items = [...equipment, ...utensils];
  const style = `${keyLabelStyle}
body { display: flex; flex-direction: column; }
.head { padding: 34px 24px 12px; border-bottom: 2px solid #000; }
h1 { font-size: 39px; line-height: 1.15; }
.time { font-size: 24px; line-height: 1.3; }
.multiplier { background: #000; color: #fff; padding: 0 8px; }
ul { flex: 1; list-style: none; padding: 12px 24px; font-size: 24px; line-height: 1.4; }
li { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.foot { padding: 10px 24px; border-top: 2px solid #000; font-size: 22px; line-height: 1.3; }`;
  return String(
    await page(
      style,
      html`<div class="head"><h1>Cook ${joining.length} together</h1>
<div class="time">about ${durationText(totalMinutes)} · ${durationText(handsOnMinutes)} hands-on</div></div>
<ul>${joining.map((dish) => html`<li>${dishLabel(dish)}</li>`)}${stayingOut.length > 0 && html`<li>Stays planned: ${stayingOut.map(({ dish, reason }) => `${nameOf(dish)} (${reason})`).join(", ")}</li>`}</ul>
<div class="foot">Get out: <i>${items.join(" · ")}</i></div>
${keyLabels({ left: "Back", right: "Start" })}`,
    ),
  );
}

export type BatchStep = {
  order: DishStep[];
  position: number;
  waiting: (Dish & { timer: Timer })[];
  followsWait?: Step;
  givesUpNext?: boolean;
  wording?: { wait?: "names the dish" | "names the wait"; earlier?: "step number" | "its words" };
};

export async function batchStep(
  { order, position, waiting, followsWait, givesUpNext = false, wording = {} }: BatchStep,
  ingredientByKey: IngredientByKey,
) {
  const [current, ...ahead] = order.slice(position);
  const [next, then] = givesUpNext ? [] : ahead;
  const done = order.slice(0, position);
  const { wait = "names the wait", earlier = "its words" } = wording;
  const label = (word: string, later: DishStep) =>
    html`<b>${word}${later.recipe.id !== current.recipe.id && ` · ${nameOf(later)}`}:</b> ${later.step.text}`;
  const inputs = current.step.inputs.map((input) => {
    const line = current.recipe.source.ingredients.find(({ id }) => id === input);
    if (line) {
      const note = line.note && `, ${line.note}`;
      return html`<li>${ingredientLabel(line, ingredientByKey, current.multiplier)}${note}</li>`;
    }
    const doneIndex = done.findIndex(
      ({ recipe, step }) => recipe.id === current.recipe.id && step.id === input,
    );
    return earlier === "step number"
      ? html`<li>from step ${doneIndex + 1}</li>`
      : html`<li class="earlier">from: ${done[doneIndex].step.text}</li>`;
  });
  const equipment = equipmentWithHeat(current.step);
  const details = [
    equipment && html`In: <i>${equipment}</i>`,
    current.step.timer && minutesText(current.step.timer),
    current.step.doneCue,
  ].filter(Boolean);
  const waitDetails =
    followsWait?.timer &&
    [minutesText(followsWait.timer), followsWait.doneCue].filter(Boolean).join(" · ");
  const waitLabel =
    wait === "names the dish" ? `When ${nameOf(current)} is done` : "After the wait";
  const style = `body { display: flex; flex-direction: column; }
${sessionHeadStyle}
.now { flex: 1; min-height: 0; overflow: hidden; padding: 16px 16px 10px; display: flex; flex-direction: column; }
.now > * { flex: none; }
.after { margin-bottom: 10px; font-size: 22px; line-height: 1.3; }
.text { font-size: ${largestStepPx}px; font-weight: bold; line-height: 1.15; }
.details { margin-top: 10px; font-size: 22px; line-height: 1.3; }
ul { list-style: none; columns: 2; column-gap: 24px; margin-top: 12px; font-size: 22px; line-height: 1.3; overflow-wrap: anywhere; }
li { break-inside: avoid; padding-left: 1em; text-indent: -1em; }
.next { margin-top: 16px; font-size: 22px; line-height: 1.3; }
.next, .done, .earlier { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.waiting { margin-top: auto; padding-top: 12px; font-size: 22px; line-height: 1.3; }
.waiting span { white-space: nowrap; }
.done { height: 48px; flex: none; padding: 0 16px; border-top: 1px solid #000; font-size: 18px; line-height: 47px; }`;
  const lastDone = done.at(-1);
  return String(
    await page(
      style,
      html`<div class="head"><b>${nameOf(current)}</b><span>step ${position + 1} of ${order.length}</span></div>
${keyLabels({ left: "Back", middle: "Grid", right: "Next" })}
<div class="now">
${waitDetails && html`<p class="after"><b>${waitLabel}:</b> ${waitDetails}</p>`}
<div class="text">${current.step.text}</div>
${details.length > 0 && html`<p class="details">${details.map((detail, index) => html`${index > 0 && " · "}${detail}`)}</p>`}
<ul>${inputs}</ul>
${next && html`<p class="next" data-spare="2">${label("Next", next)}</p>`}
${then && html`<p class="next" data-spare="1">${label("Then", then)}</p>`}
${waiting.length > 0 && html`<p class="waiting" data-spare="3"><b>Waiting:</b> ${waiting.map((dish, index) => html`${index > 0 && " · "}<span>${nameOf(dish)}, ${minutesText(dish.timer)}</span>`)}</p>`}
</div>
${lastDone && html`<div class="done">${lastDone.recipe.id === current.recipe.id ? "Done" : `Done · ${nameOf(lastDone)}`}: ${lastDone.step.text}</div>`}
${shrinkToFit(".now", ".text", stepUnfitMessage(current.recipe.id, current.step.id))}`,
    ),
  );
}

export async function titleCard(lines: string[]) {
  return String(
    await page(
      "body { padding: 120px 40px; } p { font-size: 44px; font-weight: bold; line-height: 1.35; }",
      lines.map((line) => html`<p>${line}</p>`),
    ),
  );
}
