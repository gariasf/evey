// Shopping: the shopping list by shop, each line a button that ticks or unticks it.
import { Hono } from "hono";
import { html } from "hono/html";
import { type Clock, plausibleTime } from "../clock.ts";
import { weekdayAndTime } from "../days.ts";
import { localNamesText } from "../local-names.ts";
import { type ShoppingLine, shoppingList } from "../shopping-list.ts";
import type { Store, Tap } from "../store.ts";
import { page, tapButton } from "./page.ts";

const tapKinds = ["tick", "untick"] as const;
const oldestTapAgeMs = 30 * 24 * 60 * 60 * 1000;

function listLine({ ingredient, amounts, optional }: ShoppingLine, onHand: boolean) {
  const tap = `${onHand ? "untick" : "tick"} ${ingredient.key}`;
  const detail = [localNamesText(ingredient), optional && "optional"].filter(Boolean).join(" · ");
  return html`<li data-line="${ingredient.key}">${tapButton({ tap, pressed: onHand, name: ingredient.name, detail, aside: amounts })}</li>`;
}

function shoppingPage(store: Store, now: Date) {
  const shops = shoppingList(store, now).map(
    ({
      shop,
      toBuy,
      onHand,
    }) => html`<section><h2 class="shop">${shop.name} <span class="count">${toBuy.length} to buy</span></h2>
<ul class="lines" id="to-buy-${shop.id}">${toBuy.map((line) => listLine(line, false))}</ul>
${onHand.length > 0 && html`<div class="folds"><details id="on-hand-${shop.id}"><summary>On hand <span class="count">${onHand.length}</span></summary><ul class="lines">${onHand.map((line) => listLine(line, true))}</ul></details></div>`}</section>`,
  );
  return page(
    "shopping",
    html`<h1>Shopping</h1>
<p class="as-of quiet">as of ${weekdayAndTime(now)}</p>
${
  shops.length > 0
    ? html`<form method="post" action="/shopping/taps" class="columns shops" data-queues-taps>${shops}</form>`
    : html`<p class="quiet">Nothing to buy. What the recipes planned on Week need shows here, and any staple flagged out.</p>`
}`,
  );
}

// A tap is posted as "tick <ingredient key>" or "untick <ingredient key>", then the unix milliseconds
// it was made at when it is sent later.
function tapFrom(tapText: string, arrivedAt: Date): Tap[] {
  const [kindText, ingredientKey, tappedMsText] = tapText.split(" ");
  const kind = tapKinds.find((candidate) => candidate === kindText);
  if (kind === undefined || ingredientKey === undefined) return [];
  return [
    { kind, ingredientKey, at: plausibleTime(Number(tappedMsText), arrivedAt, oldestTapAgeMs) },
  ];
}

export function shopping(store: Store, clock: Clock) {
  return new Hono()
    .get("/shopping", (context) => context.html(shoppingPage(store, clock())))
    .post("/shopping/taps", async (context) => {
      const { tap: tapTexts = [] } = await context.req.parseBody({ all: true });
      const arrivedAt = clock();
      store.applyTaps([tapTexts].flat().flatMap((tapText) => tapFrom(String(tapText), arrivedAt)));
      return context.redirect("/shopping", 303);
    });
}
