// PROTOTYPE (#77), never merged: shelf names, explanations and equipment on the grid and the step screen.
import type { Ingredient, IngredientLine, RecipeDocument, Step } from "../../server/recipe.ts";
import { equipmentName, pictogram } from "./icons.ts";

type IngredientByKey = (key: string) => Ingredient | undefined;

export type Additions = {
  shelfName?: "beside" | "in place";
  localWord?: { word: string; gloss: string };
  howTo?: { word: string; line: string };
  equipment?: "text" | "picture";
  pictureSizePx?: number;
  marker?: "italic" | "box";
  gridBoxes?: boolean;
};

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);

export const typeMillimetres = (fontPx: number) => (fontPx / 124) * 25.4;

const frameStyle = `* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 800px; height: 480px; overflow: hidden; background: #fff; color: #000; font-family: "DejaVu Sans"; }
body { display: flex; flex-direction: column; }
.marker-italic .ours { font-style: italic; }
.marker-box .ours { border: 2px solid #000; padding: 0 0.2em; font-style: normal; }
svg { display: block; flex: none; }
.nowrap { white-space: nowrap; }`;

const gridStyle = `.grid-wrap { flex: 1; min-height: 0; overflow: hidden; margin: 4px; }
table { border-collapse: collapse; width: 100%; height: 100%; line-height: 1.1; }
td { border: 1px solid #000; padding: 0.1em 0.3em; vertical-align: middle; }
td.ingredient { white-space: nowrap; width: 1%; }
td.ingredient b { font-family: "DejaVu Sans Mono"; }
td.fill { border: none; padding: 0; background: linear-gradient(#000, #000) center / 100% 1px no-repeat; }
td.step { font-weight: bold; }
td.step i { font-style: normal; font-family: "DejaVu Sans Mono"; font-size: 0.8em; border: 1px solid currentColor; padding: 0 0.2em; margin-right: 0.3em; }
td.root { border-width: 3px; }
table.boxes td.step { width: 1px; }
.head { min-height: 40px; flex: none; display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; column-gap: 16px; padding: 6px 12px; border-bottom: 2px solid #000; font-size: 20px; }
.head .credit { font-size: 16px; }
.foot { min-height: 40px; flex: none; display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 0 12px; border-top: 2px solid #000; font-size: 20px; white-space: nowrap; }
.get-out { display: flex; align-items: center; gap: 6px; }
.get-out .item { display: flex; align-items: center; gap: 4px; margin-right: 12px; }`;

function quantityLabel(line: IngredientLine, ingredient: Ingredient | undefined) {
  if (line.quantity === undefined) return "";
  const unit = ingredient?.units?.[line.unit ?? ""]?.label ?? line.unit;
  return unit && unit !== "pc" ? `${line.quantity} ${unit}` : `${line.quantity}`;
}

function nameLabel(ingredient: Ingredient | undefined, key: string, additions: Additions) {
  const name = escape(ingredient?.name ?? key);
  const shelfName = ingredient?.owner?.shelfName;
  if (!additions.shelfName || !shelfName || shelfName.toLowerCase() === ingredient?.name.toLowerCase()) {
    return name;
  }
  const ours = `<span class="ours">${escape(shelfName)}</span>`;
  return additions.shelfName === "in place" ? ours : `${name} <span class="nowrap">(${ours})</span>`;
}

function ingredientLabel(line: IngredientLine, ingredientByKey: IngredientByKey, additions: Additions) {
  const ingredient = ingredientByKey(line.ingredientKey);
  const quantity = quantityLabel(line, ingredient);
  return `${quantity && `<b>${escape(quantity)}</b> `}${nameLabel(ingredient, line.ingredientKey, additions)}`;
}

type Cell = { column: number; html: string };

