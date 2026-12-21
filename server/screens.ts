import { html, raw } from "hono/html";
import {
  homeLine,
  type Leftover,
  type LeftoverPress,
  pressesOffered,
  putAwayPresses,
  weekday,
} from "./leftovers.ts";
import type { Ingredient, IngredientLine, RecipeDocument, Step } from "./recipe.ts";
import { roundCount, scaledQuantity } from "./scaling.ts";
import type { PlanEntry, Session, SessionTimer } from "./store.ts";
import { type Gloss, glosses, type HeldEntry } from "./vocabulary.ts";

export const smallestFontPx = 18;
export const largestStepPx = 39;

const frameStyle = `* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 800px; height: 480px; overflow: hidden; background: #fff; color: #000; font-family: "DejaVu Sans"; }`;

function shrinkToFit(boxSelector: string, textSelector: string, unfitMessage?: string) {
  return raw(`<script>
{ // the renderer reuses one page, so a top-level const would already be declared on the next frame
  const box = document.querySelector("${boxSelector}");
  const text = document.querySelector("${textSelector}");
  let sizePx = parseFloat(getComputedStyle(text).fontSize);
  for (; box.scrollHeight > box.clientHeight && sizePx > ${smallestFontPx}; sizePx--) {
    text.style.fontSize = (sizePx - 1) + "px";
  }
  document.documentElement.dataset.settledPx = sizePx;
  if (box.scrollHeight > box.clientHeight) {
    document.documentElement.dataset.clipped = "";
    ${unfitMessage === undefined ? "" : `document.documentElement.dataset.unfit = ${JSON.stringify(unfitMessage).replaceAll("<", "\\u003c")};`}
  }
}
</script>`);
}

function hideOverflowingRows(boxSelector: string, rowSelector: string, moreSelector: string) {
  return raw(`<script>
{
  const box = document.querySelector("${boxSelector}");
  const rows = [...document.querySelectorAll("${rowSelector}")];
  const more = document.querySelector("${moreSelector}");
  for (let hidden = 1; box.scrollHeight > box.clientHeight && hidden <= rows.length; hidden++) {
    rows[rows.length - hidden].remove();
    more.hidden = false;
    more.textContent = "+" + hidden + " more";
  }
}
</script>`);
}

export const mostPlannedOnHome = 4;

function multiplierBadge(multiplier: number) {
  return multiplier > 1 && html` <span class="multiplier">×${multiplier}</span>`;
}

