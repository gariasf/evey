import { html } from "hono/html";
import { type Leftover, phoneDate, pressesOffered } from "./leftovers.ts";
import type { RecipeDocument } from "./recipe.ts";
import {
  type DefaultName,
  type Defaults,
  defaultNames,
  largestDefault,
  multipliers,
  type PlanEntry,
} from "./store.ts";

function page(body: unknown) {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>evey</title>
<style>
body { max-width: 40rem; margin: 0 auto; padding: 1rem; font: 1.1rem/1.4 system-ui, sans-serif; }
input, select, button { font: inherit; padding: 0.4rem 0.6rem; }
form[role="search"] { display: flex; gap: 0.5rem; }
form[role="search"] input { flex: 1; min-width: 0; }
ul, ol { list-style: none; padding: 0; }
.planned { display: flex; gap: 0.5rem; align-items: baseline; }
.planned form { margin-left: auto; }
li { border-bottom: 1px solid #ccc; padding: 0.6rem 0; }
summary { cursor: pointer; }
.meta { color: #555; font-size: 0.95rem; }
details form { display: flex; gap: 0.5rem; margin-top: 0.6rem; }
nav { display: flex; gap: 1rem; }
.presses { display: flex; gap: 0.5rem; margin-top: 0.4rem; }
form.stacked { display: grid; gap: 0.5rem; }
</style>
</head>
<body>
${body}
</body>
</html>
`;
}

const backupStaleMs = 3 * 24 * 60 * 60 * 1000;

function backupLine(lastBackup: Date | undefined, now: Date) {
  if (lastBackup === undefined) return html`<p role="alert"><b>No backup yet.</b></p>`;
  const day = lastBackup.toISOString().slice(0, 10);
  return now.getTime() - lastBackup.getTime() >= backupStaleMs
    ? html`<p role="alert"><b>Backup stale:</b> last pushed ${day}.</p>`
    : html`<p class="meta">Last backup ${day}</p>`;
}

const nav = html`<nav><a href="/">Recipes</a><a href="/leftovers">Leftovers</a></nav>`;

export function recipeList(
  recipes: RecipeDocument[],
  plan: PlanEntry[],
  sessionRunning: boolean,
  filter: string,
  lastBackup: Date | undefined,
  now: Date,
  batteryLow: boolean,
) {
  const shown = recipes
    .filter(({ source: { name } }) =>
      `${name.english} ${name.romaji}`.toLowerCase().includes(filter.toLowerCase()),
    )
    .sort((first, second) => first.source.name.english.localeCompare(second.source.name.english));
  const items = shown.map(
    ({
      id,
      source: { name, reference },
      additions: { batchRating, adaptation },
    }) => html`<li><details>
<summary><b>${name.english}</b> ${name.romaji}
<div class="meta">${batchRating && html`${batchRating} · `}<a href="${reference.video}">${reference.series}, day ${reference.day}</a>${adaptation && html`<br>Adapted: ${adaptation}`}</div></summary>
<form method="post" action="/plan"><input type="hidden" name="recipe" value="${id}">
<select name="multiplier" aria-label="Batch multiplier">${multipliers.map((multiplier) => html`<option value="${multiplier}">×${multiplier}</option>`)}</select>
<button>Plan</button></form>
</details></li>`,
  );
  const plannedItems = plan.map(
    ({ recipe, multiplier }) =>
      html`<li class="planned"><b>${recipe.source.name.english}</b> ×${multiplier}
<form method="post" action="/plan/remove"><input type="hidden" name="recipe" value="${recipe.id}"><button>Remove</button></form></li>`,
  );
  return page(html`${nav}<h1>evey</h1>
${batteryLow && html`<p role="alert"><b>Low battery:</b> charge the terminal.</p>`}
${plannedItems.length > 0 ? html`<h2>Planned</h2><ol>${plannedItems}</ol>` : html`<p>Nothing planned</p>`}
${sessionRunning && html`<form method="post" action="/session/end">Cooking now. <button>End session</button></form>`}
<form role="search"><input type="search" name="filter" value="${filter}" aria-label="Filter recipes" placeholder="Filter recipes"><button>Filter</button></form>
<ul>${items}</ul>
${backupLine(lastBackup, now)}`);
}

export function planRefused() {
  return page(html`<h1>Not planned</h1>
<p>That recipe or multiplier isn't one evey knows. The plan is as it was.</p>
<p><a href="/">Back to the recipes</a></p>`);
}

const defaultLabels: Record<DefaultName, string> = {
  "fallback keep days": "Days a leftover keeps when its recipe gives no keep time",
  "freezer keep months": "Months a freezer leftover keeps",
  "thawed keep days": "Days a thawed leftover keeps",
};

function leftoverItem(leftover: Leftover) {
  const dates =
    leftover.frozenOn === undefined
      ? `cooked ${phoneDate(leftover.cookedOn)} · eat by ${phoneDate(leftover.eatBy)}`
      : `frozen ${phoneDate(leftover.frozenOn)}`;
  const presses = pressesOffered(leftover).map(
    (press) =>
      html`<button name="press" value="${press}">${press[0].toUpperCase()}${press.slice(1)}</button>`,
  );
  return html`<li><b>${leftover.dish}</b>
<div class="meta">${dates}</div>
<form method="post" action="/leftovers/${leftover.id}" class="presses">${presses}</form></li>`;
}

export function leftoversPage(
  leftovers: Leftover[],
  recipes: RecipeDocument[],
  defaults: Defaults,
) {
  const fridge = leftovers.filter((leftover) => leftover.frozenOn === undefined);
  const freezer = leftovers.filter((leftover) => leftover.frozenOn !== undefined);
  const recipeOptions = recipes
    .toSorted((first, second) =>
      first.source.name.english.localeCompare(second.source.name.english),
    )
    .map(({ id, source: { name } }) => html`<option value="${id}">${name.english}</option>`);
  const defaultFields = defaultNames.map(
    (name) =>
      html`<label>${defaultLabels[name]} <input type="number" name="${name}" value="${defaults[name]}" min="1" max="${largestDefault}" step="1" required></label>`,
  );
  return page(html`${nav}<h1>Leftovers</h1>
<h2>Fridge</h2>
${fridge.length > 0 ? html`<ul>${fridge.map(leftoverItem)}</ul>` : html`<p class="meta">Nothing in the fridge.</p>`}
<h2>Freezer</h2>
${freezer.length > 0 ? html`<ul>${freezer.map(leftoverItem)}</ul>` : html`<p class="meta">Nothing in the freezer.</p>`}
<h2>Add a leftover</h2>
<form method="post" action="/leftovers" class="stacked">
<select name="recipe" aria-label="From a recipe"><option value="">From a recipe…</option>${recipeOptions}</select>
<input name="dish" aria-label="Or as free text" placeholder="Or as free text">
<button>Add</button>
</form>
<h2>Defaults</h2>
<form method="post" action="/defaults" class="stacked">
${defaultFields}
<button>Save</button>
</form>`);
}

export function leftoversRefused(message: string) {
  return page(html`<h1>Not changed</h1>
<p>${message}</p>
<p><a href="/leftovers">Back to the leftovers</a></p>`);
}
