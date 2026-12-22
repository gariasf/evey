// Kitchen: the defaults form and the route that saves it.
import { Hono } from "hono";
import { html } from "hono/html";
import type { Clock } from "../clock.ts";
import {
  type DefaultName,
  type Defaults,
  defaultNames,
  largestDefault,
  type Store,
} from "../store.ts";
import { page, refused } from "./page.ts";

const defaultLabels: Record<DefaultName, string> = {
  "fallback keep days": "Days a leftover keeps when its recipe gives no keep time",
  "freezer keep months": "Months a freezer leftover keeps",
  "thawed keep days": "Days a thawed leftover keeps",
};

function kitchenPage(defaults: Defaults) {
  const defaultFields = defaultNames.map(
    (name) =>
      html`<label>${defaultLabels[name]} <input type="number" name="${name}" value="${defaults[name]}" min="1" max="${largestDefault}" step="1" required></label>`,
  );
  return page(
    "kitchen",
    html`<h1>Kitchen</h1>
<h2>Defaults</h2>
<form method="post" action="/defaults" class="stacked">
${defaultFields}
<button>Save</button>
</form>`,
  );
}

export function kitchen(store: Store, clock: Clock) {
  return new Hono()
    .get("/kitchen", (context) => context.html(kitchenPage(store.defaults())))
    .post("/defaults", async (context) => {
      const fields = await context.req.parseBody();
      const defaults = Object.fromEntries(
        defaultNames.map((name) => [name, Number(fields[name] || NaN)]),
      ) as Defaults;
      if (
        !defaultNames.every(
          (name) =>
            Number.isSafeInteger(defaults[name]) &&
            defaults[name] >= 1 &&
            defaults[name] <= largestDefault,
        )
      ) {
        return context.html(
          refused(
            "kitchen",
            "Not changed",
            `Each default is a whole number from 1 to ${largestDefault}.`,
          ),
          400,
        );
      }
      store.setDefaults(defaults, clock());
      return context.redirect("/kitchen", 303);
    });
}
