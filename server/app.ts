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

const loggedPressFields = [pressFields.sequence, pressFields.frameId, pressFields.key];

function sequenceOf(press: Record<string, string>) {
  return Number(press[pressFields.sequence]);
}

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
      for (const press of presses) {
        const applied = store.applyPressOnce(sequenceOf(press), () => {
          const shown = store.shownByFrame(press[pressFields.frameId] ?? "");
          if (press[pressFields.key] === "next" && shown) pressNext(store, shown);
        });
        const fields = loggedPressFields.map((name) => `${name}=${press[name] ?? ""}`);
        console.log(`press ${applied ? "applied" : "replayed"} ${fields.join(" ")}`);
      }
      const { screen, refreshKind, shown } = await currentScreen(store);
      const frame = encodePng(await renderer.render(screen));
      const frameId = createHash("sha256").update(frame).digest("hex").slice(0, 16);
      store.recordFrame(frameId, shown);
      return context.body(frame, 200, {
        "Content-Type": "image/png",
        [terminalHeaders.frameId]: frameId,
        [terminalHeaders.refreshKind]: refreshKind,
      });
    });
}
