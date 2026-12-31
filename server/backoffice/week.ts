// Week: the alerts, what is cooking, the plan and the recipe picker, with the routes their controls
// post to.
import { Hono } from "hono";
import { html } from "hono/html";
import { type CookGroup, type CookOption, cookGroups, cookOptions } from "../can-cook.ts";
import type { Clock } from "../clock.ts";
import { needsLabel } from "../owned.ts";
import { removeDish } from "../session.ts";
import { dishesOf, type Store } from "../store.ts";
import { chipMinutes, chipMinutesFrom, timeToEatingLabel } from "../time-to-eating.ts";
import {
  filterableNames,
  nameFilter,
  page,
  recipeDetail,
  refused,
  stepper,
  weekPickerPath,
} from "./page.ts";

const dayMs = 24 * 60 * 60 * 1000;
const backupStaleMs = 3 * dayMs;

function cookedLabel(timesCooked: number) {
  if (timesCooked === 0) return "";
  if (timesCooked === 1) return "cooked once";
  if (timesCooked === 2) return "cooked twice";
  return `cooked ${timesCooked} times`;
}

const groupTitles: Record<CookGroup, string> = {
  "can cook now": "Can cook now",
  "one item away": "One item away",
  "the rest": "The rest",
};

function toBuyLabel({ group, missing }: CookOption) {
  if (missing.length === 0) return "";
  return group === "one item away" ? `needs ${missing[0].name}` : `${missing.length} to buy`;
}

function withoutLabel({ goesWithout }: CookOption) {
  return goesWithout.length > 0 && `without ${goesWithout.map(({ name }) => name).join(", ")}`;
}

function pickerLabel(cookOption: CookOption) {
  const { stepCount, timesCooked } = cookOption;
  const steps = `${stepCount} ${stepCount === 1 ? "step" : "steps"}`;
  return [toBuyLabel(cookOption), withoutLabel(cookOption), steps, cookedLabel(timesCooked)]
    .filter(Boolean)
    .join(" · ");
}

function plannedLabel(cookOption: CookOption) {
  const { group } = cookOption;
  const label = group === "can cook now" ? group : toBuyLabel(cookOption);
  return [label, withoutLabel(cookOption)].filter(Boolean).join(" · ");
}

const quietSpans = (labels: (string | undefined)[]) =>
  labels.map((label) => label && html`<span class="quiet">${label}</span>`);

function weekPage(
  store: Store,
  now: Date,
  lastBackup: Date | undefined,
  withinMinutes: number | undefined,
) {
  const plan = store.plan(now);
  const backupDay = lastBackup?.toISOString().slice(0, 10);
  const backupStale =
    lastBackup === undefined || now.getTime() - lastBackup.getTime() >= backupStaleMs;
  const oldFirmwareSince = store.oldFirmwareSince();
  const missedFirmware =
    oldFirmwareSince !== undefined && now.getTime() - oldFirmwareSince.getTime() >= dayMs;
  const session = store.session(now);
  const dishCount = session ? dishesOf(session).length : 0;
  const cookingLabel =
    dishCount > 1
      ? `${dishCount} dishes`
      : store.recipe(session?.recipeId ?? "")?.source.name.english;
  const recipePath = (recipeId: string) =>
    `/recipes/${encodeURIComponent(recipeId)}?from=week${withinMinutes === undefined ? "" : `&within=${withinMinutes}`}`;
  const optionsById = new Map(cookOptions(store, now).map((option) => [option.recipe.id, option]));
  const planLines = plan.map(({ recipe, multiplier }) => {
    const cookOption = optionsById.get(recipe.id);
    const labels = cookOption && [plannedLabel(cookOption), needsLabel(cookOption.notOwned)];
    return html`<li class="planned" data-line="${recipe.id}"><a class="line-text" href="${recipePath(recipe.id)}"><span class="name">${recipe.source.name.english}</span><span class="quiet">${timeToEatingLabel(recipe)}</span>${labels && quietSpans(labels)}</a>
${stepper(recipe.id, multiplier)}</li>`;
  });
  const pickerLine = (cookOption: CookOption) => {
    const { recipe } = cookOption;
    const labels = [pickerLabel(cookOption), needsLabel(cookOption.notOwned)];
    return html`<li data-name="${filterableNames(recipe)}"><a class="line-text" href="${recipePath(recipe.id)}"><span class="name">${recipe.source.name.english}</span><span class="quiet">${recipeDetail(recipe)}</span>${quietSpans(labels)}</a>
${stepper(recipe.id, plan.find((entry) => entry.recipe.id === recipe.id)?.multiplier ?? 0, { addsOnly: true })}</li>`;
  };
  const options = cookOptions(store, now, withinMinutes);
  const canCookAny = [...optionsById.values()].some(({ group }) => group === "can cook now");
  const emptyFirstGroup = canCookAny
    ? html`<p class="quiet">Nothing you can cook now fits ${withinMinutes} min.</p>`
    : html`<p class="quiet">No recipe has everything it needs.</p>
<p><a class="text-link" href="/kitchen">Say what you have in Kitchen</a></p>`;
  const pickerGroups = cookGroups.map((group) => {
    const lines = options.filter((cookOption) => cookOption.group === group).map(pickerLine);
    if (lines.length === 0 && group !== "can cook now") return "";
    return html`<section><h2>${groupTitles[group]}</h2>
${lines.length > 0 ? html`<ul class="lines">${lines}</ul>` : emptyFirstGroup}</section>`;
  });
  const chips = [...chipMinutes, undefined].map(
    (minutes) =>
      html`<a class="control" href="${weekPickerPath(minutes)}"${minutes === withinMinutes ? html` aria-current="true"` : ""}>${minutes === undefined ? "Any" : `${minutes} min`}</a>`,
  );
  return page(
    "week",
    html`<h1>Week</h1>
${store.batteryLow() && html`<p role="alert"><b>Low battery:</b> charge the terminal.</p>`}
${missedFirmware && html`<p role="alert"><b>Old firmware:</b> the terminal still hasn't installed the new one.</p>`}
${backupDay === undefined ? html`<p role="alert"><b>No backup yet.</b></p>` : backupStale && html`<p role="alert"><b>Backup stale:</b> last pushed ${backupDay}.</p>`}
${cookingLabel && html`<form method="post" action="/session/end" class="cooking"><span><span class="quiet">Cooking now</span><b>${cookingLabel}</b></span><button>End session</button></form>`}
<div class="columns"><section class="keeps-in-view">
<h2>Plan ${plan.length > 0 && html`<span class="count">${plan.length} ${plan.length === 1 ? "dish" : "dishes"}</span>`}</h2>
${plan.length > 0 ? html`<ol class="lines" id="plan">${planLines}</ol>` : html`<p class="quiet">Nothing planned. Pick below.</p>`}
</section><section>
<h2 id="pick">Pick recipes <span class="count">ready within</span></h2>
<p class="chips">${chips}</p>
${nameFilter("recipes")}
<div id="picker">${pickerGroups}</div>
</section></div>
${!backupStale && html`<p class="quiet">Last backup ${backupDay}</p>`}`,
  );
}

export function week(store: Store, clock: Clock, lastBackup: () => Date | undefined) {
  return new Hono()
    .get("/week", (context) => {
      const withinMinutes = chipMinutesFrom(context.req.query("within"));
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
      removeDish(store, String(recipe), clock());
      return context.redirect("/week", 303);
    })
    .post("/session/end", (context) => {
      store.endSessionFromPhone(clock());
      return context.redirect("/week", 303);
    });
}
