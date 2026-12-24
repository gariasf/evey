// The backoffice app: its four sections, its service worker and its home-screen icon, from
// server/backoffice/, behind one same-host guard.
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { csrf } from "hono/csrf";
import { kitchen } from "./backoffice/kitchen.ts";
import { recipes } from "./backoffice/recipes.ts";
import { shopping } from "./backoffice/shopping.ts";
import { week } from "./backoffice/week.ts";
import type { Clock } from "./clock.ts";
import type { Renderer } from "./renderer.ts";
import type { Store } from "./store.ts";

const workerScript = readFileSync(new URL("backoffice/worker.js", import.meta.url), "utf8");
const icon = readFileSync(new URL("backoffice/icon.png", import.meta.url));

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
    .get("/icon.png", (context) => context.body(icon, 200, { "Content-Type": "image/png" }))
    .route("/", week(store, clock, lastBackup))
    .route("/", shopping(store, clock))
    .route("/", kitchen(store, clock))
    .route("/", recipes(store, clock, renderer));
}
