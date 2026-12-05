// PROTOTYPE (#76), never merged: the process grid as session start, beside today's.
import type { Ingredient, IngredientLine, RecipeDocument } from "../../server/recipe.ts";

type IngredientByKey = (key: string) => Ingredient | undefined;

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);

export const typeMillimetres = (fontPx: number) => (fontPx / 124) * 25.4;

const frameStyle = `* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 800px; height: 480px; overflow: hidden; background: #fff; color: #000; font-family: "DejaVu Sans"; }
body { display: flex; flex-direction: column; }
.grid-wrap { flex: 1; min-height: 0; overflow: hidden; margin: 4px; }
table { border-collapse: collapse; width: 100%; height: 100%; line-height: 1.1; }
td { border: 1px solid #000; padding: 0.1em 0.3em; vertical-align: middle; }
td.ingredient { white-space: nowrap; width: 1%; }
td.ingredient b { font-family: "DejaVu Sans Mono"; }
td.fill { border: none; padding: 0; background: linear-gradient(#000, #000) center / 100% 1px no-repeat; }
td.step { font-weight: bold; }
td.step i { font-style: normal; font-family: "DejaVu Sans Mono"; font-size: 0.8em; border: 1px solid currentColor; padding: 0 0.2em; margin-right: 0.3em; }
td.root { border-width: 3px; }
td.done { font-weight: normal; }
.done-strike td.done { background: linear-gradient(#000, #000) center / 100% 2px no-repeat; }
.done-shade td.done { background: url("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAYAAABWKLW/AAAAG0lEQVR4AWNkYGD4DwQMIMD0//9/BhhgYkACAM3OBv8/JnQWAAAAAElFTkSuQmCC") 0 0 / 3px 3px; image-rendering: pixelated; }
td.current { background: #000; color: #fff; }
.head { min-height: 40px; flex: none; display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; column-gap: 16px; padding: 6px 12px; border-bottom: 2px solid #000; font-size: 20px; }
.head .credit { font-size: 16px; }
.foot { height: 40px; flex: none; display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 0 12px; border-top: 2px solid #000; font-size: 20px; white-space: nowrap; }
.adapted { padding: 4px 12px; font-size: 16px; border-bottom: 1px solid #000; }
.adapted b { background: #000; color: #fff; padding: 0 6px; margin-right: 4px; }`;

function quantityLabel(line: IngredientLine, ingredient: Ingredient | undefined) {
  if (line.quantity === undefined) return "";
  const unit = ingredient?.units?.[line.unit ?? ""]?.label ?? line.unit;
  return unit && unit !== "pc" ? `${line.quantity} ${unit}` : `${line.quantity}`;
}

type Cell = { column: number; html: string };

// Cooking for Engineers notation, the layout of prototype/device-ui's gridHTML.
export function gridTable(
  recipe: RecipeDocument,
  ingredientByKey: IngredientByKey,
  stepsDone: string[] = [],
  currentStepId?: string,
): string | undefined {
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
  const root = steps.find((step) => !consumer.has(step.id));
  if (root === undefined || steps.some((step) => step.inputs.length === 0)) return undefined;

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

  const stateOf = (stepId: string) =>
    stepId === currentStepId ? " current" : stepsDone.includes(stepId) ? " done" : "";
  const rows: Cell[][] = rowIngredients.map(() => []);
  rowIngredients.forEach((lineId, row) => {
    const line = lineById.get(lineId) as IngredientLine;
    const ingredient = ingredientByKey(line.ingredientKey);
    const quantity = quantityLabel(line, ingredient);
    const consumerId = consumer.get(lineId) as string;
    const done = stepsDone.includes(consumerId) ? " done" : "";
    rows[row].push({
      column: 0,
      html: `<td class="ingredient${done}">${quantity && `<b>${escape(quantity)}</b> `}${escape(ingredient?.name ?? line.ingredientKey)}</td>`,
    });
    const consumerColumn = column.get(consumerId) as number;
    if (consumerColumn > 1) {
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
    const rootClass = step.id === root.id ? " root" : "";
    rows[first].push({
      column: stepColumn,
      html: `<td class="step${rootClass}${stateOf(step.id)}"${colspan}${rowspan}><i>${number}</i>${escape(step.text)}</td>`,
    });
  }
  return `<table>${rows.map((cells) => `<tr>${cells.sort((left, right) => left.column - right.column).map((cell) => cell.html).join("")}</tr>`).join("")}</table>`;
}

const page = (body: string, fontPx: number) => `<!doctype html>
<html><head><meta charset="utf-8"><style>
${frameStyle}
.grid-wrap { font-size: ${fontPx}px; }
</style></head><body>
${body}
</body></html>`;

function dishHead(recipe: RecipeDocument) {
  const { name, reference } = recipe.source;
  return `<div class="head"><span class="dish"><b>${escape(name.romaji)}</b> · ${escape(name.english)}</span><span class="credit">${escape(reference.author)} · ${escape(reference.series)}, day ${reference.day}</span></div>
${recipe.additions.adaptation ? `<div class="adapted"><b>Adapted</b>${escape(recipe.additions.adaptation)}</div>` : ""}`;
}

export function gridSessionStart(
  recipe: RecipeDocument,
  ingredientByKey: IngredientByKey,
  fontPx: number,
) {
  const utensils = recipe.additions.utensils ?? [];
  return page(
    `${dishHead(recipe)}
<div class="grid-wrap">${gridTable(recipe, ingredientByKey)}</div>
<div class="foot"><span>${utensils.length > 0 ? `Get out: ${escape(utensils.join(" · "))}` : ""}</span><b>Next: start</b></div>`,
    fontPx,
  );
}

export function gridInSession(
  recipe: RecipeDocument,
  ingredientByKey: IngredientByKey,
  fontPx: number,
  stepsDone: string[],
  currentStepId: string,
  doneMark: "strike" | "shade",
) {
  const { name, steps } = recipe.source;
  return page(
    `<div class="head"><b class="dish">${escape(name.romaji)}</b><span>step ${stepsDone.length + 1} of ${steps.length} · Grid: back</span></div>
<div class="grid-wrap done-${doneMark}">${gridTable(recipe, ingredientByKey, stepsDone, currentStepId)}</div>`,
    fontPx,
  );
}

export function titleCard(lines: string[]) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
${frameStyle}
body { justify-content: center; padding: 40px; }
p { font-size: 44px; line-height: 1.2; font-weight: bold; }
p + p { font-size: 30px; font-weight: normal; margin-top: 20px; }
</style></head><body>${lines.map((line) => `<p>${escape(line)}</p>`).join("")}</body></html>`;
}
