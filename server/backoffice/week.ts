// Week: the alerts, what is cooking, the plan, the leftovers and the recipe picker, with the routes
// their controls post to.
import { Hono } from "hono";
import { html } from "hono/html";
import type { Clock } from "../clock.ts";
import { dayOf, type Leftover, leftoverPresses, phoneDate, pressesOffered } from "../leftovers.ts";
import { multipliers, type Store } from "../store.ts";
import { chipMinutes, timeToEatingLabel, timeToEatingMinutes } from "../time-to-eating.ts";
import { byEnglishName, filterableNames, nameFilter, page, refused } from "./page.ts";

const backupStaleMs = 3 * 24 * 60 * 60 * 1000;

// The − ×N + control of one recipe; a multiplier of 0 is a recipe that is not planned.
function stepper(recipeId: string, multiplier: number) {
  const fewer =
    multiplier === 1
      ? html`<button formaction="/plan/remove" aria-label="Remove from the plan">−</button>`
      : html`<button name="multiplier" value="${multiplier - 1}" aria-label="Once fewer">−</button>`;
  return html`<form method="post" action="/plan" class="stepper"><input type="hidden" name="recipe" value="${recipeId}">
${multiplier > 0 && html`${fewer}<output>×${multiplier}</output>`}
<button name="multiplier" value="${multiplier + 1}" aria-label="${multiplier > 0 ? "Once more" : "Plan"}"${multipliers.includes(multiplier + 1) ? "" : " disabled"}>+</button></form>`;
}

function leftoverLine(leftover: Leftover) {
  const dates =
    leftover.frozenOn === undefined
      ? `cooked ${phoneDate(leftover.cookedOn)} · eat by ${phoneDate(leftover.eatBy)}`
      : `frozen ${phoneDate(leftover.frozenOn)}`;
  const presses = pressesOffered(leftover).map(
    (press) =>
      html`<button name="press" value="${press}">${press[0].toUpperCase()}${press.slice(1)}</button>`,
  );
  return html`<li><span class="line-text"><span class="name">${leftover.dish}</span><span class="quiet">${dates}</span></span>
<form method="post" action="/leftovers/${leftover.id}" class="below-line">${presses}</form></li>`;
}

