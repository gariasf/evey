import { createHash } from "node:crypto";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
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
      for (const line of (await context.req.text()).split("\n")) {
        const press = Object.fromEntries(
          line
            .trim()
            .split(" ")
            .map((pair) => pair.split("=")),
        );
        if (press[pressFields.key] === "next") pressNext(store);
      }
      const { screen, refreshKind } = await currentScreen(store);
      const frame = encodePng(await renderer.render(screen));
      return context.body(frame, 200, {
        "Content-Type": "image/png",
        [terminalHeaders.frameId]: createHash("sha256").update(frame).digest("hex").slice(0, 16),
        [terminalHeaders.refreshKind]: refreshKind,
      });
    });
}
