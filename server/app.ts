import { createHash } from "node:crypto";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { createBackoffice } from "./backoffice.ts";
import { type Clock, plausibleTime } from "./clock.ts";
import type { Firmware } from "./firmware.ts";
import { createMcp } from "./mcp.ts";
import { encodePng } from "./png.ts";
import type { Rectangle, Renderer } from "./renderer.ts";
import { glyphStrip } from "./screens.ts";
import { currentScreen, pressBack, pressGrid, pressNext, pressUndo } from "./session.ts";
import type { Store } from "./store.ts";

export const terminalHeaders = {
  token: "Authorization",
  batteryMillivolts: "Battery-Millivolts",
  rssi: "RSSI",
  firmwareVersion: "Firmware-Version",
  wakeReason: "Wake-Reason",
  frameId: "Frame-Id",
  refreshKind: "Refresh-Kind",
  moveStops: "Move-Stops",
  glyphStrip: "Glyph-Strip",
  glyphs: "Glyphs",
  utcOffsetMinutes: "Utc-Offset-Minutes",
  nextWakeSeconds: "Next-Wake-Seconds",
  stayAwakeSeconds: "Stay-Awake-Seconds",
  firmwareToInstall: "Firmware-To-Install",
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

function stopOf(press: Record<string, string>) {
  const stop = press[pressFields.moveStop];
  return stop === undefined || stop === "" ? undefined : Number(stop);
}

function sequenceOf(press: Record<string, string>) {
  const sequence = Number(press[pressFields.sequence]);
  return Number.isSafeInteger(sequence) && sequence > 0 ? sequence : 0;
}

const oldestPressAgeMs = 12 * 60 * 60 * 1000;
const longestSleepSeconds = 60 * 60;
const stayAwakeSeconds = { inSession: 10 * 60, betweenSessions: 30 };

function pressedAt(press: Record<string, string>, arrivedAt: Date) {
  const sentMs = Number(press[pressFields.unixSeconds] || NaN) * 1000;
  return plausibleTime(sentMs, arrivedAt, oldestPressAgeMs);
}

function rectangleText({ x, y, width, height }: Rectangle) {
  return `${x},${y},${width},${height}`;
}

type TerminalEnv = { Variables: { token: string } };

export function createApp(
  renderer: Renderer,
  store: Store,
  clock: Clock,
  lastBackup: () => Date | undefined = () => undefined,
  firmware?: Firmware,
) {
  let renderedGlyphStrip: ReturnType<typeof renderGlyphStrip> | undefined;
  function loadGlyphStrip() {
    renderedGlyphStrip ??= renderGlyphStrip().catch((error) => {
      renderedGlyphStrip = undefined;
      throw error;
    });
    return renderedGlyphStrip;
  }
  async function renderGlyphStrip() {
    const { width, bits, stops } = await renderer.render(await glyphStrip());
    const height = Math.max(...stops.map((glyph) => glyph.y + glyph.height));
    const strip = encodePng({ width, height, bits: bits.subarray(0, (width / 8) * height) });
    const glyphs = stops.map(rectangleText).join(" ");
    const name = createHash("sha256").update(strip).update(glyphs).digest("hex").slice(0, 16);
    return { name, strip, glyphs };
  }
  const terminal = new Hono<TerminalEnv>()
    .use(
      "/terminal/*",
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
      const batteryMillivolts = Number(
        context.req.header(terminalHeaders.batteryMillivolts) || NaN,
      );
      if (Number.isFinite(batteryMillivolts)) store.recordBatteryMillivolts(batteryMillivolts);
      const reportedVersion = context.req.header(terminalHeaders.firmwareVersion);
      const firmwareToInstall =
        reportedVersion && reportedVersion !== firmware?.version ? firmware : undefined;
      if (firmwareToInstall) store.noteOldFirmware(clock());
      else if (reportedVersion) store.clearOldFirmware();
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
            const frameId = press[pressFields.frameId] ?? "";
            const pressTime = pressedAt(press, clock());
            const key = press[pressFields.key];
            if (key === "undo") return pressUndo(store, pressTime);
            if (key === "grid") return pressGrid(store, frameId, pressTime);
            if (key === "back") pressBack(store, frameId, pressTime);
            const opened =
              key === "next" ? pressNext(store, frameId, stopOf(press), pressTime) : undefined;
            const staysReopenable =
              opened === undefined &&
              store.opened()?.screen === "session ended" &&
              store.session(pressTime) === undefined;
            if (!staysReopenable) store.saveOpened(opened);
          });
          outcome = applied ? "applied" : "replayed";
        }
        const fields = loggedPressFields.map((name) => `${name}=${press[name] ?? ""}`);
        console.log(`press ${outcome} ${fields.join(" ")}`);
      }
      const opened = store.opened();
      if (!pressSent && opened?.screen === "session ended") store.saveOpened(undefined);
      const { screen, shown } = await currentScreen(store, clock(), store.opened());
      const rendered = await renderer.render(screen);
      const frame = encodePng(rendered);
      const frameId = createHash("sha256")
        .update(frame)
        .update(JSON.stringify(shown))
        .digest("hex")
        .slice(0, 16);
      store.recordFrame(frameId, shown);
      const stops = rendered.stops.map(rectangleText);
      const now = clock();
      // Must match what the firmware's requestScheduledFrame sends.
      const scheduledWake = context.req.header(terminalHeaders.wakeReason) === "refresh";
      const session = store.session(now);
      const offersFirmware =
        firmwareToInstall &&
        scheduledWake &&
        presses.length === 0 &&
        shown.home &&
        !session &&
        !store.batteryLow();
      return context.body(frame, 200, {
        "Content-Type": "image/png",
        [terminalHeaders.frameId]: frameId,
        [terminalHeaders.refreshKind]: shown.home && scheduledWake ? "full" : "partial",
        ...(stops.length > 0 && { [terminalHeaders.moveStops]: stops.join(" ") }),
        [terminalHeaders.glyphStrip]: (await loadGlyphStrip()).name,
        [terminalHeaders.utcOffsetMinutes]: String(-clock().getTimezoneOffset()),
        [terminalHeaders.nextWakeSeconds]: String(longestSleepSeconds),
        [terminalHeaders.stayAwakeSeconds]: String(
          session ? stayAwakeSeconds.inSession : stayAwakeSeconds.betweenSessions,
        ),
        ...(offersFirmware && { [terminalHeaders.firmwareToInstall]: firmwareToInstall.version }),
        Date: clock().toUTCString(),
      });
    })
    .get("/terminal/glyph-strip/:name", async (context) => {
      const { name, strip, glyphs } = await loadGlyphStrip();
      if (context.req.param("name") !== name) return context.notFound();
      return context.body(strip, 200, {
        "Content-Type": "image/png",
        [terminalHeaders.glyphs]: glyphs,
      });
    })
    .get("/terminal/firmware/:version", (context) => {
      if (context.req.param("version") !== firmware?.version) return context.notFound();
      return context.body(firmware.bytes, 200, { "Content-Type": "application/octet-stream" });
    });
  return {
    terminal,
    backoffice: createBackoffice(store, clock, lastBackup, renderer),
    mcp: createMcp(store, clock, renderer),
  };
}
