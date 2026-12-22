// Shopping: the shopping list by shop, each line a button that ticks or unticks it.
import { Hono } from "hono";
import { html } from "hono/html";
import type { Clock } from "../clock.ts";
import { type ShoppingLine, shoppingList } from "../shopping-list.ts";
import { type Store, type Tap, tapKinds } from "../store.ts";
import { page } from "./page.ts";

const oldestTapAgeMs = 30 * 24 * 60 * 60 * 1000;

function listLine({ ingredient, shelfName, amounts }: ShoppingLine, onHand: boolean) {
  const detail = amounts ? `${amounts} · ${ingredient.name}` : ingredient.name;
  return html`<li><button class="tick" name="tap" value="${onHand ? "untick" : "tick"} ${ingredient.key}" aria-pressed="${String(onHand)}"><span class="mark" aria-hidden="true">${onHand && "✓"}</span><span class="line-text"><span class="name">${shelfName}</span> <span class="quiet">${detail}</span></span></button></li>`;
}

function shoppingPage(store: Store, now: Date) {
  const shops = shoppingList(store, now).map(
    ({
      shop,
      toBuy,
      onHand,
    }) => html`<h2 class="shop">${shop.name} <span class="quiet">${toBuy.length} to buy</span></h2>
<ul class="lines">${toBuy.map((line) => listLine(line, false))}</ul>
${onHand.length > 0 && html`<details id="on-hand-${shop.id}"><summary>On hand (${onHand.length})</summary><ul class="lines">${onHand.map((line) => listLine(line, true))}</ul></details>`}`,
  );
  return page(
    "shopping",
    html`<h1>Shopping</h1>
${
  shops.length > 0
    ? html`<form method="post" action="/shopping/taps">${shops}</form>`
    : html`<p class="quiet">Nothing to buy. What the recipes planned on Week need shows here, and any staple flagged out.</p>`
}`,
  );
}

// A tap is posted as "tick <ingredient key>" or "untick <ingredient key>", then the unix milliseconds
// it was made at when it is sent later.
function tapFrom(text: string, arrivedAt: Date): Tap[] {
  const [kindText, ingredientKey, tappedMsText] = text.split(" ");
  const kind = tapKinds.find((candidate) => candidate === kindText);
  if (kind === undefined || ingredientKey === undefined) return [];
  const tappedMs = Number(tappedMsText);
  const arrivedMs = arrivedAt.getTime();
  const plausible = tappedMs > arrivedMs - oldestTapAgeMs && tappedMs < arrivedMs;
  return [{ kind, ingredientKey, at: plausible ? new Date(tappedMs) : arrivedAt }];
}

export function shopping(store: Store, clock: Clock) {
  return new Hono()
    .get("/shopping", (context) => context.html(shoppingPage(store, clock())))
    .post("/shopping/taps", async (context) => {
      const { tap = [] } = await context.req.parseBody({ all: true });
      const arrivedAt = clock();
      store.applyTaps([tap].flat().flatMap((text) => tapFrom(String(text), arrivedAt)));
      return context.redirect("/shopping", 303);
    });
}
