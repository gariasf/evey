// The backoffice app: its four sections and its service worker, from server/backoffice/, behind one
// same-host guard.
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { csrf } from "hono/csrf";
import { kitchen } from "./backoffice/kitchen.ts";
import { recipes } from "./backoffice/recipes.ts";
import { shopping } from "./backoffice/shopping.ts";
import { week } from "./backoffice/week.ts";
import type { Clock } from "../../server/clock.ts";
import type { Renderer } from "../../server/renderer.ts";
import type { Store } from "../../server/store.ts";

const workerScript = readFileSync(new URL("backoffice/worker.js", import.meta.url), "utf8");

export function createBackoffice(
  store: Store,
  clock: Clock,
  lastBackup: () => Date | undefined,
  renderer: Renderer,
) {
  return new Hono()
    .use(
      csrf({
        origin: (origin, context) => URL.parse(origin)?.host === new URL(context.req.url).host,
      }),
    )
    .use(async (_context, next) => {
      // A lapsed session takes out the food it used only once the store is asked for it.
      store.session(clock());
      await next();
    })
    .get("/", (context) => context.redirect("/week"))
    .get("/worker.js", (context) =>
      context.body(workerScript, 200, { "Content-Type": "text/javascript; charset=UTF-8" }),
    )
    .route("/", week(store, clock, lastBackup))
    .route("/", shopping(store, clock))
    .route("/", kitchen(store, clock))
    .route("/", recipes(store, clock, renderer));
}
