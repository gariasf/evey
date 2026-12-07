import { html } from "hono/html";
import type { RecipeDocument } from "./recipe.ts";
import { multipliers, type Plan } from "./store.ts";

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
ul { list-style: none; padding: 0; }
li { border-bottom: 1px solid #ccc; padding: 0.6rem 0; }
summary { cursor: pointer; }
.meta { color: #555; font-size: 0.95rem; }
details form { display: flex; gap: 0.5rem; margin-top: 0.6rem; }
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

export function recipeList(
  recipes: RecipeDocument[],
  plan: Plan | undefined,
  filter: string,
  lastBackup: Date | undefined,
  now: Date,
) {
  const shown = recipes
    .filter(({ source: { name } }) =>
      `${name.english} ${name.romaji}`.toLowerCase().includes(filter.toLowerCase()),
    )
    .sort((first, second) => first.source.name.english.localeCompare(second.source.name.english));
  const items = shown.map(
    ({ id, source: { name, reference }, additions: { batchRating } }) => html`<li><details>
<summary><b>${name.english}</b> ${name.romaji}
<div class="meta">${batchRating && html`${batchRating} · `}<a href="${reference.video}">${reference.series}, day ${reference.day}</a></div></summary>
<form method="post" action="/plan"><input type="hidden" name="recipe" value="${id}">
<select name="multiplier" aria-label="Batch multiplier">${multipliers.map((multiplier) => html`<option value="${multiplier}">×${multiplier}</option>`)}</select>
<button>Plan</button></form>
</details></li>`,
  );
  return page(html`<h1>evey</h1>
<p>${plan ? html`Planned: <b>${plan.recipe.source.name.english}</b> ×${plan.multiplier}` : "Nothing planned"}</p>
<form role="search"><input type="search" name="filter" value="${filter}" aria-label="Filter recipes" placeholder="Filter recipes"><button>Filter</button></form>
<ul>${items}</ul>
${backupLine(lastBackup, now)}`);
}

export function planRefused() {
  return page(html`<h1>Not planned</h1>
<p>That recipe or multiplier isn't one evey knows. The plan is as it was.</p>
<p><a href="/">Back to the recipes</a></p>`);
}
