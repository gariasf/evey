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
import type { Plan, Session } from "./store.ts";

const smallestFontPx = 18;

const frameStyle = `* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 800px; height: 480px; overflow: hidden; background: #fff; color: #000; font-family: "DejaVu Sans"; }`;

function shrinkToFit(boxSelector: string, textSelector: string, unfitMessage?: string) {
  return raw(`<script>
{ // the renderer reuses one page, so a top-level const would already be declared on the next frame
  const box = document.querySelector("${boxSelector}");
  const text = document.querySelector("${textSelector}");
  for (let sizePx = parseFloat(getComputedStyle(text).fontSize); box.scrollHeight > box.clientHeight && sizePx > ${smallestFontPx}; sizePx--) {
    text.style.fontSize = (sizePx - 1) + "px";
  }
  ${unfitMessage === undefined ? "" : `if (box.scrollHeight > box.clientHeight) document.documentElement.dataset.unfit = ${JSON.stringify(unfitMessage).replaceAll("<", "\\u003c")};`}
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

export async function home(
  plan: Plan | undefined,
  leftovers: Leftover[],
  today: string,
  batteryLow: boolean,
): Promise<string> {
  const rows = leftovers.map(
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
  plan
    ? html`<div class="label">Planned</div>
<h1>${plan.recipe.source.name.romaji}${plan.multiplier > 1 && html` <span class="multiplier">×${plan.multiplier}</span>`}</h1>
<div class="english">${plan.recipe.source.name.english}</div>`
    : html`<h1>Plan on the phone</h1>`
}
</div>
<div class="leftovers">
${rows.length > 0 && html`<div class="label">Leftovers</div><ul>${rows}<li class="more" hidden></li></ul>`}
</div>
${(plan || batteryLow) && html`<div class="foot"><span>${batteryLow && html`<b class="battery">Low battery: charge me</b>`}</span>${plan && html`<b>Next: start</b>`}</div>`}
${rows.length > 0 && hideOverflowingRows(".leftovers", ".leftover", ".more")}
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

function ingredientLabel(
  line: IngredientLine,
  ingredientByKey: (key: string) => Ingredient | undefined,
  multiplier = 1,
  { showShelfName = false } = {},
) {
  const ingredient = ingredientByKey(line.ingredientKey);
  const name = ingredient?.name ?? line.ingredientKey;
  const shelfName = ingredient?.owner?.shelfName;
  const displayedName =
    showShelfName && shelfName && shelfName.toLowerCase() !== name.toLowerCase()
      ? html`<i>${shelfName}</i>`
      : name;
  return html`<b>${quantityLabel(line, ingredient, multiplier)}</b> ${displayedName}`;
}

export async function sessionStart(
  { recipe, multiplier }: Plan,
  ingredientByKey: (key: string) => Ingredient | undefined,
): Promise<string> {
  const { name, reference, ingredients } = recipe.source;
  const { adaptation, utensils = [] } = recipe.additions;
  const listItems = ingredients.map(
    (line) => html`<li>${ingredientLabel(line, ingredientByKey)}</li>`,
  );
  return String(
    await html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${raw(frameStyle)}
body { display: flex; flex-direction: column; }
.dish { padding: 20px 24px 14px; border-bottom: 2px solid #000; }
h1 { font-size: 39px; line-height: 1.15; }
.multiplier { background: #000; color: #fff; padding: 0 8px; }
.english { font-size: 24px; line-height: 1.3; }
.credit, .adapted { font-size: 18px; line-height: 1.3; margin-top: 8px; }
.adapted b { background: #000; color: #fff; padding: 0 6px; margin-right: 4px; }
.ingredients { flex: 1; min-height: 0; overflow: hidden; padding: 14px 24px; font-size: 22px; line-height: 1.3; }
ul { list-style: none; columns: 3; column-gap: 24px; overflow-wrap: anywhere; }
li { break-inside: avoid; padding-left: 1em; text-indent: -1em; }
.foot { min-height: 48px; display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 10px 24px; border-top: 2px solid #000; font-size: 20px; line-height: 1.3; }
.foot b { white-space: nowrap; }
</style>
</head>
<body>
<div class="dish">
<h1>${name.romaji}${multiplier > 1 && html` <span class="multiplier">×${multiplier}</span>`}</h1>
<div class="english">${name.english}</div>
<div class="credit">${reference.author} · ${reference.series}, day ${reference.day}</div>
${adaptation && html`<div class="adapted"><b>Adapted</b>${adaptation}</div>`}
</div>
<div class="ingredients"><ul>${listItems}</ul></div>
<div class="foot"><span>${utensils.length > 0 && `Get out: ${utensils.join(" · ")}`}</span><b>Next: start</b></div>
${shrinkToFit(".ingredients", ".ingredients")}
</body>
</html>
`,
  );
}

export async function stepScreen(
  recipe: RecipeDocument,
  { stepsDone, roundsDone }: Session,
  multiplier: number,
  [current, next, then]: Step[],
  ingredientByKey: (key: string) => Ingredient | undefined,
): Promise<string> {
  const { name, ingredients, steps } = recipe.source;
  const lastDone = steps.find((step) => step.id === stepsDone.at(-1));
  const rounds = roundCount(current, multiplier);
  const listItems = current.inputs.map((input) => {
    const line = ingredients.find((ingredientLine) => ingredientLine.id === input);
    if (line === undefined) return html`<li>from step ${stepsDone.indexOf(input) + 1}</li>`;
    return html`<li>${ingredientLabel(line, ingredientByKey, multiplier, { showShelfName: true })}${line.note && `, ${line.note}`}</li>`;
  });
  const equipment = (current.equipment ?? []).map((kind) => kind.replaceAll("-", " "));
  return String(
    await html`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${raw(frameStyle)}
body { display: flex; flex-direction: column; }
.head { height: 40px; flex: none; display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 0 16px; border-bottom: 2px solid #000; font-size: 20px; white-space: nowrap; }
.head b { overflow: hidden; text-overflow: ellipsis; }
.now { flex: 1; overflow: hidden; padding: 16px 16px 12px; }
.text { font-size: 39px; font-weight: bold; line-height: 1.15; }
.equipment { margin-top: 10px; font-size: 22px; line-height: 1.3; }
ul { list-style: none; columns: 2; column-gap: 24px; margin-top: 12px; font-size: 22px; line-height: 1.3; overflow-wrap: anywhere; }
li { break-inside: avoid; padding-left: 1em; text-indent: -1em; }
.next { margin-top: 16px; font-size: 22px; line-height: 1.3; }
.next, .done { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.done { height: 48px; flex: none; padding: 0 16px; border-top: 1px solid #000; font-size: 18px; line-height: 47px; }
</style>
</head>
<body>
<div class="head"><b>${name.romaji}</b><span>${rounds > 1 && html`<b>Round ${roundsDone + 1} of ${rounds}</b> · `}step ${stepsDone.length + 1} of ${steps.length}</span></div>
<div class="now">
<div class="text">${current.text}</div>
${equipment.length > 0 && html`<p class="equipment">In: <i>${equipment.join(", ")}</i></p>`}
<ul>${listItems}</ul>
${next && html`<p class="next"><b>Next:</b> ${next.text}</p>`}
${then && html`<p class="next"><b>Then:</b> ${then.text}</p>`}
</div>
${lastDone && html`<div class="done">Done: ${lastDone.text}</div>`}
${shrinkToFit(".now", ".text", `${recipe.id} step ${current.id} doesn't fit at ${smallestFontPx} px`)}
</body>
</html>
`,
  );
}
