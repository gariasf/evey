// The backoffice app: its four sections, from server/backoffice/, behind one same-host guard.
import { Hono } from "hono";
import { csrf } from "hono/csrf";
import { kitchen } from "./backoffice/kitchen.ts";
import { recipes } from "./backoffice/recipes.ts";
import { shopping } from "./backoffice/shopping.ts";
import { week } from "./backoffice/week.ts";
import type { Clock } from "./clock.ts";
import type { Store } from "./store.ts";

export function createBackoffice(store: Store, clock: Clock, lastBackup: () => Date | undefined) {
  return new Hono()
    .use(
      csrf({
        origin: (origin, context) => URL.parse(origin)?.host === new URL(context.req.url).host,
      }),
    )
    .get("/", (context) => context.redirect("/week"))
    .get("/leftovers", (context) => context.redirect("/week#leftovers"))
    .route("/", week(store, clock, lastBackup))
    .route("/", shopping())
    .route("/", kitchen(store, clock))
    .route("/", recipes(store, clock));
}
