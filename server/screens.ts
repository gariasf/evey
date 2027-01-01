import { html, raw } from "hono/html";
import { reasonToStayOut } from "./conductor.ts";
import {
  equipmentName,
  type Ingredient,
  type IngredientLine,
  type LocalNames,
  type RecipeDocument,
  type Step,
  type Timer,
} from "./recipe.ts";
import { heatLevels } from "./recipe-shape.ts";
import { quantityWithUnit, roundCount, scaledQuantity } from "./scaling.ts";
import type { PlanEntry } from "./store.ts";

export const smallestFontPx = 18;
export const largestStepPx = 39;
const nextLinePx = 22;

const frameStyle = `* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 800px; height: 480px; overflow: hidden; background: #fff; color: #000; font-family: "DejaVu Sans"; }`;

// Text that doesn't fit at its smallest gives up the page's [data-spare] elements, lowest number
// first, and grows back into their room. One with data-keeps-text-px goes as soon as the text would be
// smaller than that. droppedLines is then set.
function shrinkToFit(boxSelector: string, textSelector: string, unfitMessage?: string) {
  return raw(`<script>
{ // the renderer reuses one page, so a top-level const would already be declared on the next frame
  const box = document.querySelector("${boxSelector}");
  const text = document.querySelector("${textSelector}");
  const largestPx = parseFloat(getComputedStyle(text).fontSize);
  const overflows = () => box.scrollHeight > box.clientHeight;
  let sizePx;
  const settle = () => {
    sizePx = largestPx;
    text.style.fontSize = sizePx + "px";
    for (; overflows() && sizePx > ${smallestFontPx}; sizePx--) {
      text.style.fontSize = (sizePx - 1) + "px";
    }
    document.documentElement.dataset.settledPx = sizePx;
  };
  settle();
  const spares = [...document.querySelectorAll("[data-spare]")]
    .sort((first, second) => first.dataset.spare - second.dataset.spare);
  while (spares.length > 0 && (overflows() || sizePx < spares[0].dataset.keepsTextPx)) {
    spares.shift().remove();
    document.documentElement.dataset.droppedLines = "";
    settle();
  }
  if (overflows()) {
    document.documentElement.dataset.clipped = "";
    ${unfitMessage === undefined ? "" : `document.documentElement.dataset.unfit = ${JSON.stringify(unfitMessage).replaceAll("<", "\\u003c")};`}
  }
}
</script>`);
}

// Each label must sit under the centre of its key on the terminal's top edge, at about 452, 496 and 547 px across.
const keyLabelStyle = `.keys { position: absolute; top: 0; left: 388px; display: grid; grid-template-columns: repeat(3, 72px); }
.keys b { height: 34px; border: 2px solid #000; border-top: none; background: #fff; text-align: center; font-size: 20px; line-height: 31px; }
.keys b + b { margin-left: -2px; }
.keys .left { grid-column: 1; }
.keys .middle { grid-column: 2; }
.keys .right { grid-column: 3; background: #000; color: #fff; }`;

function keyLabels(labels: { left?: string; middle?: string; right: string }) {
  return html`<div class="keys">${Object.entries(labels).map(
    ([key, label]) => label && html`<b class="${key}">${label}</b>`,
  )}</div>`;
}

export const mostPlannedOnHome = 4;

// The prompt for an import has a dish with no name of its own repeat its English name.
export const hasOwnName = ({ romaji, english }: RecipeDocument["source"]["name"]) =>
  romaji !== english;

function multiplierBadge(multiplier: number) {
  return multiplier > 1 && html` <span class="multiplier">×${multiplier}</span>`;
}

function dishLabel({ recipe, multiplier }: PlanEntry) {
  const { name } = recipe.source;
  return html`<b>${name.romaji}</b>${multiplierBadge(multiplier)}${hasOwnName(name) && ` · ${name.english}`}`;
}

const cookTogetherLabel = (dishCount: number) => `Cook ${dishCount} together`;

