import { createHash } from "node:crypto";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { csrf } from "hono/csrf";
import { leftoversPage, leftoversRefused, planRefused, recipeList } from "./backoffice.ts";
import type { Clock } from "./clock.ts";
import { dayOf, leftoverPresses, nextHomeChange } from "./leftovers.ts";
import { encodePng } from "./png.ts";
import type { Rectangle, Renderer } from "./renderer.ts";
import { glyphStrip } from "./screens.ts";
import { currentScreen, pressGrid, pressNext, pressUndo } from "./session.ts";
import { type Defaults, defaultNames, largestDefault, type Store } from "./store.ts";

export const terminalHeaders = {
  token: "Authorization",
  batteryMillivolts: "Battery-Millivolts",
  rssi: "RSSI",
  firmwareVersion: "Firmware-Version",
  wakeReason: "Wake-Reason",
  frameId: "Frame-Id",
  refreshKind: "Refresh-Kind",
  moveStops: "Move-Stops",
  timerSlots: "Timer-Slots",
  nextStartsTimerSeconds: "Next-Starts-Timer-Seconds",
  glyphStrip: "Glyph-Strip",
  glyphs: "Glyphs",
  utcOffsetMinutes: "Utc-Offset-Minutes",
  nextWakeSeconds: "Next-Wake-Seconds",
  stayAwakeSeconds: "Stay-Awake-Seconds",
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
  const arrivedMs = arrivedAt.getTime();
  return sentMs > arrivedMs - oldestPressAgeMs && sentMs < arrivedMs ? new Date(sentMs) : arrivedAt;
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
            if (key === "undo") return pressUndo(store, frameId, pressTime);
            if (key === "grid") pressGrid(store, frameId, pressTime);
            store.saveOpened(
              key === "next" ? pressNext(store, frameId, stopOf(press), pressTime) : undefined,
            );
          });
          outcome = applied ? "applied" : "replayed";
        }
        const fields = loggedPressFields.map((name) => `${name}=${press[name] ?? ""}`);
        console.log(`press ${outcome} ${fields.join(" ")}`);
      }
      const opened = store.opened();
      if (!pressSent && opened !== undefined && "leftover" in opened) store.saveOpened(undefined);
      const { screen, refreshKind, shown, nextStartsTimerSeconds } = await currentScreen(
        store,
        clock(),
        store.opened(),
      );
      const rendered = await renderer.render(screen);
      const frame = encodePng(rendered);
      const frameId = createHash("sha256")
        .update(frame)
        .update(JSON.stringify(shown))
        .digest("hex")
        .slice(0, 16);
      store.recordFrame(frameId, shown);
      const stops = rendered.stops.map(rectangleText);
      const timerSlots = rendered.timerSlots.map(
        (slot) => `${rectangleText(slot)},${slot.endsAtUnixSeconds}`,
      );
      const now = clock();
      const secondsToHomeChange = Math.ceil((nextHomeChange(now).getTime() - now.getTime()) / 1000);
      return context.body(frame, 200, {
        "Content-Type": "image/png",
        [terminalHeaders.frameId]: frameId,
        [terminalHeaders.refreshKind]: refreshKind,
        ...(stops.length > 0 && { [terminalHeaders.moveStops]: stops.join(" ") }),
        ...(timerSlots.length > 0 && { [terminalHeaders.timerSlots]: timerSlots.join(" ") }),
        ...(nextStartsTimerSeconds && {
          [terminalHeaders.nextStartsTimerSeconds]: String(nextStartsTimerSeconds),
        }),
        [terminalHeaders.glyphStrip]: (await loadGlyphStrip()).name,
        [terminalHeaders.utcOffsetMinutes]: String(-clock().getTimezoneOffset()),
        [terminalHeaders.nextWakeSeconds]: String(
          Math.min(secondsToHomeChange, longestSleepSeconds),
        ),
        [terminalHeaders.stayAwakeSeconds]: String(
          store.session(now) ? stayAwakeSeconds.inSession : stayAwakeSeconds.betweenSessions,
        ),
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
    });
  const sameHostOnly = csrf({
    origin: (origin, context) => URL.parse(origin)?.host === new URL(context.req.url).host,
  });
  const backoffice = new Hono()
    .use("/plan/*", sameHostOnly)
    .use("/leftovers/*", sameHostOnly)
    .use("/defaults", sameHostOnly)
    .use("/session/end", sameHostOnly)
    .get("/", (context) =>
      context.html(
        recipeList(
          store.recipes(),
          store.plan(clock()),
          store.session(clock()) !== undefined,
          context.req.query("filter") ?? "",
          lastBackup(),
          clock(),
          store.batteryLow(),
        ),
      ),
    )
    .post("/plan", async (context) => {
      const { recipe, multiplier } = await context.req.parseBody();
      if (!store.planRecipe(String(recipe), clock(), Number(multiplier))) {
        return context.html(planRefused(), 400);
      }
      return context.redirect("/", 303);
    })
    .post("/plan/remove", async (context) => {
      const { recipe } = await context.req.parseBody();
      store.removeFromPlan(String(recipe), clock());
      return context.redirect("/", 303);
    })
    .get("/leftovers", (context) =>
      context.html(
        leftoversPage(store.leftovers(dayOf(clock())), store.recipes(), store.defaults()),
      ),
    )
    .post("/leftovers", async (context) => {
      const { recipe, dish } = await context.req.parseBody();
      const recipeId = String(recipe ?? "");
      const dishText = String(dish ?? "").trim();
      const added =
        recipeId !== ""
          ? store.addLeftoverByHand({ recipeId }, clock())
          : dishText !== ""
            ? store.addLeftoverByHand({ dish: dishText }, clock())
            : undefined;
      if (added === undefined) {
        return context.html(leftoversRefused("Pick a recipe evey knows, or name the dish."), 400);
      }
      return context.redirect("/leftovers", 303);
    })
    .post("/leftovers/:id", async (context) => {
      const { press } = await context.req.parseBody();
      const offeredPress = leftoverPresses.find((leftoverPress) => leftoverPress === press);
      if (offeredPress === undefined) {
        return context.html(leftoversRefused("That isn't a press a leftover offers."), 400);
      }
      store.pressLeftover(Number(context.req.param("id")), offeredPress, clock());
      return context.redirect("/leftovers", 303);
    })
    .post("/defaults", async (context) => {
      const fields = await context.req.parseBody();
      const defaults = Object.fromEntries(
        defaultNames.map((name) => [name, Number(fields[name] || NaN)]),
      ) as Defaults;
      if (
        !defaultNames.every(
          (name) =>
            Number.isSafeInteger(defaults[name]) &&
            defaults[name] >= 1 &&
            defaults[name] <= largestDefault,
        )
      ) {
        return context.html(
          leftoversRefused(`Each default is a whole number from 1 to ${largestDefault}.`),
          400,
        );
      }
      store.setDefaults(defaults, clock());
      return context.redirect("/leftovers", 303);
    })
    .post("/session/end", (context) => {
      store.endSessionFromPhone(clock());
      return context.redirect("/", 303);
    });
  return { terminal, backoffice };
}
