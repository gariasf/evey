// PROTOTYPE for #198, never merged: looks for the backoffice's real pages, as CSS laid over
// today's, on fixture recipes in a throwaway store. Run: npm run looks, then open port 8030.
// ?look=today|ink|cards|noren|paper|paper-red|refined picks one and is remembered; ?bar=off hides the switcher.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { createBackoffice } from "../server/backoffice.ts";
import { createBackoffice as createRefined } from "./refined/backoffice.ts";
import type { Renderer } from "../server/renderer.ts";
import { openLiveOrFixtureStore } from "../server/store.ts";

const looks = { today: "Today", ink: "1 Ink", cards: "2 Cards", noren: "3 Noren", paper: "Paper, before", "paper-red": "5 Paper red", refined: "Paper, refined" };
const inSwitcher: string[] = ["paper", "refined"];
type Look = keyof typeof looks;
const isLook = (name: string | undefined): name is Look => name !== undefined && name in looks;

const store = openLiveOrFixtureStore(
  undefined,
  join(mkdtempSync(join(tmpdir(), "evey-looks-")), "store.sqlite"),
);
const now = new Date();
store.planRecipe("fixture-ginger-pork-bowl", now, 2);
store.planRecipe("fixture-chicken-vegetable-curry", now, 1);
store.planRecipe("fixture-cucumber-pickle", now, 1);
for (const key of ["ginger", "potato", "soy-sauce"]) store.putOnHand(key, now);
store.saveSession({
  recipeId: "fixture-ginger-pork-bowl",
  stepsDone: ["grate"],
  roundsDone: 0,
  idleFrom: now,
});

// Any step fits: the look needs no frame.
const renderer = {
  render: async () => ({ dataset: { settledPx: "39" } }),
  close: async () => {},
} as unknown as Renderer;
const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
const backoffice = createBackoffice(store, () => new Date(), () => yesterday, renderer);

const refined = createRefined(store, () => new Date(), () => yesterday, renderer);

const styleOf = (look: Look) =>
  (look === "today" ? [] : look === "paper-red" || look === "refined" ? ["paper", look] : [look])
    .map((sheet) => readFileSync(new URL(`${sheet}.css`, import.meta.url), "utf8"))
    .join("");

function switcher(current: Look) {
  const links = Object.entries(looks).filter(([look]) => inSwitcher.includes(look)).map(
    ([look, label]) =>
      `<a href="?look=${look}" style="color:${look === current ? "#111" : "#fff"};background:${look === current ? "#ffd84d" : "none"};padding:.4rem .6rem;border-radius:1rem;text-decoration:none">${label}</a>`,
  );
  return `<div style="position:fixed;z-index:9;left:50%;transform:translateX(-50%);bottom:calc(5rem + env(safe-area-inset-bottom));display:flex;white-space:nowrap;background:#111;padding:.3rem;border-radius:1.4rem;font:600 14px system-ui;box-shadow:0 4px 16px #0006">${links.join("")}</div>`;
}

const app = new Hono()
  .get("/worker.js", (context) => context.notFound())
  .all("*", async (context) => {
    const asked = context.req.query("look");
    const remembered = getCookie(context, "look");
    const look = isLook(asked) ? asked : isLook(remembered) ? remembered : "today";
    const response = await (look === "refined" ? refined : backoffice).fetch(context.req.raw);
    if (!response.headers.get("content-type")?.startsWith("text/html")) return response;
    if (isLook(asked)) setCookie(context, "look", asked);
    const page = (await response.text())
      .replace("</head>", () => `<style>${styleOf(look)}</style></head>`)
      .replace("</body>", () => (context.req.query("bar") === "off" ? "" : switcher(look)));
    return context.html(page, response.status as 200);
  });

serve({ fetch: app.fetch, hostname: "0.0.0.0", port: Number(process.env.PORT ?? 8030) }, ({ port }) => console.log(`looks on ${port}`));