// The layout of #76's gridTable, with ingredient labels that carry shelf names.
function gridTable(recipe: RecipeDocument, ingredientByKey: IngredientByKey, additions: Additions) {
  const { ingredients, steps, displayOrder } = recipe.source;
  const stepById = new Map(steps.map((step) => [step.id, step]));
  const lineById = new Map(ingredients.map((line) => [line.id, line]));
  const consumer = new Map<string, string>();
  for (const step of steps) for (const input of step.inputs) consumer.set(input, step.id);
  const column = new Map<string, number>();
  const columnOf = (stepId: string): number => {
    if (!column.has(stepId)) {
      const inputs = stepById.get(stepId)?.inputs.filter((input) => stepById.has(input)) ?? [];
      column.set(stepId, 1 + Math.max(0, ...inputs.map(columnOf)));
    }
    return column.get(stepId) as number;
  };
  for (const step of steps) columnOf(step.id);
  const root = steps.find((step) => !consumer.has(step.id)) as Step;

  const rowIngredients: string[] = [];
  const span = new Map<string, [number, number]>();
  const walk = (stepId: string) => {
    let first = Number.POSITIVE_INFINITY;
    let last = Number.NEGATIVE_INFINITY;
    for (const input of stepById.get(stepId)?.inputs ?? []) {
      if (lineById.has(input)) {
        rowIngredients.push(input);
        first = Math.min(first, rowIngredients.length - 1);
        last = Math.max(last, rowIngredients.length - 1);
      } else {
        walk(input);
        const [inputFirst, inputLast] = span.get(input) ?? [first, last];
        first = Math.min(first, inputFirst);
        last = Math.max(last, inputLast);
      }
    }
    span.set(stepId, [first, last]);
  };
  walk(root.id);

  const rows: Cell[][] = rowIngredients.map(() => []);
  rowIngredients.forEach((lineId, row) => {
    const line = lineById.get(lineId) as IngredientLine;
    const consumerColumn = column.get(consumer.get(lineId) as string) as number;
    const boxSpan = additions.gridBoxes && consumerColumn > 1 ? ` colspan="${consumerColumn}"` : "";
    rows[row].push({
      column: 0,
      html: `<td class="ingredient"${boxSpan}>${ingredientLabel(line, ingredientByKey, additions)}</td>`,
    });
    if (!additions.gridBoxes && consumerColumn > 1) {
      const colspan = consumerColumn - 1 > 1 ? ` colspan="${consumerColumn - 1}"` : "";
      rows[row].push({ column: 1, html: `<td class="fill"${colspan}></td>` });
    }
  });
  for (const step of steps) {
    const [first, last] = span.get(step.id) as [number, number];
    const stepColumn = column.get(step.id) as number;
    const colspanCount =
      step.id === root.id ? 1 : (column.get(consumer.get(step.id) as string) as number) - stepColumn;
    const colspan = colspanCount > 1 ? ` colspan="${colspanCount}"` : "";
    const rowspan = last > first ? ` rowspan="${last - first + 1}"` : "";
    const number = displayOrder.indexOf(step.id) + 1;
    rows[first].push({
      column: stepColumn,
      html: `<td class="step${step.id === root.id ? " root" : ""}"${colspan}${rowspan}><i>${number}</i>${escape(step.text)}</td>`,
    });
  }
  return `<table${additions.gridBoxes ? ' class="boxes"' : ""}>${rows.map((cells) => `<tr>${cells.sort((left, right) => left.column - right.column).map((cell) => cell.html).join("")}</tr>`).join("")}</table>`;
}

const page = (style: string, bodyClass: string, body: string) => `<!doctype html>
<html><head><meta charset="utf-8"><style>
${frameStyle}
${style}
</style></head><body class="${bodyClass}">
${body}
</body></html>`;

const equipmentOf = (recipe: RecipeDocument) => [
  ...new Set(recipe.source.steps.flatMap((step) => step.equipment ?? []).map(equipmentName)),
];

function getOut(recipe: RecipeDocument, additions: Additions) {
  const utensils = recipe.additions.utensils ?? [];
  const equipment = additions.equipment ? equipmentOf(recipe) : [];
  const items = [...equipment, ...utensils];
  if (items.length === 0) return "";
  if (additions.equipment !== "picture") {
    const equipmentText = equipment.map((item) => `<span class="ours">${escape(item)}</span>`);
    return `<span>Get out: ${[...equipmentText, ...utensils.map(escape)].join(" · ")}</span>`;
  }
  const sizePx = additions.pictureSizePx ?? 36;
  return `<span class="get-out">Get out: ${items.map((item) => `<span class="item">${pictogram(item, sizePx)}${escape(item)}</span>`).join("")}</span>`;
}

export function gridSessionStart(
  recipe: RecipeDocument,
  ingredientByKey: IngredientByKey,
  fontPx: number,
  additions: Additions = {},
) {
  const { name, reference } = recipe.source;
  return page(
    `${gridStyle}\n.grid-wrap { font-size: ${fontPx}px; }`,
    `marker-${additions.marker ?? "italic"}`,
    `<div class="head"><span class="dish"><b>${escape(name.romaji)}</b> · ${escape(name.english)}</span><span class="credit">${escape(reference.author)} · ${escape(reference.series)}, day ${reference.day}</span></div>
<div class="grid-wrap">${gridTable(recipe, ingredientByKey, additions)}</div>
<div class="foot">${getOut(recipe, additions)}<b>Next: start</b></div>`,
  );
}

function stepText(step: Step, additions: Additions) {
  let text = escape(step.text);
  const { localWord } = additions;
  if (localWord) {
    text = text.replace(localWord.word, `${localWord.word} (<span class="ours">${escape(localWord.gloss)}</span>)`);
  }
  return text;
}