export async function home(
  [firstPlanned, ...laterPlanned]: PlanEntry[],
  plannedHiddenCount: number,
  leftovers: Leftover[],
  today: string,
  batteryLow: boolean,
): Promise<string> {
  const plannedRows = laterPlanned.map(
    ({ recipe, multiplier }) =>
      html`<li data-stop><b>${recipe.source.name.romaji}</b>${multiplierBadge(multiplier)} · ${recipe.source.name.english}</li>`,
  );
  const leftoverRows = leftovers.map(
    (leftover) =>
      html`<li class="leftover" data-stop><b>${leftover.dish}</b> · ${homeLine(leftover, today)}</li>`,
  );
  return String(
    await html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${raw(frameStyle)}
body { display: flex; flex-direction: column; }
.plan { padding: 20px 24px 14px; border-bottom: 2px solid #000; }
.label { font-size: 20px; line-height: 1.3; }
h1 { font-size: 39px; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.multiplier { background: #000; color: #fff; padding: 0 8px; }
.english { font-size: 24px; line-height: 1.3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.plan ul { margin-top: 3px; }
.leftovers { flex: 1; min-height: 0; overflow: hidden; padding: 14px 24px; }
ul { list-style: none; font-size: 24px; line-height: 1.4; }
li { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.foot { min-height: 48px; display: flex; align-items: center; justify-content: space-between; padding: 10px 24px; border-top: 2px solid #000; font-size: 20px; line-height: 1.3; }
.battery { background: #000; color: #fff; padding: 0 8px; }
</style>
</head>
<body>
<div class="plan">
${
  firstPlanned
    ? html`<div class="label">Planned</div>
<div data-stop>
<h1>${firstPlanned.recipe.source.name.romaji}${multiplierBadge(firstPlanned.multiplier)}</h1>
<div class="english">${firstPlanned.recipe.source.name.english}</div>
</div>
${plannedRows.length > 0 && html`<ul>${plannedRows}${plannedHiddenCount > 0 && html`<li>+${plannedHiddenCount} more</li>`}</ul>`}`
    : html`<h1>Plan on the phone</h1>`
}
</div>
<div class="leftovers">
${leftoverRows.length > 0 && html`<div class="label">Leftovers</div><ul>${leftoverRows}<li class="more" hidden></li></ul>`}
</div>
${(firstPlanned || batteryLow) && html`<div class="foot"><span>${batteryLow && html`<b class="battery">Low battery: charge me</b>`}</span>${firstPlanned && html`<b>Next: start</b>`}</div>`}
${leftoverRows.length > 0 && hideOverflowingRows(".leftovers", ".leftover", ".more")}
</body>
</html>
`,
  );
}

export function putAway(leftover: Leftover): Promise<string> {
  return leftoverScreen("Put away", leftover, putAwayPresses);
}

export function leftoverDetail(leftover: Leftover): Promise<string> {
  const label = leftover.frozenOn === undefined ? "In the fridge" : "In the freezer";
  return leftoverScreen(label, leftover, pressesOffered(leftover));
}

async function leftoverScreen(
  label: string,
  leftover: Leftover,
  presses: LeftoverPress[],
): Promise<string> {
  const dates =
    leftover.frozenOn === undefined
      ? html`<p class="eat-by">Eat by <b>${weekday(leftover.eatBy)}</b></p>`
      : html`<p class="eat-by">Frozen <b>${weekday(leftover.frozenOn)}</b></p>`;
  const pressBoxes = presses.map(
    (press) => html`<b class="press" data-stop>${press[0].toUpperCase()}${press.slice(1)}</b>`,
  );
  return String(
    await html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${raw(frameStyle)}
body { padding: 48px 40px; }
.label { font-size: 24px; line-height: 1.3; }
h1 { font-size: 39px; line-height: 1.15; margin-top: 8px; overflow-wrap: anywhere; }
.eat-by { font-size: 39px; line-height: 1.15; margin-top: 40px; }
.cooked { font-size: 24px; line-height: 1.3; margin-top: 12px; }
.presses { position: absolute; left: 40px; bottom: 40px; display: flex; gap: 24px; }
.press { border: 2px solid #000; padding: 10px 24px; font-size: 28px; line-height: 1.2; }
</style>
</head>
<body>
<div class="label">${label}</div>
<h1>${leftover.dish}</h1>
${dates}
<p class="cooked">Cooked ${weekday(leftover.cookedOn)}</p>
<div class="presses">${pressBoxes}</div>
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
  const unit = ingredient?.units?.[line.unit ?? ""]?.label ?? line.unit;
  return unit && unit !== "pc" ? `${quantity} ${unit}` : quantity;
}

function shownIngredient(
  line: IngredientLine,
  ingredientByKey: (key: string) => Ingredient | undefined,
  multiplier: number,
  showShelfName: boolean,
) {
  const ingredient = ingredientByKey(line.ingredientKey);
  const name = ingredient?.name ?? line.ingredientKey;
  const shelfName = ingredient?.owner?.shelfName;
  const quantityText = quantityLabel(line, ingredient, multiplier);
  return showShelfName && shelfName && shelfName.toLowerCase() !== name.toLowerCase()
    ? { quantityText, name: shelfName, showsShelfName: true }
    : { quantityText, name, showsShelfName: false };
}

function ingredientLabel(
  line: IngredientLine,
  ingredientByKey: (key: string) => Ingredient | undefined,
  multiplier = 1,
  { showShelfName = false } = {},
) {
  const { quantityText, name, showsShelfName } = shownIngredient(
    line,
    ingredientByKey,
    multiplier,
    showShelfName,
  );
  return html`<b>${quantityText}</b> ${showsShelfName ? html`<i>${name}</i>` : name}`;
}

function withLocalWords(text: string, stepGlosses: Gloss[], textIndex: number, startsAt: number) {
  const pieces = [];
  let pieceStart = 0;
  for (const gloss of stepGlosses) {
    if (!("localWord" in gloss) || gloss.textIndex !== textIndex) continue;
    const wordEndInText = gloss.wordEnd - startsAt;
    if (wordEndInText <= pieceStart || wordEndInText > text.length) continue;
    pieces.push(
      html`${text.slice(pieceStart, wordEndInText)} (<i class="local-word" data-stop>${gloss.localWord}</i>)`,
    );
    pieceStart = wordEndInText;
  }
  return [...pieces, text.slice(pieceStart)];
}

const equipmentName = (kind: string) => kind.replaceAll("-", " ");

function stepsInDisplayOrder({ steps, displayOrder }: RecipeDocument["source"]) {
  const stepById = new Map(steps.map((step) => [step.id, step]));
  return displayOrder.flatMap((id) => stepById.get(id) ?? []);
}

function processGrid(
  { source }: RecipeDocument,
  ingredientByKey: (key: string) => Ingredient | undefined,
  { multiplier = 1, stepsDone = [] as string[], currentStepId = "" } = {},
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
    const label = ingredientLabel(row, ingredientByKey, multiplier, { showShelfName: true });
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

function getOutLine({ source, additions }: RecipeDocument) {
  const equipment = stepsInDisplayOrder(source).flatMap((step) => step.equipment ?? []);
  const items = [...new Set(equipment)].map(equipmentName).concat(additions.utensils ?? []);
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

function fitGrid(afterFit = "") {
  return raw(`<script>
{
  const wrap = document.querySelector(".grid-wrap");
  const table = wrap.querySelector("table");
  let gridPx = 0;
  for (let sizePx = ${largestGridPx}; sizePx >= ${smallestMeasuredGridPx} && gridPx === 0; sizePx--) {
    wrap.style.fontSize = sizePx + "px";
    if (table.offsetHeight <= wrap.clientHeight + 1 && table.offsetWidth <= wrap.clientWidth + 1) gridPx = sizePx;
  }
  document.documentElement.dataset.gridPx = gridPx;
  ${afterFit}
}
</script>`);
}

function showGridWhereItFits() {
  return fitGrid(
    `document.body.classList.add(gridPx >= ${gridFloorPx} ? "shows-grid" : "shows-list");`,
  );
}

export async function sessionStart(
  { recipe, multiplier }: PlanEntry,
  ingredientByKey: (key: string) => Ingredient | undefined,
): Promise<string> {
  const { name, reference, ingredients } = recipe.source;
  const listItems = ingredients.map(
    (line) => html`<li>${ingredientLabel(line, ingredientByKey, multiplier)}</li>`,
  );
  const credit = html`${reference.author} · ${reference.series}, day ${reference.day}`;
  const foot = html`<div class="foot"><span>${getOutLine(recipe)}</span><b>Next: start</b></div>`;
  return String(
    await html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${raw(frameStyle)}
.start { height: 100%; display: flex; flex-direction: column; }
.shows-grid .list-start, .shows-list .grid-start { display: none; }
.multiplier { background: #000; color: #fff; padding: 0 8px; }
.foot { display: flex; align-items: center; justify-content: space-between; gap: 24px; border-top: 2px solid #000; font-size: 20px; line-height: 1.3; }
.foot b { white-space: nowrap; }
.head { min-height: 40px; flex: none; display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; column-gap: 16px; padding: 6px 12px; border-bottom: 2px solid #000; font-size: 20px; }
.head .credit { font-size: 16px; }
${raw(gridStyle)}
.grid-start .foot { min-height: 40px; padding: 4px 12px; }
.dish { padding: 20px 24px 14px; border-bottom: 2px solid #000; }
h1 { font-size: 39px; line-height: 1.15; }
.english { font-size: 24px; line-height: 1.3; }
.dish .credit { font-size: 18px; line-height: 1.3; margin-top: 8px; }
.ingredients { flex: 1; min-height: 0; overflow: hidden; padding: 14px 24px; font-size: 22px; line-height: 1.3; }
ul { list-style: none; columns: 3; column-gap: 24px; overflow-wrap: anywhere; }
li { break-inside: avoid; padding-left: 1em; text-indent: -1em; }
.list-start .foot { min-height: 48px; padding: 10px 24px; }
</style>
</head>
<body>
<div class="start grid-start">
<div class="head"><span><b>${name.romaji}</b>${multiplierBadge(multiplier)} · ${name.english}</span><span class="credit">${credit}</span></div>
<div class="grid-wrap">${processGrid(recipe, ingredientByKey, { multiplier })}</div>
${foot}
</div>
<div class="start list-start">
<div class="dish">
<h1>${name.romaji}${multiplierBadge(multiplier)}</h1>
<div class="english">${name.english}</div>
<div class="credit">${credit}</div>
</div>
<div class="ingredients"><ul>${listItems}</ul></div>
${foot}
</div>
${showGridWhereItFits()}
${shrinkToFit(".ingredients", ".ingredients")}
</body>
</html>
`,
  );
}

const sessionHeadStyle = `.head { height: 40px; flex: none; display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 0 16px; border-bottom: 2px solid #000; font-size: 20px; white-space: nowrap; }
.head b { overflow: hidden; text-overflow: ellipsis; }`;

const glyphStyle = `.glyph { display: inline-block; font-size: 20px; line-height: 24px; font-weight: bold; white-space: pre; }
.unit { font-weight: normal; }`;

const timerStripStyle = `${glyphStyle}
.timers { height: 36px; flex: none; display: flex; align-items: center; gap: 32px; padding: 0 16px; border-bottom: 2px solid #000; font-size: 20px; line-height: 24px; white-space: nowrap; }
.timer { min-width: 0; display: flex; gap: 8px; }
.timer > * { flex: none; }
.timer > .timed-step { flex: initial; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
[data-timer-slot] { visibility: hidden; display: inline-grid; }
[data-timer-slot] > * { grid-area: 1 / 1; }`;

const minutesUnit = " min";
const widestEndTime = "00:00";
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

function stepNumber({ displayOrder }: RecipeDocument["source"], stepId: string) {
  return displayOrder.indexOf(stepId) + 1;
}

function timerStrip({ source }: RecipeDocument, runningTimers: SessionTimer[], current: Step) {
  const timerItems = runningTimers.map((timer) => {
    const timedStep = source.steps.find((step) => step.id === timer.stepId);
    const widestMinutes = "0".repeat(String(Math.ceil(timedStep?.timer?.minutes ?? 0)).length);
    return html`<span class="timer"><b>${current.inputs.includes(timer.stepId) && "after "}step ${stepNumber(source, timer.stepId)}</b><span class="timed-step">${timedStep?.text}</span><b class="glyph" data-timer-slot="${timer.endsAtUnixSeconds}"><span>${widestMinutes}<span class="unit">${minutesUnit}</span></span><span>${widestEndTime}</span></b></span>`;
  });
  return timerItems.length > 0 && html`<div class="timers">${timerItems}</div>`;
}

function sessionHead(
  { source }: RecipeDocument,
  { stepsDone, roundsDone }: Session,
  current: Step,
  multiplier: number,
  keyHint?: string,
) {
  const rounds = roundCount(current, multiplier);
  return html`<div class="head"><b>${source.name.romaji}</b><span>${rounds > 1 && html`<b>Round ${roundsDone + 1} of ${rounds}</b> · `}step ${stepsDone.length + 1} of ${source.steps.length}${keyHint && html` · <b>${keyHint}</b>`}</span></div>`;
}

export function stepUnfitMessage(recipeId: string, stepId: string) {
  return `${recipeId} step ${stepId} doesn't fit at ${smallestFontPx} px`;
}

export async function stepScreen(
  recipe: RecipeDocument,
  session: Session,
  multiplier: number,
  [current, next, then]: Step[],
  ingredientByKey: (key: string) => Ingredient | undefined,
  vocabulary: HeldEntry[],
  timersDone: SessionTimer[],
): Promise<{ screen: string; glossedEntries: HeldEntry[] }> {
  const { stepsDone } = session;
  const { ingredients, steps } = recipe.source;
  const lastDone = steps.find((step) => step.id === stepsDone.at(-1));
  const shownLines = current.inputs.flatMap((input) =>
    ingredients
      .filter((line) => line.id === input)
      .map((line) => {
        const shown = shownIngredient(line, ingredientByKey, multiplier, true);
        const noteText = line.note ? `, ${line.note}` : "";
        const text = `${shown.quantityText} ${shown.name}${noteText}`;
        return { ...line, ...shown, noteText, text };
      }),
  );
  const rungSteps = timersDone.flatMap((timer) => steps.filter((step) => step.id === timer.stepId));
  const stepTexts = [...rungSteps.map((step) => step.doneCue ?? step.text), current.text];
  const stepGlosses = glosses(vocabulary, stepTexts, shownLines);
  const glossed = (text: string, textIndex: number, startsAt = 0) =>
    withLocalWords(text, stepGlosses, textIndex, startsAt);
  const howTos = stepGlosses.flatMap((gloss) =>
    "howTo" in gloss
      ? html`<p class="how-to" data-stop><i><b>${gloss.label}:</b> ${gloss.howTo}</i></p>`
      : [],
  );
  const stopRank = (gloss: Gloss) =>
    "howTo" in gloss ? 1 : gloss.textIndex < stepTexts.length ? 0 : 2;
  // the order the [data-stop] glosses take in the document below
  const glossedEntries = stepGlosses
    .toSorted((first, second) => stopRank(first) - stopRank(second))
    .map((gloss) => gloss.entry);
  const listItems = current.inputs.map((input) => {
    const lineIndex = shownLines.findIndex((line) => line.id === input);
    if (lineIndex < 0) return html`<li>from step ${stepsDone.indexOf(input) + 1}</li>`;
    const { quantityText, name, showsShelfName, noteText } = shownLines[lineIndex];
    const textIndex = stepTexts.length + lineIndex;
    const nameStart = quantityText.length + 1;
    const glossedName = glossed(name, textIndex, nameStart);
    return html`<li><b>${glossed(quantityText, textIndex)}</b> ${showsShelfName ? html`<i>${glossedName}</i>` : glossedName}${glossed(noteText, textIndex, nameStart + name.length)}</li>`;
  });
  const equipment = (current.equipment ?? []).map(equipmentName);
  const banners = rungSteps.map(
    (step, textIndex) =>
      html`<div class="timer-done"><b>Timer done · step ${stepNumber(recipe.source, step.id)}:</b> ${glossed(step.doneCue ?? step.text, textIndex)}</div>`,
  );
  const runningTimers = (session.timers ?? []).filter((timer) => !timersDone.includes(timer));
  const screen = String(
    await html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${raw(frameStyle)}
body { display: flex; flex-direction: column; }
${raw(sessionHeadStyle)}
${raw(timerStripStyle)}
.now { flex: 1; overflow: hidden; padding: 16px 16px 12px; }
.timer-done { flex: none; padding: 6px 16px; background: #000; color: #fff; font-size: 22px; line-height: 1.3; }
.text { font-size: ${largestStepPx}px; font-weight: bold; line-height: 1.15; }
.how-to, .equipment { margin-top: 10px; font-size: 22px; line-height: 1.3; }
ul { list-style: none; columns: 2; column-gap: 24px; margin-top: 12px; font-size: 22px; line-height: 1.3; overflow-wrap: anywhere; }
li { break-inside: avoid; padding-left: 1em; text-indent: -1em; }
.local-word { white-space: nowrap; }
.next { margin-top: 16px; font-size: 22px; line-height: 1.3; }
.next, .done { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.done { height: 48px; flex: none; padding: 0 16px; border-top: 1px solid #000; font-size: 18px; line-height: 47px; }
</style>
</head>
<body>
${sessionHead(recipe, session, current, multiplier)}
${timerStrip(recipe, runningTimers, current)}
${banners}
<div class="now">
<div class="text">${glossed(current.text, rungSteps.length)}</div>
${howTos}
${equipment.length > 0 && html`<p class="equipment">In: <i>${equipment.join(", ")}</i></p>`}
<ul>${listItems}</ul>
${next && html`<p class="next"><b>Next:</b> ${next.text}</p>`}
${then && html`<p class="next"><b>Then:</b> ${then.text}</p>`}
</div>
${lastDone && html`<div class="done">Done: ${lastDone.text}</div>`}
${shrinkToFit(".now", ".text", stepUnfitMessage(recipe.id, current.id))}
</body>
</html>
`,
  );
  return { screen, glossedEntries };
}

export async function gridScreen(
  recipe: RecipeDocument,
  session: Session,
  multiplier: number,
  current: Step,
  ingredientByKey: (key: string) => Ingredient | undefined,
): Promise<string> {
  const grid = processGrid(recipe, ingredientByKey, {
    multiplier,
    stepsDone: session.stepsDone,
    currentStepId: current.id,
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
${raw(timerStripStyle)}
${raw(gridStyle)}
</style>
</head>
<body>
${sessionHead(recipe, session, current, multiplier, "Grid: back")}
${timerStrip(recipe, session.timers ?? [], current)}
<div class="grid-wrap">${grid}</div>
${fitGrid()}
</body>
</html>
`,
  );
}