function weekPage(
  store: Store,
  now: Date,
  lastBackup: Date | undefined,
  withinMinutes: number | undefined,
) {
  const recipes = store.recipes().toSorted(byEnglishName);
  const plan = store.plan(now);
  const leftovers = store.leftovers(dayOf(now));
  const backupDay = lastBackup?.toISOString().slice(0, 10);
  const backupStale =
    lastBackup === undefined || now.getTime() - lastBackup.getTime() >= backupStaleMs;
  const planLines = plan.map(
    ({ recipe, multiplier }) =>
      html`<li class="planned"><span class="line-text"><span class="name">${recipe.source.name.english}</span><span class="quiet">${timeToEatingLabel(recipe)}</span></span>
<form method="post" action="/plan/remove"><input type="hidden" name="recipe" value="${recipe.id}"><button>Remove</button></form>
<div class="below-line">${stepper(recipe.id, multiplier)}</div></li>`,
  );
  const pickerLines = recipes
    .filter((recipe) => withinMinutes === undefined || timeToEatingMinutes(recipe) <= withinMinutes)
    .map(
      (recipe) =>
        html`<li data-name="${filterableNames(recipe)}"><span class="line-text"><span class="name">${recipe.source.name.english}</span><span class="quiet">${timeToEatingLabel(recipe)}</span><span class="quiet">${recipe.additions.batchRating}</span></span>
${stepper(recipe.id, plan.find((entry) => entry.recipe.id === recipe.id)?.multiplier ?? 0)}</li>`,
    );
  const chips = [...chipMinutes, undefined].map(
    (minutes) =>
      html`<a class="control" href="/week${minutes === undefined ? "" : `?within=${minutes}`}#pick"${minutes === withinMinutes ? html` aria-current="true"` : ""}>${minutes ?? "Any"}</a>`,
  );
  return page(
    "week",
    html`<h1>Week</h1>
${store.batteryLow() && html`<p role="alert"><b>Low battery:</b> charge the terminal.</p>`}
${backupDay === undefined ? html`<p role="alert"><b>No backup yet.</b></p>` : backupStale && html`<p role="alert"><b>Backup stale:</b> last pushed ${backupDay}.</p>`}
${store.session(now) !== undefined && html`<form method="post" action="/session/end" class="cooking"><span>Cooking now.</span><button>End session</button></form>`}
<h2>Plan${plan.length > 0 ? ` (${plan.length})` : ""}</h2>
${plan.length > 0 ? html`<ol class="lines">${planLines}</ol>` : html`<p class="quiet">Nothing planned. Pick below.</p>`}
<h2 id="leftovers">Leftovers</h2>
${
  leftovers.length > 0
    ? html`<ul class="lines">${leftovers.map(leftoverLine)}</ul>`
    : html`<p class="quiet">Nothing in the fridge or the freezer.</p>`
}
<details id="add-leftover"><summary>Add a leftover</summary>
<form method="post" action="/leftovers" class="stacked">
<select name="recipe" aria-label="From a recipe"><option value="">From a recipe…</option>${recipes.map(({ id, source: { name } }) => html`<option value="${id}">${name.english}</option>`)}</select>
<input name="dish" aria-label="Or as free text" placeholder="Or as free text">
<button>Add</button>
</form></details>
<h2 id="pick">Pick recipes</h2>
<p class="chips">${chips}</p>
${nameFilter}
${pickerLines.length > 0 ? html`<ul class="lines">${pickerLines}</ul>` : html`<p class="quiet">Nothing fits in ${withinMinutes} min.</p>`}
${!backupStale && html`<p class="quiet">Last backup ${backupDay}</p>`}`,
  );
}

export function week(store: Store, clock: Clock, lastBackup: () => Date | undefined) {
  return new Hono()
    .get("/week", (context) => {
      const within = context.req.query("within");
      const withinMinutes = chipMinutes.find((minutes) => String(minutes) === within);
      return context.html(weekPage(store, clock(), lastBackup(), withinMinutes));
    })
    .post("/plan", async (context) => {
      const { recipe, multiplier } = await context.req.parseBody();
      if (!store.planRecipe(String(recipe), clock(), Number(multiplier))) {
        return context.html(
          refused(
            "week",
            "Not planned",
            "That recipe or multiplier isn't one evey knows. The plan is as it was.",
          ),
          400,
        );
      }
      return context.redirect("/week", 303);
    })
    .post("/plan/remove", async (context) => {
      const { recipe } = await context.req.parseBody();
      store.removeFromPlan(String(recipe), clock());
      return context.redirect("/week", 303);
    })
    .post("/leftovers", async (context) => {
      const { recipe, dish } = await context.req.parseBody();
      const recipeId = String(recipe ?? "");
      const dishText = String(dish ?? "").trim();
      const added =
        recipeId !== ""
          ? store.addLeftoverByHand({ recipeId }, clock())
          : dishText !== ""
            ? store.addLeftoverByHand({ dish: dishText }, clock())
            : undefined;
      if (added === undefined) {
        return context.html(
          refused("week", "Not changed", "Pick a recipe evey knows, or name the dish."),
          400,
        );
      }
      return context.redirect("/week", 303);
    })
    .post("/leftovers/:id", async (context) => {
      const { press } = await context.req.parseBody();
      const offeredPress = leftoverPresses.find((leftoverPress) => leftoverPress === press);
      if (offeredPress === undefined) {
        return context.html(
          refused("week", "Not changed", "That isn't a press a leftover offers."),
          400,
        );
      }
      store.pressLeftover(Number(context.req.param("id")), offeredPress, clock());
      return context.redirect("/week", 303);
    })
    .post("/session/end", (context) => {
      store.endSessionFromPhone(clock());
      return context.redirect("/week", 303);
    });
}