function equipmentBlock(step: Step, additions: Additions) {
  const equipment = (step.equipment ?? []).map(equipmentName);
  if (!additions.equipment || equipment.length === 0) return "";
  if (additions.equipment === "text") {
    return `<p class="equipment">In: <span class="ours">${equipment.map(escape).join(", ")}</span></p>`;
  }
  const sizePx = additions.pictureSizePx ?? 48;
  return `<div class="picture">${equipment.map((item) => `<div>${pictogram(item, sizePx)}<span>${escape(item)}</span></div>`).join("")}</div>`;
}

// Today's stepScreen (server/screens.ts), with the additions under test.
export function stepScreen(
  recipe: RecipeDocument,
  stepsDone: string[],
  [current, next, then]: Step[],
  ingredientByKey: IngredientByKey,
  additions: Additions = {},
) {
  const { name, ingredients, steps } = recipe.source;
  const lastDone = steps.find((step) => step.id === stepsDone.at(-1));
  const listItems = current.inputs.map((input) => {
    const line = ingredients.find((ingredientLine) => ingredientLine.id === input);
    if (line === undefined) return `<li>from step ${stepsDone.indexOf(input) + 1}</li>`;
    return `<li>${ingredientLabel(line, ingredientByKey, additions)}${line.note ? `, ${escape(line.note)}` : ""}</li>`;
  });
  const { howTo } = additions;
  return page(
    `.head { height: 40px; flex: none; display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 0 16px; border-bottom: 2px solid #000; font-size: 20px; white-space: nowrap; }
.now { flex: 1; overflow: hidden; padding: 16px 16px 12px; }
.top { display: flex; gap: 16px; align-items: flex-start; }
.text { flex: 1; font-size: 39px; font-weight: bold; line-height: 1.15; }
.picture { display: flex; gap: 12px; font-size: 18px; text-align: center; }
.picture div { display: flex; flex-direction: column; align-items: center; gap: 2px; }
.how-to, .equipment { margin-top: 10px; font-size: 22px; line-height: 1.3; }
.marker-box .how-to .ours, .marker-box li .ours { display: inline-block; text-indent: 0; }
ul { list-style: none; columns: 2; column-gap: 24px; margin-top: 12px; font-size: 22px; line-height: 1.3; overflow-wrap: anywhere; }
li { break-inside: avoid; padding-left: 1em; text-indent: -1em; }
.next { margin-top: 16px; font-size: 22px; line-height: 1.3; }
.next, .done { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.done { height: 48px; flex: none; padding: 0 16px; border-top: 1px solid #000; font-size: 18px; line-height: 47px; }`,
    `marker-${additions.marker ?? "italic"}`,
    `<div class="head"><b>${escape(name.romaji)}</b><span>step ${stepsDone.length + 1} of ${steps.length}</span></div>
<div class="now">
<div class="top"><div class="text">${stepText(current, additions)}</div>${additions.equipment === "picture" ? equipmentBlock(current, additions) : ""}</div>
${howTo ? `<p class="how-to"><span class="ours"><b>${escape(howTo.word)}:</b> ${escape(howTo.line)}</span></p>` : ""}
${additions.equipment === "text" ? equipmentBlock(current, additions) : ""}
<ul>${listItems.join("")}</ul>
${next ? `<p class="next"><b>Next:</b> ${escape(next.text)}</p>` : ""}
${then ? `<p class="next"><b>Then:</b> ${escape(then.text)}</p>` : ""}
</div>
${lastDone ? `<div class="done">Done: ${escape(lastDone.text)}</div>` : ""}`,
  );
}

export function pictureLadder(names: string[], sizes: number[]) {
  const rows = names
    .map((item) => `<tr><th>${escape(item)}</th>${sizes.map((size) => `<td>${pictogram(item, size)}</td>`).join("")}</tr>`)
    .join("");
  return page(
    `table { border-collapse: collapse; margin: 0 12px; }
th { text-align: left; font-size: 20px; font-weight: normal; padding-right: 16px; white-space: nowrap; }
td { padding: 1px 14px; vertical-align: middle; }
thead th { font-size: 18px; text-align: center; padding: 4px 0; }`,
    "",
    `<table><thead><tr><th></th>${sizes.map((size) => `<th>${size} px · ${typeMillimetres(size).toFixed(1)} mm</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>`,
  );
}

export function titleCard(lines: string[]) {
  return page(
    `body { justify-content: center; padding: 40px; }
p { font-size: 44px; line-height: 1.2; font-weight: bold; }
p + p { font-size: 30px; font-weight: normal; margin-top: 20px; }`,
    "",
    lines.map((line) => `<p>${escape(line)}</p>`).join(""),
  );
}
