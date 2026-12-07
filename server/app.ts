import { createHash } from "node:crypto";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { csrf } from "hono/csrf";
import { planRefused, recipeList } from "./backoffice.ts";
import type { Clock } from "./clock.ts";
import { encodePng } from "./png.ts";
import type { Renderer } from "./renderer.ts";
import { currentScreen, pressNext } from "./session.ts";
import type { Store } from "./store.ts";

export const terminalHeaders = {
  token: "Authorization",
  batteryMillivolts: "Battery-Millivolts",
  rssi: "RSSI",
  firmwareVersion: "Firmware-Version",
  wakeReason: "Wake-Reason",
  frameId: "Frame-Id",
  refreshKind: "Refresh-Kind",
} as const;

export const tokenScheme = "Bearer";

export const pressFields = {
  sequence: "sequence",
  frameId: "frame",
  key: "key",
  moveStop: "stop",
  unixSeconds: "unix-seconds",
} as const;

const loggedHeaders = [
  terminalHeaders.batteryMillivolts,
  terminalHeaders.rssi,
  terminalHeaders.firmwareVersion,
  terminalHeaders.wakeReason,
];

const loggedPressFields = [pressFields.sequence, pressFields.frameId, pressFields.key];

function sequenceOf(press: Record<string, string>) {
  const sequence = Number(press[pressFields.sequence]);
  return Number.isSafeInteger(sequence) && sequence > 0 ? sequence : 0;
}

type TerminalEnv = { Variables: { token: string } };

export function createApp(renderer: Renderer, store: Store, clock: Clock) {
  const terminal = new Hono<TerminalEnv>()
    .use(
      "/terminal",
      bearerAuth<TerminalEnv>({
        headerName: terminalHeaders.token,
        prefix: tokenScheme,
        verifyToken: (token, context) => {
          context.set("token", token);
          return store.acceptsToken(token);
        },
      }),
    )
    .post("/terminal", async (context) => {
      const telemetry = loggedHeaders.map((name) => `${name}=${context.req.header(name) ?? ""}`);
      console.log(`terminal ${telemetry.join(" ")}`);
      const presses = (await context.req.text())
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) =>
          Object.fromEntries(
            line
              .trim()
              .split(" ")
              .map((pair) => pair.split("=")),
          ),
        )
        .sort((first, second) => sequenceOf(first) - sequenceOf(second));
      let pressSent = false;
      for (const press of presses) {
        let outcome = "ignored";
        if (sequenceOf(press) > 0) {
          pressSent = true;
          const applied = store.applyPressOnce(context.get("token"), sequenceOf(press), () => {
            store.saveOpened(
              press[pressFields.key] === "next"
                ? pressNext(store, press[pressFields.frameId] ?? "", clock())
                : undefined,
            );
          });
          outcome = applied ? "applied" : "replayed";
        }
        const fields = loggedPressFields.map((name) => `${name}=${press[name] ?? ""}`);
        console.log(`press ${outcome} ${fields.join(" ")}`);
      }
      if (!pressSent && store.opened()?.screen === "put away") store.saveOpened(undefined);
      const { screen, refreshKind, shown } = await currentScreen(store, clock(), store.opened());
      const frame = encodePng(await renderer.render(screen));
      const frameId = createHash("sha256").update(frame).digest("hex").slice(0, 16);
      store.recordFrame(frameId, shown);
      return context.body(frame, 200, {
        "Content-Type": "image/png",
        [terminalHeaders.frameId]: frameId,
        [terminalHeaders.refreshKind]: refreshKind,
        Date: clock().toUTCString(),
      });
    });
  const backoffice = new Hono()
    .use(
      "/plan",
      csrf({
        origin: (origin, context) => URL.parse(origin)?.host === new URL(context.req.url).host,
      }),
    )
    .get("/", (context) =>
      context.html(recipeList(store.recipes(), store.plan(), context.req.query("filter") ?? "")),
    )
    .post("/plan", async (context) => {
      const { recipe, multiplier } = await context.req.parseBody();
      if (!store.setPlan(String(recipe), clock(), Number(multiplier))) {
        return context.html(planRefused(), 400);
      }
      return context.redirect("/", 303);
    });
  return { terminal, backoffice };
}
