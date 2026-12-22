// Shopping: where the shopping list will show; until it does, a line saying so.
import { Hono } from "hono";
import { html } from "hono/html";
import { page } from "./page.ts";

export function shopping() {
  return new Hono().get("/shopping", (context) =>
    context.html(
      page(
        "shopping",
        html`<h1>Shopping</h1>
<p class="quiet">Nothing to buy yet.</p>`,
      ),
    ),
  );
}
