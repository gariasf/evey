import { createHash } from "node:crypto";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { encodePng } from "./png.ts";
import type { Renderer } from "./renderer.ts";
import { emptySessionStart, sessionStart } from "./screens.ts";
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

const loggedHeaders = [
  terminalHeaders.batteryMillivolts,
  terminalHeaders.rssi,
  terminalHeaders.firmwareVersion,
  terminalHeaders.wakeReason,
];

export function createApp(renderer: Renderer, store: Store) {
  return new Hono()
    .use(
      "/terminal",
      bearerAuth({
        headerName: terminalHeaders.token,
        prefix: tokenScheme,
        verifyToken: (token) => store.acceptsToken(token),
      }),
    )
    .post("/terminal", async (context) => {
      const telemetry = loggedHeaders.map((name) => `${name}=${context.req.header(name) ?? ""}`);
      console.log(`terminal ${telemetry.join(" ")}`);
      const recipe = store.plannedRecipe();
      const screen = recipe ? await sessionStart(recipe, store.ingredient) : emptySessionStart;
      const frame = encodePng(await renderer.render(screen));
      return context.body(frame, 200, {
        "Content-Type": "image/png",
        [terminalHeaders.frameId]: createHash("sha256").update(frame).digest("hex").slice(0, 16),
        [terminalHeaders.refreshKind]: "full",
      });
    });
}