// batchDishCount is 0 when there is no batch session to offer. Move's stops follow the markup's order,
// so the batch row comes first in it, and the style draws it last.
export async function home(
  [firstPlanned, ...laterPlanned]: PlanEntry[],
  plannedHiddenCount: number,
  batchDishCount: number,
  batteryLow: boolean,
): Promise<string> {
  const plannedRows = laterPlanned.map((entry) => html`<li data-stop>${dishLabel(entry)}</li>`);
  return String(
    await html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${raw(frameStyle)}
${raw(keyLabelStyle)}
body { display: flex; flex-direction: column; }
.plan { order: -1; padding: 20px 24px 14px; border-bottom: 2px solid #000; }
.batch { padding: 12px 24px; border-bottom: 2px solid #000; font-size: 27px; font-weight: bold; line-height: 1.3; }
.label { font-size: 20px; line-height: 1.3; }
h1 { font-size: 39px; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.multiplier { background: #000; color: #fff; padding: 0 8px; }
.english { font-size: 24px; line-height: 1.3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.plan ul { margin-top: 3px; }
.plan div:not(:has(.english)) + ul { margin-top: 20px; }
ul { list-style: none; font-size: 24px; line-height: 1.4; }
li { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.foot { margin-top: auto; padding: 10px 24px; border-top: 2px solid #000; font-size: 20px; line-height: 1.3; }
.battery { background: #000; color: #fff; padding: 0 8px; }
</style>
</head>
<body>
${batchDishCount > 0 && html`<div class="batch" data-stop>${cookTogetherLabel(batchDishCount)}</div>`}
<div class="plan">
${
  firstPlanned
    ? html`<div class="label">Planned</div>
<div data-stop>
<h1>${firstPlanned.recipe.source.name.romaji}${multiplierBadge(firstPlanned.multiplier)}</h1>
${hasOwnName(firstPlanned.recipe.source.name) && html`<div class="english">${firstPlanned.recipe.source.name.english}</div>`}
</div>
${plannedRows.length > 0 && html`<ul>${plannedRows}${plannedHiddenCount > 0 && html`<li>+${plannedHiddenCount} more</li>`}</ul>`}`
    : html`<h1>Plan on the phone</h1>`
}
</div>
${batteryLow && html`<div class="foot"><b class="battery">Low battery: charge me</b></div>`}
${firstPlanned && keyLabels({ left: "Pick", right: "Open" })}
</body>
</html>
`,
  );
}

function quantityLabel(
  line: IngredientLine,
  ingredient: Ingredient | undefined,
  multiplier: number,
) {
  const quantity = scaledQuantity(line, multiplier);
  if (quantity === undefined) return "";
  return quantityWithUnit(quantity, ingredient?.units?.[line.unit ?? ""]?.label ?? line.unit);
}

const secondNameStyle = `.second-name { display: none; }
.shows-second-names .second-name { display: inline; }`;

// Shows the box's second names if all of it still fits at its settled size, and otherwise none of them.
function showSecondNames(boxSelector: string) {
  return raw(`<script>
{
  const box = document.querySelector("${boxSelector}");
  const settledHeightPx = box.scrollHeight;
  box.classList.add("shows-second-names");
  if (box.scrollHeight > settledHeightPx) box.classList.remove("shows-second-names");
}
</script>`);
}

export function shownIngredient(
  line: IngredientLine,
  ingredientByKey: (key: string) => Ingredient | undefined,
  multiplier: number,
) {
  const ingredient = ingredientByKey(line.ingredientKey);
  return {
    quantityText: quantityLabel(line, ingredient, multiplier),
    name: ingredient?.name ?? line.ingredientKey,
  };
}

function ingredientLabel(
  line: IngredientLine,
  ingredientByKey: (key: string) => Ingredient | undefined,
  multiplier: number,
  secondName?: keyof LocalNames,
) {
  const { quantityText, name } = shownIngredient(line, ingredientByKey, multiplier);
  const second = secondName && ingredientByKey(line.ingredientKey)?.[secondName];
  return html`<b>${quantityText}</b> ${name}${second && html`<span class="second-name"> · ${second}</span>`}${line.optional && html` <i>(optional)</i>`}`;
}

function heatText(heat: string) {
  if (heat === "off") return "heat off";
  return heatLevels.includes(heat) ? `${heat} heat` : heat;
}

export function minutesText({ minutes, upToMinutes }: Timer) {
  const range = upToMinutes === undefined ? minutes : `${minutes}–${upToMinutes}`;
  return `${range}${minutesUnit}`;
}

// Empty for a step that names no equipment.
export function equipmentWithHeat({ equipment = [], heat }: Step) {
  const names = equipment.map(equipmentName);
  return (names.length > 0 && heat ? [...names, heatText(heat)] : names).join(", ");
}

export function stepsInDisplayOrder({ steps, displayOrder }: RecipeDocument["source"]) {
  const stepById = new Map(steps.map((step) => [step.id, step]));
  return displayOrder.flatMap((id) => stepById.get(id) ?? []);
}

function processGrid(
  { source }: RecipeDocument,
  ingredientByKey: (key: string) => Ingredient | undefined,
  {
    multiplier = 1,
    stepsDone = [] as string[],
    currentStepId = "",
    secondName = undefined as keyof LocalNames | undefined,
  } = {},
) {
  const { ingredients, steps, displayOrder } = source;
  const stepById = new Map(steps.map((step) => [step.id, step]));
  const lineById = new Map(ingredients.map((line) => [line.id, line]));
  const consumerOf = new Map(
    steps.flatMap((step) => step.inputs.map((input) => [input, step] as const)),
  );
  const columnOf = new Map<string, number>();
  for (const step of stepsInDisplayOrder(source)) {
    const inputColumns = step.inputs.map((input) => columnOf.get(input) ?? 0);
    columnOf.set(step.id, 1 + Math.max(0, ...inputColumns));
  }
  const rows: (IngredientLine | Step)[] = [];
  const rowSpanOf = new Map<string, { first: number; count: number }>();
  const walk = (step: Step) => {
    const first = rows.length;
    if (step.inputs.length === 0) rows.push(step);
    for (const input of step.inputs) {
      const line = lineById.get(input);
      const inputStep = stepById.get(input);
      if (line) rows.push(line);
      else if (inputStep) walk(inputStep);
    }
    rowSpanOf.set(step.id, { first, count: rows.length - first });
  };
  const root = steps.find((step) => !consumerOf.has(step.id));
  if (root) walk(root);

  const cellsByRow = rows.map((row) => {
    if (!("ingredientKey" in row)) return [{ column: 0, cell: html`<td class="blank"></td>` }];
    const consumerId = consumerOf.get(row.id)?.id ?? "";
    const reach = columnOf.get(consumerId) ?? 1;
    const label = ingredientLabel(row, ingredientByKey, multiplier, secondName);
    const classes = stepsDone.includes(consumerId) ? "ingredient done" : "ingredient";
    return [{ column: 0, cell: html`<td class="${classes}" colspan="${reach}">${label}</td>` }];
  });
  for (const step of steps) {
    const rowSpan = rowSpanOf.get(step.id);
    const column = columnOf.get(step.id);
    if (rowSpan === undefined || column === undefined) continue;
    const consumer = consumerOf.get(step.id);
    const colspan = consumer ? (columnOf.get(consumer.id) ?? column + 1) - column : 1;
    const classes = [
      "step",
      consumer ? "" : "root",
      stepsDone.includes(step.id) ? "done" : "",
      step.id === currentStepId ? "current" : "",
    ].filter((name) => name !== "");
    cellsByRow[rowSpan.first].push({
      column,
      cell: html`<td class="${classes.join(" ")}" colspan="${colspan}" rowspan="${rowSpan.count}"><span class="number">${displayOrder.indexOf(step.id) + 1}</span>${step.text}</td>`,
    });
  }
  const tableRows = cellsByRow.map(
    (rowCells) =>
      html`<tr>${rowCells.sort((left, right) => left.column - right.column).map(({ cell }) => cell)}</tr>`,
  );
  return html`<table>${tableRows}</table>`;
}

// The names of the recipes' equipment and utensils, equipment first.
export function itemsToGetOut(...recipes: RecipeDocument[]): string[] {
  const equipment = recipes
    .flatMap(({ source }) => stepsInDisplayOrder(source))
    .flatMap((step) => step.equipment ?? []);
  const utensils = recipes.flatMap(({ additions }) => additions.utensils ?? []);
  return [...new Set([...equipment.map(equipmentName), ...utensils])];
}

function getOutLine(...recipes: RecipeDocument[]) {
  const items = itemsToGetOut(...recipes);
  return items.length > 0 && html`Get out: <i>${items.join(" · ")}</i>`;
}

export const gridFloorPx = 15;
const largestGridPx = 22;
export const smallestMeasuredGridPx = 8;
const doneDotPattern =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAYAAABWKLW/AAAAG0lEQVR4AWNkYGD4DwQMIMD0//9/BhhgYkACAM3OBv8/JnQWAAAAAElFTkSuQmCC";

const gridStyle = `.grid-wrap { flex: 1; min-height: 0; overflow: hidden; margin: 4px; }
table { border-collapse: collapse; width: 100%; height: 100%; line-height: 1.1; }
td { border: 1px solid #000; padding: 0.1em 0.3em; vertical-align: middle; }
td.blank { border: none; }
td.ingredient { white-space: nowrap; width: 1%; }
td.ingredient b { font-family: "DejaVu Sans Mono"; }
td.step { font-weight: bold; width: 1px; }
td.root { border-width: 3px; }
td.done { font-weight: normal; background: url("${doneDotPattern}") 0 0 / 3px 3px; image-rendering: pixelated; }
td.current { background: #000; color: #fff; }
.number { font-family: "DejaVu Sans Mono"; font-size: 0.8em; border: 1px solid currentColor; padding: 0 0.2em; margin-right: 0.3em; }`;

// A grid with second names may shrink to gridFloorPx to hold them, and below it goes without.
function fitGrid(afterFit = "") {
  return raw(`<script>
{
  const wrap = document.querySelector(".grid-wrap");
  const table = wrap.querySelector("table");
  let gridPx;
  const settle = () => {
    gridPx = 0;
    for (let sizePx = ${largestGridPx}; sizePx >= ${smallestMeasuredGridPx} && gridPx === 0; sizePx--) {
      wrap.style.fontSize = sizePx + "px";
      if (table.offsetHeight <= wrap.clientHeight + 1 && table.offsetWidth <= wrap.clientWidth + 1) gridPx = sizePx;
    }
    document.documentElement.dataset.gridPx = gridPx;
  };
  wrap.classList.add("shows-second-names");
  settle();
  if (gridPx < ${gridFloorPx}) {
    wrap.classList.remove("shows-second-names");
    settle();
  }
  ${afterFit}
}
</script>`);
}

function showGridWhereItFits() {
  return fitGrid(
    `document.body.classList.add(gridPx >= ${gridFloorPx} ? "shows-grid" : "shows-list");`,
  );
}

// Empty when the source has no series.
export function placeInSeries({ series, day }: RecipeDocument["source"]["reference"]) {
  return [series, day !== undefined && `day ${day}`].filter(Boolean).join(", ");
}

export async function sessionStart(
  { recipe, multiplier }: PlanEntry,
  ingredientByKey: (key: string) => Ingredient | undefined,
  secondName?: keyof LocalNames,
): Promise<string> {
  const { name, reference, ingredients } = recipe.source;
  const listItems = ingredients.map(
    (line) => html`<li>${ingredientLabel(line, ingredientByKey, multiplier, secondName)}</li>`,
  );
  const series = placeInSeries(reference);
  const credit = [reference.author, series].filter(Boolean).join(" · ");
  const getOut = getOutLine(recipe);
  return String(
    await html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${raw(frameStyle)}
${raw(keyLabelStyle)}
.start { height: 100%; display: flex; flex-direction: column; }
.shows-grid .list-start, .shows-list .grid-start { display: none; }
.multiplier { background: #000; color: #fff; padding: 0 8px; }
.foot { display: flex; align-items: center; justify-content: space-between; gap: 24px; border-top: 2px solid #000; font-size: 20px; line-height: 1.3; }
.credit { font-size: 16px; }
.foot .credit { flex: 1 0 0; min-width: 172px; line-height: 1.1; text-align: right; }
.head { min-height: 40px; flex: none; display: grid; grid-template-columns: 364px 172px; justify-content: space-between; align-items: center; padding: 4px 12px; border-bottom: 2px solid #000; font-size: 18px; line-height: 1.15; }
.head b { font-size: 20px; }
.head .credit { text-align: right; }
${raw(gridStyle)}
.grid-start .foot { padding: 2px 12px; }
.dish { padding: 8px 24px 14px; border-bottom: 2px solid #000; }
h1 { font-size: 39px; line-height: 1.15; }
.english { font-size: 24px; line-height: 1.3; }
.dish .credit { min-height: 32px; width: 352px; font-size: 18px; line-height: 1.3; }
.ingredients { flex: 1; min-height: 0; overflow: hidden; padding: 14px 24px; font-size: 22px; line-height: 1.3; }
ul { list-style: none; columns: 3; column-gap: 24px; overflow-wrap: anywhere; }
li { break-inside: avoid; padding-left: 1em; text-indent: -1em; }
.list-start .foot { padding: 10px 24px; }
${raw(secondNameStyle)}
</style>
</head>
<body>
<div class="start grid-start">
<div class="head"><span><b>${name.romaji}</b>${multiplierBadge(multiplier)}${hasOwnName(name) && ` · ${name.english}`}</span><span class="credit">${reference.author}</span></div>
<div class="grid-wrap">${processGrid(recipe, ingredientByKey, { multiplier, secondName })}</div>
${(getOut || series) && html`<div class="foot"><span>${getOut}</span>${series && html`<span class="credit">${series}</span>`}</div>`}
</div>
<div class="start list-start">
<div class="dish">
<div class="credit">${credit}</div>
<h1>${name.romaji}${multiplierBadge(multiplier)}</h1>
${hasOwnName(name) && html`<div class="english">${name.english}</div>`}
</div>
<div class="ingredients"><ul>${listItems}</ul></div>
${getOut && html`<div class="foot"><span>${getOut}</span></div>`}
</div>
${keyLabels({ left: "Back", right: "Start" })}
${showGridWhereItFits()}
${shrinkToFit(".ingredients", ".ingredients")}
${showSecondNames(".ingredients")}
</body>
</html>
`,
  );
}

function durationText(estimatedMinutes: number) {
  const totalMinutes = Math.ceil(Math.round(estimatedMinutes) / 5) * 5;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return [hours > 0 && `${hours} h`, (minutes > 0 || hours === 0) && `${minutes}${minutesUnit}`]
    .filter(Boolean)
    .join(" ");
}

export async function batchStart(
  dishes: PlanEntry[],
  leftOut: PlanEntry[],
  { minutes, handsOnMinutes }: { minutes: number; handsOnMinutes: number },
): Promise<string> {
  const getOut = getOutLine(...dishes.map(({ recipe }) => recipe));
  const leftOutLabels = leftOut.map(
    ({ recipe }, position) =>
      html`${position > 0 && ", "}${recipe.source.name.romaji} <span class="reason">(${reasonToStayOut(recipe)})</span>`,
  );
  return String(
    await html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${raw(frameStyle)}
${raw(keyLabelStyle)}
body { display: flex; flex-direction: column; font-size: 24px; }
.head { padding: 34px 24px 12px; border-bottom: 2px solid #000; }
h1 { font-size: 39px; line-height: 1.15; }
.length { font-size: 24px; line-height: 1.3; }
.multiplier { background: #000; color: #fff; padding: 0 8px; }
.dishes { flex: 1; min-height: 0; overflow: hidden; padding: 12px 24px; line-height: 1.4; }
.reason { white-space: nowrap; }
ul { list-style: none; }
li { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.foot { padding: 10px 24px; border-top: 2px solid #000; font-size: max(${smallestFontPx}px, calc(22em / 24)); line-height: 1.3; }
</style>
</head>
<body>
<div class="head">
<h1>${cookTogetherLabel(dishes.length)}</h1>
<div class="length">about ${durationText(minutes)} · ${durationText(handsOnMinutes)} hands-on</div>
</div>
<div class="dishes"><ul>${dishes.map((entry) => html`<li>${dishLabel(entry)}</li>`)}</ul>
${leftOutLabels.length > 0 && html`<p>Stays planned: ${leftOutLabels}</p>`}</div>
${getOut && html`<div class="foot">${getOut}</div>`}
${keyLabels({ left: "Back", right: "Start" })}
${shrinkToFit(".dishes", "body")}
</body>
</html>
`,
  );
}

const sessionHeadStyle = `${keyLabelStyle}
.head { height: 40px; flex: none; display: grid; grid-template-columns: 360px 168px; justify-content: space-between; align-items: center; padding: 0 16px; border-bottom: 2px solid #000; font-size: 20px; white-space: nowrap; }
.head > b { overflow: hidden; text-overflow: ellipsis; }
.head > span { text-align: right; }
.head .rounds { font-size: 18px; line-height: 19px; }`;

const glyphStyle = `.glyph { display: inline-block; font-size: 20px; line-height: 24px; font-weight: bold; white-space: pre; }
.unit { font-weight: normal; }`;

const minutesUnit = " min";
const glyphs = [
  ..."0123456789:",
  "as of",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
  "Sun",
  minutesUnit,
];

export async function glyphStrip(): Promise<string> {
  return String(
    await html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${raw(frameStyle)}
${raw(glyphStyle)}
body { display: flex; align-items: flex-start; }
</style>
</head>
<body>${glyphs.map((glyph) => html`<b class="glyph${glyph === minutesUnit ? " unit" : ""}" data-stop>${glyph}</b>`)}</body>
</html>
`,
  );
}

export type DishStep = { recipe: RecipeDocument; step: Step };
// stepsDone and roundsDone are the current dish's; stepNumber and stepCount are the whole session's.
export type StepView = {
  current: DishStep;
  multiplier: number;
  stepsDone: string[];
  roundsDone: number;
  stepNumber: number;
  stepCount: number;
  upcoming: DishStep[];
  // The walk-away steps under way, less those that current comes after.
  waiting: DishStep[];
  follows?: DishStep;
  lastDone?: DishStep;
  isBatchSession: boolean;
  canGoBack: boolean;
};

function sessionHead(
  { current, multiplier, roundsDone, stepNumber, stepCount, canGoBack }: StepView,
  middleLabel: string,
) {
  const rounds = roundCount(current.step, multiplier);
  return html`<div class="head"><b>${current.recipe.source.name.romaji}</b><span class="${rounds > 1 && "rounds"}">${rounds > 1 && html`<b>Round ${roundsDone + 1} of ${rounds}</b><br>`}step ${stepNumber} of ${stepCount}</span></div>
${keyLabels({ left: canGoBack ? "Back" : undefined, middle: middleLabel, right: "Next" })}`;
}

export function stepUnfitMessage(recipeId: string, stepId: string) {
  return `${recipeId} step ${stepId} doesn't fit at ${smallestFontPx} px`;
}

export async function stepScreen(
  view: StepView,
  ingredientByKey: (key: string) => Ingredient | undefined,
  secondName?: keyof LocalNames,
): Promise<string> {
  const { multiplier, stepsDone, waiting, follows, lastDone, isBatchSession } = view;
  const { recipe, step: current } = view.current;
  const [next, then] = view.upcoming;
  const { ingredients, steps } = recipe.source;
  const withItsDish = (word: string, dishStep: DishStep) =>
    dishStep.recipe.id === recipe.id ? word : `${word} · ${dishStep.recipe.source.name.romaji}`;
  const listItems = current.inputs.map((input) => {
    const line = ingredients.find(({ id }) => id === input);
    if (line === undefined) {
      return isBatchSession
        ? html`<li class="earlier">from: ${steps.find(({ id }) => id === input)?.text}</li>`
        : html`<li>from step ${stepsDone.indexOf(input) + 1}</li>`;
    }
    const label = ingredientLabel(line, ingredientByKey, multiplier, secondName);
    return html`<li>${label}${line.note && `, ${line.note}`}</li>`;
  });
  const minutesAndCue = ({ timer, doneCue }: Step) => [timer && minutesText(timer), doneCue];
  const keepsTextAttribute = isBatchSession && raw(`data-keeps-text-px="${nextLinePx}"`);
  const equipment = equipmentWithHeat(current);
  const details = [equipment && html`In: <i>${equipment}</i>`, ...minutesAndCue(current)].filter(
    Boolean,
  );
  return String(
    await html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${raw(frameStyle)}
body { display: flex; flex-direction: column; }
${raw(sessionHeadStyle)}
.now { flex: 1; overflow: hidden; padding: 16px 16px 12px; }
.after { margin-bottom: 10px; font-size: 22px; line-height: 1.3; }
.text { font-size: ${largestStepPx}px; font-weight: bold; line-height: 1.15; }
.details { margin-top: 10px; font-size: 22px; line-height: 1.3; }
ul { list-style: none; columns: 2; column-gap: 24px; margin-top: 12px; font-size: 22px; line-height: 1.3; overflow-wrap: anywhere; }
li { break-inside: avoid; padding-left: 1em; text-indent: -1em; }
.next { margin-top: 16px; font-size: ${nextLinePx}px; line-height: 1.3; }
.next, .done, .earlier, .others { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.waiting { flex: none; padding: 0 16px 10px; font-size: 22px; line-height: 1.3; }
.waiting span { white-space: nowrap; }
.done { height: 48px; flex: none; padding: 0 16px; border-top: 1px solid #000; font-size: 18px; line-height: 47px; }
${raw(secondNameStyle)}
</style>
</head>
<body>
${sessionHead(view, "Grid")}
<div class="now">
${follows && html`<p class="after${follows.recipe.id !== recipe.id && " others"}"><b>${withItsDish("After the wait", follows)}:</b> ${minutesAndCue(follows.step).filter(Boolean).join(" · ")}</p>`}
<div class="text">${current.text}</div>
${details.length > 0 && html`<p class="details">${details.map((detail, position) => html`${position > 0 && " · "}${detail}`)}</p>`}
<ul>${listItems}</ul>
${next && html`<p class="next" data-spare="2" ${keepsTextAttribute}><b>${withItsDish("Next", next)}:</b> ${next.step.text}</p>`}
${then && html`<p class="next" data-spare="1" ${keepsTextAttribute}><b>${withItsDish("Then", then)}:</b> ${then.step.text}</p>`}
</div>
${waiting.length > 0 && html`<p class="waiting" data-spare="3"><b>Waiting:</b> ${waiting.map((dishStep, position) => html`${position > 0 && " · "}<span>${dishStep.recipe.source.name.romaji}${dishStep.step.timer && `, ${minutesText(dishStep.step.timer)}`}</span>`)}</p>`}
${lastDone && html`<div class="done">${withItsDish("Done", lastDone)}: ${lastDone.step.text}</div>`}
${shrinkToFit(".now", ".text", stepUnfitMessage(recipe.id, current.id))}
${showSecondNames(".now")}
</body>
</html>
`,
  );
}

export async function gridScreen(
  view: StepView,
  ingredientByKey: (key: string) => Ingredient | undefined,
): Promise<string> {
  const { current, multiplier, stepsDone } = view;
  const grid = processGrid(current.recipe, ingredientByKey, {
    multiplier,
    stepsDone,
    currentStepId: current.step.id,
  });
  return String(
    await html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${raw(frameStyle)}
body { display: flex; flex-direction: column; }
${raw(sessionHeadStyle)}
${raw(gridStyle)}
</style>
</head>
<body>
${sessionHead(view, "Step")}
<div class="grid-wrap">${grid}</div>
${fitGrid()}
</body>
</html>
`,
  );
}
