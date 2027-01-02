import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, type TestContext, test } from "node:test";
import { serve } from "@hono/node-server";
import { PNG } from "pngjs";
import { createApp, pressFields, terminalHeaders, tokenScheme } from "./app.ts";
import type { Clock } from "./clock.ts";
import { conduct } from "./conductor.ts";
import type { Firmware } from "./firmware.ts";
import { encodePng } from "./png.ts";
import { contentHash, type Step, type Timer } from "./recipe.ts";
import { type Bitmap, createRenderer } from "./renderer.ts";
import { sessionStart } from "./screens.ts";
import { currentScreen } from "./session.ts";
import { unfitSteps } from "./step-sizes.ts";
import { isBeingCooked, openLiveOrFixtureStore, type Store } from "./store.ts";

const goldenDirectory = new URL("../fixtures/golden/", import.meta.url);
const diffDirectory = new URL("../fixtures/diffs/", import.meta.url);

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-terminal-"));
const fixtureStorePath = join(temporaryDirectory, "fixture.sqlite");
const store = openLiveOrFixtureStore(undefined, fixtureStorePath);
const renderer = createRenderer();
const fixedNow = new Date("2026-12-06T18:30:00Z");
const fixedClock: Clock = () => fixedNow;
const { terminal, backoffice } = createApp(renderer, store, fixedClock);
const server = serve({ fetch: terminal.fetch, port: 0 });
await once(server, "listening");
const { port } = server.address() as AddressInfo;
const freshStores: Store[] = [];
after(async () => {
  server.close();
  await renderer.close();
  store.close();
  for (const freshStore of freshStores) freshStore.close();
  rmSync(temporaryDirectory, { recursive: true });
});

function postTerminal(headers: Record<string, string> = {}, body?: string) {
  return fetch(`http://localhost:${port}/terminal`, { method: "POST", headers, body });
}

function press(
  sequence: number,
  frameId: string | null,
  stop = "",
  key = "next",
  pressedAt = fixedNow,
) {
  return [
    `${pressFields.sequence}=${sequence}`,
    `${pressFields.frameId}=${frameId}`,
    `${pressFields.key}=${key}`,
    `${pressFields.moveStop}=${stop}`,
    `${pressFields.unixSeconds}=${Math.floor(pressedAt.getTime() / 1000)}`,
  ].join(" ");
}

let lastSequence = 0;

function nextPress(frameId: string | null, stop = "", pressedAt = fixedNow) {
  lastSequence++;
  return press(lastSequence, frameId, stop, "next", pressedAt);
}

function gridPress(frameId: string | null, pressedAt = fixedNow) {
  lastSequence++;
  return press(lastSequence, frameId, "", "grid", pressedAt);
}

function backPress(frameId: string | null, pressedAt = fixedNow) {
  lastSequence++;
  return press(lastSequence, frameId, "", "back", pressedAt);
}

function undoPress(frameId: string | null, pressedAt = fixedNow) {
  lastSequence++;
  return press(lastSequence, frameId, "", "undo", pressedAt);
}

function pressLog(log: { mock: { calls: { arguments: unknown[] }[] } }) {
  return log.mock.calls
    .map((call) => call.arguments.join(" "))
    .filter((line) => line.startsWith("press "));
}

async function frameOf(response: Response) {
  return Buffer.from(await response.arrayBuffer());
}

function withToken(token: string) {
  return { [terminalHeaders.token]: `${tokenScheme} ${token}` };
}

async function openSessionStart(token: Record<string, string>) {
  const home = await postTerminal(token);
  return postTerminal(token, nextPress(home.headers.get(terminalHeaders.frameId)));
}

function planOnly(recipeId: string, multiplier = 1) {
  for (const { recipe } of store.plan(fixedNow)) store.removeFromPlan(recipe.id, fixedNow);
  return store.planRecipe(recipeId, fixedNow, multiplier);
}

function freshTerminal(
  clock: Clock = fixedClock,
  storePath = join(temporaryDirectory, `fresh-${freshStores.length}.sqlite`),
  firmware?: Firmware,
) {
  const freshStore = openLiveOrFixtureStore(undefined, storePath);
  freshStores.push(freshStore);
  const apps = createApp(renderer, freshStore, clock, undefined, firmware);
  const token = withToken(freshStore.mintToken());
  const post = (body?: string, headers: Record<string, string> = {}) =>
    apps.terminal.request("/terminal", { method: "POST", headers: { ...token, ...headers }, body });
  const getFirmware = (version: string, headers: Record<string, string> = token) =>
    apps.terminal.request(`/terminal/firmware/${version}`, { headers });
  const postFromPhone = (path: string, fields: Record<string, string> = {}) =>
    apps.backoffice.request(path, {
      method: "POST",
      headers: { Origin: "http://localhost" },
      body: new URLSearchParams(fields),
    });
  return {
    store: freshStore,
    storePath,
    token,
    post,
    getFirmware,
    postFromPhone,
    backoffice: apps.backoffice,
  };
}

function difference(expected: Buffer, actual: Buffer): Bitmap {
  const expectedImage = PNG.sync.read(expected);
  const actualImage = PNG.sync.read(actual);
  const pixelCount = expectedImage.width * expectedImage.height;
  const bits = new Uint8Array(pixelCount / 8).fill(0xff);
  for (let pixel = 0; pixel < pixelCount; pixel++) {
    if (expectedImage.data[pixel * 4] !== actualImage.data[pixel * 4]) {
      bits[pixel >> 3] &= ~(0x80 >> (pixel & 7));
    }
  }
  return { width: expectedImage.width, height: expectedImage.height, bits };
}

function assertMatchesGolden(name: string, frame: Buffer) {
  const goldenPath = new URL(`${name}.png`, goldenDirectory);
  const golden = existsSync(goldenPath) ? readFileSync(goldenPath) : undefined;
  if (golden?.equals(frame)) return;
  mkdirSync(diffDirectory, { recursive: true });
  writeFileSync(new URL(`${name}.png`, diffDirectory), frame);
  if (golden)
    writeFileSync(new URL(`${name}.diff.png`, diffDirectory), encodePng(difference(golden, frame)));
  assert.fail(
    `${name} differs from fixtures/golden/${name}.png; the frame and its diff are in fixtures/diffs/`,
  );
}

test("POST /terminal with the token answers home's empty state as a 1-bit frame", async () => {
  const response = await postTerminal(withToken(store.mintToken()));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.match(response.headers.get(terminalHeaders.frameId) ?? "", /^[0-9a-f]{16}$/);
  assert.equal(response.headers.get("date"), fixedNow.toUTCString(), "Date is the server's clock");
  const frame = Buffer.from(await response.arrayBuffer());
  assert.deepEqual(
    {
      width: frame.readUInt32BE(16),
      height: frame.readUInt32BE(20),
      bitDepth: frame[24],
      colourType: frame[25],
      interlace: frame[28],
    },
    { width: 800, height: 480, bitDepth: 1, colourType: 0, interlace: 0 },
  );
  assertMatchesGolden("home-empty", frame);
});

for (const recipe of store.recipes()) {
  test(`after planning ${recipe.id}, Next walks from home through session start and each step screen, and back to home`, async (context: TestContext) => {
    const terminal = freshTerminal();
    assert.equal(terminal.store.planRecipe(recipe.id, fixedNow), true);
    const expectedFrames = [
      `home-${recipe.id}`,
      `session-start-${recipe.id}`,
      ...recipe.source.steps.map((_, index) => `step-${recipe.id}-${index + 1}`),
      "home-empty",
    ];
    let body: string | undefined;
    for (const frameName of expectedFrames) {
      const response = await terminal.post(body);
      assert.equal(response.status, 200);
      const frame = Buffer.from(await response.arrayBuffer());
      await context.test(frameName, () => {
        assert.equal(response.headers.get(terminalHeaders.refreshKind), "partial");
        assertMatchesGolden(frameName, frame);
      });
      body = nextPress(response.headers.get(terminalHeaders.frameId));
    }
    assert.deepEqual(terminal.store.plan(fixedNow), []);
  });
}

test("each reply carries the offset of the server's local time from UTC, in minutes east", async () => {
  const zoneBefore = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  try {
    const response = await postTerminal(withToken(store.mintToken()));
    assert.equal(response.headers.get(terminalHeaders.utcOffsetMinutes), "540");
  } finally {
    if (zoneBefore === undefined) delete process.env.TZ;
    else process.env.TZ = zoneBefore;
  }
});

test("each reply names the next wake, 1 h ahead", async () => {
  const home = await freshTerminal().post();
  assert.equal(home.headers.get(terminalHeaders.nextWakeSeconds), "3600");
});

test("each reply says how long a press keeps the terminal awake: 30 s, and 10 min in a session", async () => {
  const terminal = freshTerminal();
  const home = await terminal.post();
  assert.equal(home.headers.get(terminalHeaders.stayAwakeSeconds), "30");
  const firstStep = await openFirstStep(terminal, "fixture-plain-rice");
  assert.equal(firstStep.headers.get(terminalHeaders.stayAwakeSeconds), "600");
});

function answersInSession(response: Response) {
  return response.headers.get(terminalHeaders.stayAwakeSeconds) === "600";
}

test("a scheduled wake gets a full refresh on home and a partial one on a step screen", async () => {
  const terminal = freshTerminal();
  const refreshKindOnScheduledWake = async () => {
    const response = await terminal.post(undefined, { [terminalHeaders.wakeReason]: "refresh" });
    return response.headers.get(terminalHeaders.refreshKind);
  };
  assert.equal(await refreshKindOnScheduledWake(), "full");
  await openFirstStep(terminal, "fixture-plain-rice");
  assert.equal(await refreshKindOnScheduledWake(), "partial");
});

const carriedFirmware: Firmware = {
  version: "5d1c0a9be274",
  bytes: Buffer.from([0xe9, 0x00, 0xff, 0x0a, 0x0d, 0x80]),
};
const otherVersion = "a3f27c60d81e";

function terminalWithFirmware(clock?: Clock, storePath?: string, firmware = carriedFirmware) {
  return freshTerminal(clock, storePath, firmware);
}

async function offeredFirmware(
  terminal: ReturnType<typeof freshTerminal>,
  headers: Record<string, string> = {},
  body?: string,
) {
  const response = await terminal.post(body, {
    [terminalHeaders.wakeReason]: "refresh",
    [terminalHeaders.firmwareVersion]: otherVersion,
    [terminalHeaders.batteryMillivolts]: "4012",
    ...headers,
  });
  assert.equal(response.status, 200);
  return response.headers.get(terminalHeaders.firmwareToInstall);
}

test("a scheduled wake on home that reports another version than evey's is answered with the version to install", async () => {
  assert.equal(await offeredFirmware(terminalWithFirmware()), carriedFirmware.version);
});

test("no firmware is offered with a press, at a boot or a key's wake, on a low battery, to the version carried, to no version, or by an evey that carries none", async () => {
  const terminal = terminalWithFirmware();
  const home = (await terminal.post()).headers.get(terminalHeaders.frameId);
  const body = backPress(home);
  assert.equal(await offeredFirmware(terminal, {}, body), null, "a press");
  assert.equal(await offeredFirmware(terminal, {}, body), null, "a replayed press");
  const unoffered: Record<string, Record<string, string>> = {
    "a boot": { [terminalHeaders.wakeReason]: "boot" },
    "a key": { [terminalHeaders.wakeReason]: "key" },
    "a low battery": { [terminalHeaders.batteryMillivolts]: "3489" },
    "the version carried": { [terminalHeaders.firmwareVersion]: carriedFirmware.version },
    "no version": { [terminalHeaders.firmwareVersion]: "" },
  };
  for (const [condition, headers] of Object.entries(unoffered)) {
    assert.equal(await offeredFirmware(terminal, headers), null, condition);
    assert.equal(await offeredFirmware(terminal), carriedFirmware.version, `after ${condition}`);
  }
  assert.equal(await offeredFirmware(freshTerminal()), null, "none carried");
});

test("no firmware is offered on session start, on batch start or in a session", async () => {
  const terminal = terminalWithFirmware();
  await planFromPhone(terminal, [riceId, 1], [curryId, 1]);
  const batchStart = await openBatchStart(terminal);
  assert.equal(await offeredFirmware(terminal), null, "batch start");
  const home = await back(terminal, batchStart);
  assert.equal(await offeredFirmware(terminal), carriedFirmware.version, "home again");
  const sessionStart = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assert.equal(await offeredFirmware(terminal), null, "session start");
  await terminal.post(nextPress(sessionStart.headers.get(terminalHeaders.frameId)));
  assert.equal(await offeredFirmware(terminal), null, "a session");
});

test("the token fetches the carried version's bytes whole; another version is not found", async () => {
  const terminal = terminalWithFirmware();
  const response = await terminal.getFirmware(carriedFirmware.version);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/octet-stream");
  assert.deepEqual(await frameOf(response), carriedFirmware.bytes);
  assert.equal((await terminal.getFirmware(otherVersion)).status, 404);
  assert.equal((await terminal.getFirmware(carriedFirmware.version, {})).status, 401);
  assert.equal((await freshTerminal().getFirmware(carriedFirmware.version)).status, 404);
});

test("a release taken back offers the firmware it had before", async () => {
  const newer = terminalWithFirmware(fixedClock, undefined, {
    version: otherVersion,
    bytes: Buffer.from("newer"),
  });
  assert.equal(await offeredFirmware(newer), null);
  const takenBack = terminalWithFirmware(fixedClock, newer.storePath);
  assert.equal(await offeredFirmware(takenBack), carriedFirmware.version);
});

const hourMs = 60 * 60 * 1000;

async function weekSaysOldFirmware({
  backoffice,
}: Pick<ReturnType<typeof createApp>, "backoffice">) {
  return (await (await backoffice.request("/week")).text()).includes("Old firmware");
}

const reporting = (version: string) => ({ [terminalHeaders.firmwareVersion]: version });

test("Week says the terminal is on the old firmware a day after its first request with another version, until one reports the right version", async () => {
  let now = fixedNow;
  const terminal = terminalWithFirmware(() => now);
  const saidAfter = async (elapsedMs: number, version?: string) => {
    now = new Date(fixedNow.getTime() + elapsedMs);
    if (version !== undefined) await terminal.post(undefined, reporting(version));
    return weekSaysOldFirmware(terminal);
  };
  assert.equal(await saidAfter(0, otherVersion), false);
  assert.equal(await saidAfter(23 * hourMs, otherVersion), false);
  assert.equal(await saidAfter(24 * hourMs - 1), false);
  assert.equal(await saidAfter(24 * hourMs), true);
  assert.equal(await saidAfter(25 * hourMs, ""), true, "no version changes nothing");
  assert.equal(await saidAfter(26 * hourMs, carriedFirmware.version), false);
  assert.equal(await saidAfter(60 * hourMs, ""), false, "no version changes nothing");
  assert.equal(await saidAfter(61 * hourMs, otherVersion), false, "the day starts again");
  assert.equal(await saidAfter(85 * hourMs - 1), false);
  assert.equal(await saidAfter(85 * hourMs), true);
});

test("the day on the old firmware counts from its first request across a server restart, and an evey that carries no firmware ends it", async () => {
  let now = fixedNow;
  const terminal = terminalWithFirmware(() => now);
  await terminal.post(undefined, reporting(otherVersion));
  const restartedStore = openLiveOrFixtureStore(undefined, terminal.storePath);
  freshStores.push(restartedStore);
  const restartWith = (firmware?: Firmware) =>
    createApp(renderer, restartedStore, () => now, undefined, firmware);
  const reportOtherVersion = async (apps: ReturnType<typeof createApp>) => {
    const headers = { ...terminal.token, ...reporting(otherVersion) };
    const response = await apps.terminal.request("/terminal", { method: "POST", headers });
    assert.equal(response.status, 200);
  };
  const restarted = restartWith(carriedFirmware);
  now = new Date(fixedNow.getTime() + 23 * hourMs);
  await reportOtherVersion(restarted);
  assert.equal(await weekSaysOldFirmware(restarted), false);
  now = new Date(fixedNow.getTime() + 24 * hourMs);
  assert.equal(await weekSaysOldFirmware(restarted), true);
  const withoutFirmware = restartWith();
  await reportOtherVersion(withoutFirmware);
  assert.equal(await weekSaysOldFirmware(withoutFirmware), false);
});

test("a store saved before evey noted the old firmware opens with no line on Week, and counts a day from then", async () => {
  const { storePath } = freshTerminal();
  execFileSync("sqlite3", [
    storePath,
    `DROP TABLE terminal;
    CREATE TABLE terminal (id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL, last_sequence INTEGER NOT NULL DEFAULT 0, battery_millivolts INTEGER);
    INSERT INTO terminal VALUES (1, 'hash', 7, 4012);`,
  ]);
  let now = fixedNow;
  const terminal = terminalWithFirmware(() => now, storePath);
  assert.equal(await weekSaysOldFirmware(terminal), false);
  await terminal.post(undefined, reporting(otherVersion));
  assert.equal(await weekSaysOldFirmware(terminal), false);
  now = new Date(fixedNow.getTime() + 24 * hourMs);
  assert.equal(await weekSaysOldFirmware(terminal), true);
});

test("a session with no press for 12 h ages out: the next frame is home, without its recipe", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  await openFirstStep(terminal, "fixture-chicken-vegetable-curry");
  now = new Date(fixedNow.getTime() + 12 * hourMs - 60_000);
  assertMatchesGolden(
    "step-fixture-chicken-vegetable-curry-1",
    await frameOf(await terminal.post()),
  );
  now = new Date(fixedNow.getTime() + 12 * hourMs);
  assertMatchesGolden("home-empty", await frameOf(await terminal.post()));
});

function importOvernightRice(terminal: ReturnType<typeof freshTerminal>) {
  return importRiceWith(terminal, "fixture-overnight-rice", {
    soak: { timer: { minutes: 30, attention: "hands-on" } },
    cook: { timer: { minutes: 13 * 60, attention: "walk-away" } },
  });
}

function openOvernightRiceAfterItsWaitBegan(terminal: ReturnType<typeof freshTerminal>) {
  return openStep(terminal, importOvernightRice(terminal), 4);
}

test("a walk-away step longer than 12 h leaves the session open; it ages out 12 h after the step's minutes are over", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  await openOvernightRiceAfterItsWaitBegan(terminal);
  const inSessionAfter = async (elapsedMs: number) => {
    now = new Date(fixedNow.getTime() + elapsedMs);
    return answersInSession(await terminal.post());
  };
  assert.equal(await inSessionAfter(12 * hourMs + 60_000), true, "still waiting");
  assert.equal(await inSessionAfter(24 * hourMs), true, "11 h after the wait");
  assert.equal(await inSessionAfter(25 * hourMs - 60_000), true);
  assert.equal(await inSessionAfter(25 * hourMs), false);
  assert.deepEqual(terminal.store.plan(now), []);
});

test("a timer that doesn't say whether the cook stays is a wait: the session ages out 12 h after its minutes are over", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  await openStep(terminal, "fixture-plain-rice", 3);
  const soakEndsMs = fixedNow.getTime() + 30 * 60_000;
  now = new Date(soakEndsMs + 12 * hourMs - 60_000);
  assert.equal(answersInSession(await terminal.post()), true);
  now = new Date(soakEndsMs + 12 * hourMs);
  assert.equal(answersInSession(await terminal.post()), false);
});

test("a long wait counts from the time its Next was pressed, not from when the press arrived", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const recipeId = importOvernightRice(terminal);
  const cook = await openStep(terminal, recipeId, 3);
  now = new Date(fixedNow.getTime() + hourMs);
  await terminal.post(nextPress(cook.headers.get(terminalHeaders.frameId), "", fixedNow));
  now = new Date(fixedNow.getTime() + 25 * hourMs - 60_000);
  assert.equal(answersInSession(await terminal.post()), true);
  now = new Date(fixedNow.getTime() + 25 * hourMs);
  assert.equal(answersInSession(await terminal.post()), false);
});

test("a long Move on a long wait's Next takes back the wait too: the session ages out 12 h after the long Move", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const fluff = await openOvernightRiceAfterItsWaitBegan(terminal);
  await terminal.post(undoPress(fluff.headers.get(terminalHeaders.frameId)));
  now = new Date(fixedNow.getTime() + 12 * hourMs - 60_000);
  assert.equal(answersInSession(await terminal.post()), true);
  now = new Date(fixedNow.getTime() + 12 * hourMs);
  assert.equal(answersInSession(await terminal.post()), false);
});

test("a session ended early in a long wait and reopened with a long Move, or taken back a step, is still open 11 h after the wait", async () => {
  for (const takeBack of [undoPress, backPress]) {
    let now = fixedNow;
    const terminal = freshTerminal(() => now);
    let response = await openOvernightRiceAfterItsWaitBegan(terminal);
    if (takeBack === undoPress) {
      response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
      assert.equal(answersInSession(response), false);
    }
    const reopened = await terminal.post(takeBack(response.headers.get(terminalHeaders.frameId)));
    assert.equal(answersInSession(reopened), true);
    now = new Date(fixedNow.getTime() + 24 * hourMs);
    assert.equal(answersInSession(await terminal.post()), true, takeBack.name);
  }
});

async function openFirstStep(
  terminal: ReturnType<typeof freshTerminal>,
  recipeId: string,
  pressedAt = fixedNow,
) {
  assert.equal(terminal.store.planRecipe(recipeId, fixedNow), true);
  const sessionStart = await terminal.post(
    nextPress((await terminal.post()).headers.get(terminalHeaders.frameId), "", pressedAt),
  );
  return terminal.post(nextPress(sessionStart.headers.get(terminalHeaders.frameId), "", pressedAt));
}

test("End session on the plan page ends the session and logs it once; the terminal's next frame is home, without its recipe", async () => {
  const terminal = freshTerminal();
  const planPage = async () => (await terminal.backoffice.request("/week")).text();
  const endSession = (origin: string) =>
    terminal.backoffice.request("/session/end", { method: "POST", headers: { Origin: origin } });
  assert.equal(terminal.store.planRecipe("fixture-chicken-vegetable-curry", fixedNow), true);
  assert.ok(!(await planPage()).includes("End session"), "no button before the session starts");
  await openFirstStep(terminal, "fixture-chicken-vegetable-curry");
  assert.ok((await planPage()).includes("End session"));
  assert.equal((await endSession("https://elsewhere.example")).status, 403);
  const response = await endSession("http://localhost");
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/week");
  assert.ok(!(await planPage()).includes("End session"));
  assertMatchesGolden("home-empty", await frameOf(await terminal.post()));
  await endSession("http://localhost");
  assert.deepEqual(
    terminal.store.inputsSince(new Date(0)).map(({ kind }) => kind),
    ["recipe planned", "recipe planned", "session ended from the phone"],
  );
});

const planRice = { recipe: "fixture-plain-rice", multiplier: "1" };
const removeCurry = { recipe: "fixture-chicken-vegetable-curry" };

test("a recipe added mid-session leaves the session as it was; removing the recipe being cooked ends its session, and home shows the one added", async () => {
  const terminal = freshTerminal();
  const firstStep = await openFirstStep(terminal, "fixture-chicken-vegetable-curry");
  const secondStep = await terminal.post(nextPress(firstStep.headers.get(terminalHeaders.frameId)));
  const secondStepFrame = await frameOf(secondStep);
  assert.equal((await terminal.postFromPhone("/plan", planRice)).status, 303);
  assert.deepEqual(await frameOf(await terminal.post()), secondStepFrame);
  assert.equal((await terminal.postFromPhone("/plan/remove", removeCurry)).status, 303);
  assertMatchesGolden("home-fixture-plain-rice", await frameOf(await terminal.post()));
  assert.deepEqual(
    terminal.store.inputsSince(new Date(0)).map(({ kind }) => kind),
    ["recipe planned", "recipe planned", "recipe removed"],
  );
  const sessionStart = await terminal.post(
    nextPress((await terminal.post()).headers.get(terminalHeaders.frameId)),
  );
  assertMatchesGolden("session-start-fixture-plain-rice", await frameOf(sessionStart));
});

test("removing the recipe being cooked with no step done drops the session and takes nothing out of the pantry", async () => {
  const terminal = freshTerminal();
  terminal.store.putOnHand("carrot", new Date("2026-12-06T10:00:00"));
  await openFirstStep(terminal, "fixture-chicken-vegetable-curry");
  await terminal.postFromPhone("/plan", planRice);
  assert.equal((await terminal.postFromPhone("/plan/remove", removeCurry)).status, 303);
  assertMatchesGolden("home-fixture-plain-rice", await frameOf(await terminal.post()));
  assert.equal(terminal.store.onHand("carrot", "2026-12-06"), true);
});

test("a session saved before sessions carried an idle time ages out 12 h after it is first read", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  await openFirstStep(terminal, "fixture-chicken-vegetable-curry");
  execFileSync("sqlite3", [terminal.storePath, "UPDATE session SET idle_from = NULL"]);
  const inSessionAfter = async (elapsedMs: number) => {
    now = new Date(fixedNow.getTime() + elapsedMs);
    return answersInSession(await terminal.post());
  };
  assert.equal(await inSessionAfter(13 * hourMs), true, "first read");
  assert.equal(await inSessionAfter(25 * hourMs - 60_000), true);
  assert.equal(await inSessionAfter(25 * hourMs), false);
  assert.deepEqual(terminal.store.plan(now), []);
});

test("Remove or End session arriving 12 h after the last press finds the session aged out, and logs nothing", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  await openFirstStep(terminal, "fixture-chicken-vegetable-curry");
  now = new Date(fixedNow.getTime() + 12 * hourMs);
  await terminal.postFromPhone("/plan/remove", removeCurry);
  assert.deepEqual(terminal.store.plan(now), []);
  await openFirstStep(terminal, "fixture-plain-rice", now);
  now = new Date(fixedNow.getTime() + 36 * hourMs);
  await terminal.postFromPhone("/session/end");
  assert.deepEqual(terminal.store.plan(now), []);
  assert.deepEqual(
    terminal.store.inputsSince(new Date(0)).map(({ kind }) => kind),
    ["recipe planned", "recipe planned"],
  );
});

test("a replayed Next on home or on the last step gets session start or home back", async () => {
  const terminal = freshTerminal();
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  const home = await terminal.post();
  const openPress = nextPress(home.headers.get(terminalHeaders.frameId));
  await terminal.post(openPress);
  const sessionStart = await terminal.post(openPress);
  assertMatchesGolden("session-start-fixture-plain-rice", await frameOf(sessionStart));
  let response = sessionStart;
  for (let pressCount = 0; pressCount < 4; pressCount++) {
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
  }
  const lastPress = nextPress(response.headers.get(terminalHeaders.frameId));
  await terminal.post(lastPress);
  assertMatchesGolden("home-empty", await frameOf(await terminal.post(lastPress)));
});

test("a wake keeps session start on screen", async () => {
  const terminal = freshTerminal();
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  const home = await terminal.post();
  await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("session-start-fixture-plain-rice", await frameOf(await terminal.post()));
});

test("a recipe planned from the backoffice at ×2 makes Next on home open its session start showing ×2", async () => {
  const terminal = freshTerminal();
  const planResponse = await terminal.postFromPhone("/plan", {
    recipe: "fixture-ginger-pork-bowl",
    multiplier: "2",
  });
  assert.equal(planResponse.status, 303);
  const home = await terminal.post();
  const sessionStart = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("session-start-fixture-ginger-pork-bowl-x2", await frameOf(sessionStart));
});

async function walkToSessionEnd(terminal: ReturnType<typeof freshTerminal>, stepCount: number) {
  let response = await terminal.post();
  const frames: Response[] = [];
  for (let pressCount = 0; pressCount < stepCount + 2; pressCount++) {
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
    frames.push(response);
  }
  return { sessionStart: frames[0], lastStep: frames[stepCount], homeAfter: frames[stepCount + 1] };
}

const planOnPhone = async (terminal: ReturnType<typeof freshTerminal>) =>
  [
    ...(await (await terminal.backoffice.request("/week")).text()).matchAll(
      /<li class="planned"[^>]*>.*?<span class="name">(.*?)<\/span>[\s\S]*?<output>×(\d)</g,
    ),
  ].map(([, name, multiplier]) => `${name} ×${multiplier}`);

test("with three recipes planned, Next with nothing highlighted opens the first's session start; its last Next removes that recipe only and shows home with the two left", async () => {
  const terminal = freshTerminal();
  const curryId = "fixture-chicken-vegetable-curry";
  assert.equal(terminal.store.planRecipe(curryId, fixedNow), true);
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow, 2), true);
  const { sessionStart, homeAfter } = await walkToSessionEnd(terminal, 6);
  assertMatchesGolden(`session-start-${curryId}`, await frameOf(sessionStart));
  assertMatchesGolden("home-two-planned", await frameOf(homeAfter.clone()));
  assert.deepEqual(await planOnPhone(terminal), ["Plain rice ×1", "Ginger pork rice bowl ×2"]);
  const nextSessionStart = await terminal.post(
    nextPress(homeAfter.headers.get(terminalHeaders.frameId)),
  );
  assertMatchesGolden("session-start-fixture-plain-rice", await frameOf(nextSessionStart));
});

test("a long Move on the home after the last Next reopens the session and puts the recipe back in its place at its multiplier", async () => {
  const terminal = freshTerminal();
  const minuteBefore = new Date(fixedNow.getTime() - 60_000);
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", minuteBefore, 2), true);
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  const { lastStep, homeAfter } = await walkToSessionEnd(terminal, 4);
  const lastStepFrame = await frameOf(lastStep);
  assert.deepEqual(await planOnPhone(terminal), ["Plain rice ×1"]);
  const reopened = await terminal.post(undoPress(homeAfter.headers.get(terminalHeaders.frameId)));
  assert.deepEqual(await frameOf(reopened), lastStepFrame);
  assert.deepEqual(await planOnPhone(terminal), ["Ginger pork rice bowl ×2", "Plain rice ×1"]);
});

test("a long Move puts the cooked recipe back ahead of one planned after its last Next", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  const { homeAfter } = await walkToSessionEnd(terminal, 4);
  now = new Date(fixedNow.getTime() + 60_000);
  await terminal.postFromPhone("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "1" });
  await terminal.post(undoPress(homeAfter.headers.get(terminalHeaders.frameId)));
  assert.deepEqual(await planOnPhone(terminal), ["Plain rice ×1", "Ginger pork rice bowl ×1"]);
  assert.equal(terminal.store.session(now)?.recipeId, "fixture-plain-rice");
});

test("a recipe whose session is running stays in the plan past its 7 days, so the session keeps its multiplier", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow, 2), true);
  now = new Date(fixedNow.getTime() + 7 * 24 * hourMs - hourMs);
  const home = await terminal.post();
  const sessionStart = await terminal.post(
    nextPress(home.headers.get(terminalHeaders.frameId), "", now),
  );
  const firstStep = await terminal.post(
    nextPress(sessionStart.headers.get(terminalHeaders.frameId), "", now),
  );
  const firstStepFrame = await frameOf(firstStep);
  now = new Date(fixedNow.getTime() + 7 * 24 * hourMs + hourMs);
  assert.deepEqual(await frameOf(await terminal.post()), firstStepFrame);
  assert.deepEqual(await planOnPhone(terminal), ["Ginger pork rice bowl ×2"]);
});

test("a plan set after home was fetched with none: one Next naming that home opens its session start", async () => {
  const terminal = freshTerminal();
  const home = await terminal.post();
  assertMatchesGolden("home-empty", await frameOf(home));
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  const response = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("session-start-fixture-plain-rice", await frameOf(response));
});

test("a recipe removed after home showed it first: one Next naming that home opens the next planned recipe's session start", async () => {
  const terminal = freshTerminal();
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow), true);
  const home = await terminal.post();
  terminal.store.removeFromPlan("fixture-plain-rice", fixedNow);
  const response = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("session-start-fixture-ginger-pork-bowl", await frameOf(response));
});

test("Next on a session start whose recipe was removed starts no session and answers home with the next planned recipe", async () => {
  const terminal = freshTerminal();
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow), true);
  const home = await terminal.post();
  const oldSessionStart = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("session-start-fixture-plain-rice", await frameOf(oldSessionStart));
  terminal.store.removeFromPlan("fixture-plain-rice", fixedNow);
  const response = await terminal.post(
    nextPress(oldSessionStart.headers.get(terminalHeaders.frameId)),
  );
  assertMatchesGolden("home-fixture-ginger-pork-bowl", await frameOf(response));
  assert.equal(terminal.store.session(fixedNow), undefined);
});

test("at ×2 the curry's session start lists its ingredients with the amounts its first step screen shows", async () => {
  const terminal = freshTerminal();
  assert.equal(terminal.store.planRecipe("fixture-chicken-vegetable-curry", fixedNow, 2), true);
  const home = await terminal.post();
  const sessionStart = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden(
    "session-start-fixture-chicken-vegetable-curry-x2",
    await frameOf(sessionStart.clone()),
  );
  const firstStep = await terminal.post(
    nextPress(sessionStart.headers.get(terminalHeaders.frameId)),
  );
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-x2-1", await frameOf(firstStep));
});

test("Next on a session start whose plan was set again at another multiplier answers session start at the new one, and Next there starts the session", async () => {
  const terminal = freshTerminal();
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow), true);
  const home = await terminal.post();
  const oldSessionStart = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("session-start-fixture-ginger-pork-bowl", await frameOf(oldSessionStart));
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow, 2), true);
  const newSessionStart = await terminal.post(
    nextPress(oldSessionStart.headers.get(terminalHeaders.frameId)),
  );
  assertMatchesGolden(
    "session-start-fixture-ginger-pork-bowl-x2",
    await frameOf(newSessionStart.clone()),
  );
  assert.equal(terminal.store.session(fixedNow), undefined);
  await terminal.post(nextPress(newSessionStart.headers.get(terminalHeaders.frameId)));
  assert.equal(terminal.store.session(fixedNow)?.recipeId, "fixture-ginger-pork-bowl");
});

test("at ×2, Next walks the pancake's steps with scaled amounts and runs its one-portion pan step in two rounds", async (context: TestContext) => {
  assert.equal(planOnly("fixture-chicken-cabbage-pancake", 2), true);
  const token = withToken(store.mintToken());
  let response = await openSessionStart(token);
  assertMatchesGolden(
    "session-start-fixture-chicken-cabbage-pancake-x2",
    await frameOf(response.clone()),
  );
  const expectedFrames = ["1", "2", "3", "4-round-1", "4-round-2", "5"].map(
    (suffix) => `step-fixture-chicken-cabbage-pancake-x2-${suffix}`,
  );
  for (const frameName of expectedFrames) {
    response = await postTerminal(token, nextPress(response.headers.get(terminalHeaders.frameId)));
    const frame = await frameOf(response);
    await context.test(frameName, () => assertMatchesGolden(frameName, frame));
  }
  response = await postTerminal(token, nextPress(response.headers.get(terminalHeaders.frameId)));
  assert.equal(answersInSession(response), false);
});

test("two Next presses naming the same round's frame finish one round", async () => {
  assert.equal(planOnly("fixture-chicken-cabbage-pancake", 2), true);
  const token = withToken(store.mintToken());
  let frameId = (await openSessionStart(token)).headers.get(terminalHeaders.frameId);
  for (let i = 0; i < 4; i++) {
    frameId = (await postTerminal(token, nextPress(frameId))).headers.get(terminalHeaders.frameId);
  }
  await postTerminal(token, nextPress(frameId));
  const response = await postTerminal(token, nextPress(frameId));
  assertMatchesGolden("step-fixture-chicken-cabbage-pancake-x2-4-round-2", await frameOf(response));
});

test("planning an unknown recipe fails and leaves the plan as it was", async () => {
  const token = store.mintToken();
  assert.equal(planOnly("fixture-plain-rice"), true);
  const frameBefore = await (await postTerminal(withToken(token))).arrayBuffer();
  assert.equal(store.planRecipe("no-such-recipe", fixedNow), false);
  const frameAfter = await (await postTerminal(withToken(token))).arrayBuffer();
  assert.deepEqual(Buffer.from(frameAfter), Buffer.from(frameBefore));
});

test("the terminal app answers 404 for / and every backoffice route", async () => {
  const paths = new Set(["/", ...backoffice.routes.map((route) => route.path)]);
  for (const path of paths) {
    assert.equal((await terminal.request(path)).status, 404, path);
  }
});

test("POST /terminal without the token answers 401 and no frame", async () => {
  store.mintToken();
  const response = await postTerminal();
  assert.equal(response.status, 401);
  assert.notEqual(response.headers.get("content-type"), "image/png");
});

test("minting a new token retires the previous one, and the store keeps only a hash", async () => {
  const retired = store.mintToken();
  const current = store.mintToken();
  assert.equal((await postTerminal(withToken(retired))).status, 401);
  assert.equal((await postTerminal(withToken(`${current}x`))).status, 401);
  assert.equal((await postTerminal(withToken(current))).status, 200);
  assert.equal(readFileSync(fixtureStorePath).includes(current), false);
});

test("POST /terminal logs the battery, RSSI, firmware version and wake reason", async (context) => {
  const log = context.mock.method(console, "log", () => {});
  await postTerminal({
    ...withToken(store.mintToken()),
    [terminalHeaders.batteryMillivolts]: "4012",
    [terminalHeaders.rssi]: "-61",
    [terminalHeaders.firmwareVersion]: "0.1.0",
    [terminalHeaders.wakeReason]: "key",
  });
  assert.deepEqual(
    log.mock.calls.map((call) => call.arguments.join(" ")),
    ["terminal Battery-Millivolts=4012 RSSI=-61 Firmware-Version=0.1.0 Wake-Reason=key"],
  );
});

test("after a server restart mid-session, the next POST answers the same step screen", async () => {
  assert.equal(planOnly("fixture-ginger-pork-bowl"), true);
  const token = withToken(store.mintToken());
  const sessionStart = await openSessionStart(token);
  const stepOne = await postTerminal(
    token,
    nextPress(sessionStart.headers.get(terminalHeaders.frameId)),
  );
  const frameBeforeRestart = Buffer.from(await stepOne.arrayBuffer());

  const restartedStore = openLiveOrFixtureStore(undefined, fixtureStorePath);
  const restartedApp = createApp(renderer, restartedStore, fixedClock).terminal;
  const postRestarted = (body?: string) =>
    restartedApp.request("/terminal", { method: "POST", headers: token, body });
  let response = await postRestarted();
  assert.equal(response.headers.get(terminalHeaders.refreshKind), "partial");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), frameBeforeRestart);

  for (let i = 0; i < 4; i++) {
    response = await postRestarted(nextPress(response.headers.get(terminalHeaders.frameId)));
  }
  assert.equal(answersInSession(response), false);
  restartedStore.close();
});

test("the same press body sent twice marks one step done; the log shows applied, then replayed", async (context) => {
  assert.equal(planOnly("fixture-ginger-pork-bowl"), true);
  const token = withToken(store.mintToken());
  const sessionStartId = (await openSessionStart(token)).headers.get(terminalHeaders.frameId);
  const body = nextPress(sessionStartId);
  const log = context.mock.method(console, "log", () => {});
  await postTerminal(token, body);
  assertMatchesGolden(
    "step-fixture-ginger-pork-bowl-1",
    await frameOf(await postTerminal(token, body)),
  );
  assert.deepEqual(pressLog(log), [
    `press applied sequence=${lastSequence} frame=${sessionStartId} key=next`,
    `press replayed sequence=${lastSequence} frame=${sessionStartId} key=next`,
  ]);
});

test("two Next presses with consecutive sequence numbers naming the same frame mark one step done", async () => {
  assert.equal(planOnly("fixture-plain-rice"), true);
  const token = withToken(store.mintToken());
  const sessionStartId = (await openSessionStart(token)).headers.get(terminalHeaders.frameId);
  const stepOne = await postTerminal(token, nextPress(sessionStartId));
  const stepOneId = stepOne.headers.get(terminalHeaders.frameId);
  await postTerminal(token, nextPress(stepOneId));
  const response = await postTerminal(token, nextPress(stepOneId));
  assertMatchesGolden("step-fixture-plain-rice-2", await frameOf(response));
});

test("removing the recipe being cooked abandons its session; presses naming its frames change nothing and get home with the next planned recipe", async () => {
  const terminal = freshTerminal();
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow), true);
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  const firstHome = await terminal.post();
  const sessionStart = await terminal.post(
    nextPress(firstHome.headers.get(terminalHeaders.frameId)),
  );
  const sessionStartId = sessionStart.headers.get(terminalHeaders.frameId);
  const stepOne = await terminal.post(nextPress(sessionStartId));
  terminal.store.removeFromPlan("fixture-ginger-pork-bowl", fixedNow);
  const oldFrames = [sessionStartId, stepOne.headers.get(terminalHeaders.frameId)];
  const home = await terminal.post(oldFrames.map((frameId) => nextPress(frameId)).join("\n"));
  assertMatchesGolden("home-fixture-plain-rice", await frameOf(home.clone()));
  assert.equal(terminal.store.session(fixedNow), undefined);
  const response = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("session-start-fixture-plain-rice", await frameOf(response));
});

test("after a fresh token is minted, sequence number 1 is accepted again", async (context) => {
  assert.equal(planOnly("fixture-plain-rice"), true);
  const retired = withToken(store.mintToken());
  const homeId = (await postTerminal(retired)).headers.get(terminalHeaders.frameId);
  const sessionStart = await postTerminal(retired, press(1, homeId));
  const sessionStartId = sessionStart.headers.get(terminalHeaders.frameId);
  const stepOne = await postTerminal(retired, press(2, sessionStartId));
  const stepOneId = stepOne.headers.get(terminalHeaders.frameId);
  const token = withToken(store.mintToken());
  const log = context.mock.method(console, "log", () => {});
  const response = await postTerminal(token, press(1, stepOneId));
  assertMatchesGolden("step-fixture-plain-rice-2", await frameOf(response));
  assert.deepEqual(pressLog(log), [`press applied sequence=1 frame=${stepOneId} key=next`]);
});

test("several presses in one body apply in sequence-number order", async () => {
  assert.equal(planOnly("fixture-chicken-vegetable-curry"), true);
  const token = withToken(store.mintToken());
  const sessionStartId = (await openSessionStart(token)).headers.get(terminalHeaders.frameId);
  const stepOne = await postTerminal(token, nextPress(sessionStartId));
  assert.equal(planOnly("fixture-chicken-vegetable-curry"), true);
  const startPress = nextPress(sessionStartId);
  const stepOnePress = nextPress(stepOne.headers.get(terminalHeaders.frameId));
  const response = await postTerminal(token, `${stepOnePress}\nkey=next\n${startPress}\n`);
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-2", await frameOf(response));
});

test("session start credits a recipe from a source with no series by its author alone", async () => {
  const fresh = freshTerminal();
  const soup = fresh.store.recipe("fixture-miso-soup") ?? assert.fail("no soup");
  const reference = { author: "Fixture Site", link: "https://example.com/miso-soup" };
  const credited = { ...soup, source: { ...soup.source, reference } };
  assert.deepEqual(fresh.store.importRecipe(credited), []);
  fresh.store.planRecipe(soup.id, fixedNow);
  const home = await fresh.post();
  const start = await fresh.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("session-start-author-only", await frameOf(start));
});

test("a step that overflows at the smallest type fails the frame with its recipe and step id", async (context) => {
  const pancake = store.recipe("fixture-chicken-cabbage-pancake");
  assert.ok(pancake);
  const [batter, ...laterSteps] = pancake.source.steps;
  const overflowing = {
    ...pancake,
    id: "fixture-overflowing-step",
    source: {
      ...pancake.source,
      steps: [
        { ...batter, text: "Whisk the flour, egg and water into a smooth batter ".repeat(30) },
        ...laterSteps,
      ],
    },
  };
  assert.deepEqual(store.importRecipe(overflowing), []);
  assert.equal(planOnly(overflowing.id), true);
  const token = withToken(store.mintToken());
  const sessionStartId = (await openSessionStart(token)).headers.get(terminalHeaders.frameId);
  const errorLog = context.mock.method(console, "error", () => {});
  const response = await postTerminal(token, nextPress(sessionStartId));
  assert.equal(response.status, 500);
  assert.match(
    String(errorLog.mock.calls[0]?.arguments[0]),
    /fixture-overflowing-step step batter doesn't fit/,
  );
});

function pressStop(
  terminal: ReturnType<typeof freshTerminal>,
  response: Response,
  stop: number,
  pressedAt = fixedNow,
) {
  return terminal.post(
    nextPress(response.headers.get(terminalHeaders.frameId), String(stop), pressedAt),
  );
}

test("session start and a step frame send no Move stops", async () => {
  const terminal = freshTerminal();
  const step = await openFirstStep(terminal, "fixture-plain-rice");
  assert.equal(step.headers.get(terminalHeaders.moveStops), null);
  assert.equal(answersInSession(step), true);
  terminal.store.removeFromPlan("fixture-plain-rice", fixedNow);
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow), true);
  const home = await terminal.post();
  const sessionStart = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assert.equal(sessionStart.headers.get(terminalHeaders.moveStops), null);
});

test("a stop past home's last changes nothing", async () => {
  const terminal = freshTerminal();
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  const home = await terminal.post();
  assertMatchesGolden("home-fixture-plain-rice", await frameOf(await pressStop(terminal, home, 1)));
});

test("home's Move stops are the batch row, then each planned recipe in the order planned; Next on a recipe's stop opens that recipe's session start, and Next there starts its session at its multiplier", async () => {
  const terminal = freshTerminal();
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow), true);
  assert.equal(terminal.store.planRecipe("fixture-chicken-vegetable-curry", fixedNow, 2), true);
  const home = await terminal.post();
  assert.equal(
    home.headers.get(terminalHeaders.moveStops),
    "0,175,800,61 24,46,752,76 24,125,752,34",
  );
  assertMatchesGolden(
    "session-start-fixture-ginger-pork-bowl",
    await frameOf(await pressStop(terminal, home, 1)),
  );
  const sessionStart = await pressStop(terminal, home, 2);
  assertMatchesGolden(
    "session-start-fixture-chicken-vegetable-curry-x2",
    await frameOf(sessionStart.clone()),
  );
  const firstStep = await terminal.post(
    nextPress(sessionStart.headers.get(terminalHeaders.frameId)),
  );
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-x2-1", await frameOf(firstStep));
});

test("Next on the stop of a recipe that left the plan after home was drawn starts nothing and answers home as it now is", async () => {
  const terminal = freshTerminal();
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow), true);
  const home = await terminal.post();
  terminal.store.removeFromPlan("fixture-ginger-pork-bowl", fixedNow);
  const response = await pressStop(terminal, home, 2);
  assertMatchesGolden("home-fixture-plain-rice", await frameOf(response));
  assert.equal(terminal.store.session(fixedNow), undefined);
});

test("home lists four planned recipes as the first large and three rows, and six as the same four and +2 more", async () => {
  const terminal = freshTerminal();
  const plan = (recipeId: string, multiplier = 1) =>
    assert.equal(terminal.store.planRecipe(recipeId, fixedNow, multiplier), true);
  plan("fixture-ginger-pork-bowl");
  plan("fixture-chicken-cabbage-pancake", 2);
  plan("fixture-plain-rice");
  plan("fixture-chicken-vegetable-curry", 3);
  const fourPlanned = await terminal.post();
  assert.equal(fourPlanned.headers.get(terminalHeaders.moveStops)?.split(" ").length, 5);
  assertMatchesGolden("home-four-planned", await frameOf(fourPlanned));
  plan("fixture-miso-soup");
  plan("fixture-cucumber-pickle", 2);
  const sixPlanned = await terminal.post();
  assert.equal(sixPlanned.headers.get(terminalHeaders.moveStops)?.split(" ").length, 5);
  assertMatchesGolden("home-six-planned", await frameOf(sixPlanned));
});

test("a battery below 3490 mV shows low battery on home and in the backoffice until it reads above", async () => {
  const terminal = freshTerminal();
  const backofficeWarns = async () =>
    (await (await terminal.backoffice.request("/week")).text()).includes("Low battery");
  const battery = (millivolts: string) => ({ [terminalHeaders.batteryMillivolts]: millivolts });
  assertMatchesGolden("home-empty", await frameOf(await terminal.post(undefined, battery("3490"))));
  assert.equal(await backofficeWarns(), false);
  const low = await terminal.post(undefined, battery("3489"));
  assertMatchesGolden("home-low-battery", await frameOf(low));
  assert.equal(await backofficeWarns(), true);
  await terminal.post(undefined, battery(""));
  assert.equal(await backofficeWarns(), true, "a missing reading keeps the last one");
  assertMatchesGolden("home-empty", await frameOf(await terminal.post(undefined, battery("4012"))));
  assert.equal(await backofficeWarns(), false);
});

async function openThirdPancakeStep(terminal: ReturnType<typeof freshTerminal>) {
  let response = await openFirstStep(terminal, "fixture-chicken-cabbage-pancake");
  for (let pressCount = 0; pressCount < 2; pressCount++) {
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
  }
  return response;
}

test("Grid mid-session answers the process grid with the current step inverted and the steps done shaded, and a wake keeps it", async () => {
  const terminal = freshTerminal();
  const step = await openThirdPancakeStep(terminal);
  const grid = await terminal.post(gridPress(step.headers.get(terminalHeaders.frameId)));
  assert.equal(grid.headers.get(terminalHeaders.refreshKind), "partial");
  assertMatchesGolden("grid-fixture-chicken-cabbage-pancake-3", await frameOf(grid));
  assertMatchesGolden(
    "grid-fixture-chicken-cabbage-pancake-3",
    await frameOf(await terminal.post()),
  );
});

test("Grid again answers the step screen it left, and Next on the grid marks the step done on the step screen", async () => {
  const terminal = freshTerminal();
  const step = await openThirdPancakeStep(terminal);
  const stepFrame = await frameOf(step);
  assertMatchesGolden("step-fixture-chicken-cabbage-pancake-3", stepFrame);
  let grid = await terminal.post(gridPress(step.headers.get(terminalHeaders.frameId)));
  const back = await terminal.post(gridPress(grid.headers.get(terminalHeaders.frameId)));
  assert.equal(back.headers.get(terminalHeaders.refreshKind), "partial");
  assert.deepEqual(await frameOf(back), stepFrame);
  grid = await terminal.post(gridPress(back.headers.get(terminalHeaders.frameId)));
  const next = await terminal.post(nextPress(grid.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("step-fixture-chicken-cabbage-pancake-4", await frameOf(next));
});

test("a Grid press counts as a press: the session ages out 12 h after it, not after the last Next", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const step = await openFirstStep(terminal, "fixture-chicken-vegetable-curry");
  now = new Date(fixedNow.getTime() + 11 * hourMs);
  await terminal.post(gridPress(step.headers.get(terminalHeaders.frameId), now));
  const inSessionAfter = async (elapsedMs: number) => {
    now = new Date(fixedNow.getTime() + elapsedMs);
    return answersInSession(await terminal.post());
  };
  assert.equal(await inSessionAfter(23 * hourMs - 60_000), true);
  assert.equal(await inSessionAfter(23 * hourMs), false);
});

async function openStep(
  terminal: ReturnType<typeof freshTerminal>,
  recipeId: string,
  stepNumber: number,
) {
  let response = await openFirstStep(terminal, recipeId);
  for (let stepsDone = 1; stepsDone < stepNumber; stepsDone++) {
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
  }
  return response;
}

test("a store that kept words to explain shows a step in its source's words, a highlight from before changes nothing, a long Move passes over a word marked known, and its words are still there", async () => {
  const storePath = join(temporaryDirectory, "kept-words.sqlite");
  const before = freshTerminal(fixedClock, storePath);
  const firstStep = await openFirstStep(before, "fixture-ginger-pork-bowl");
  const drawnBefore = await before.post(nextPress(firstStep.headers.get(terminalHeaders.frameId)));
  const frameId = drawnBefore.headers.get(terminalHeaders.frameId);
  const keptWords = [
    'grate|{"word":"grate","localWord":"local grate"}|1',
    'ginger|{"word":"ginger","howTo":"peel it first"}|0',
    'mirin|{"word":"mirin","localWord":"local mirin"}|0',
    "",
  ].join("\n");
  execFileSync("sqlite3", [
    storePath,
    `CREATE TABLE vocabulary (key TEXT PRIMARY KEY, entry TEXT NOT NULL, known INTEGER NOT NULL DEFAULT 0);
    INSERT INTO vocabulary VALUES
      ('grate', '{"word":"grate","localWord":"local grate"}', 1),
      ('ginger', '{"word":"ginger","howTo":"peel it first"}', 0),
      ('mirin', '{"word":"mirin","localWord":"local mirin"}', 0);
    UPDATE frames SET shown = json_set(shown, '$.glossedEntries', json('[{"word":"mirin","localWord":"local mirin","known":false}]')) WHERE id = '${frameId}';
    INSERT INTO trail (entry) VALUES ('{"undoes":"word marked known","word":{"word":"grate"}}');`,
  ]);
  const terminal = freshTerminal(fixedClock, storePath);
  const secondStep = await pressStop(terminal, drawnBefore, 0);
  assertMatchesGolden("step-fixture-ginger-pork-bowl-2", await frameOf(secondStep.clone()));
  const undone = await undo(terminal, secondStep);
  assertMatchesGolden("step-fixture-ginger-pork-bowl-1", await frameOf(undone.clone()));
  assert.equal(undone.headers.get(terminalHeaders.moveStops), null);
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned", "undo"],
  );
  const wordsAfter = execFileSync("sqlite3", [storePath, "SELECT * FROM vocabulary"], {
    encoding: "utf8",
  });
  assert.equal(wordsAfter, keptWords);
});

test("a store that kept shelf names shows each ingredient's own name on session start, a step and the grid", async () => {
  const terminal = freshTerminal();
  for (const ingredient of terminal.store.ingredients()) {
    if (ingredient.owner === undefined) continue;
    const owner = { ...ingredient.owner, shelfName: "Shelf label" };
    terminal.store.putIngredient({ ...ingredient, owner });
  }
  const recipeId = "fixture-chicken-cabbage-pancake";
  terminal.store.planRecipe(recipeId, fixedNow);
  let shown = await terminal.post();
  for (const golden of [`session-start-${recipeId}`, `step-${recipeId}-1`, `step-${recipeId}-2`]) {
    shown = await terminal.post(nextPress(shown.headers.get(terminalHeaders.frameId)));
    assertMatchesGolden(golden, await frameOf(shown.clone()));
  }
  shown = await terminal.post(nextPress(shown.headers.get(terminalHeaders.frameId)));
  const grid = await terminal.post(gridPress(shown.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden(`grid-${recipeId}-3`, await frameOf(grid));
});

const timerHeaders = ["Timer-Slots", "Next-Starts-Timer-Seconds"];

function assertNamesNoTimer(response: Response) {
  for (const header of timerHeaders) assert.equal(response.headers.get(header), null, header);
}

function importRiceWith(
  terminal: ReturnType<typeof freshTerminal>,
  id: string,
  changesByStepId: Record<string, Partial<Step>>,
) {
  const rice = terminal.store.recipe("fixture-plain-rice");
  assert.ok(rice);
  const steps = rice.source.steps.map((step) => ({ ...step, ...changesByStepId[step.id] }));
  const recipe = { ...rice, id, source: { ...rice.source, steps } };
  assert.deepEqual(terminal.store.importRecipe(recipe), []);
  return id;
}

test("over a whole session with walk-away steps in rounds, its grids included, no reply names a timer and no frame changes once the waits are over", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const recipeId = importRiceWith(terminal, "fixture-two-round-rice", {
    cook: { roundCapacity: 1 },
    fluff: {
      timer: { minutes: 5, attention: "walk-away" },
      doneCue: "until the grains come apart",
    },
  });
  assert.equal(terminal.store.planRecipe(recipeId, fixedNow, 2), true);
  const nextOn = (response: Response) =>
    terminal.post(nextPress(response.headers.get(terminalHeaders.frameId), "", now));
  let response = await nextOn(await nextOn(await terminal.post()));
  const shownSteps: string[] = [];
  while (answersInSession(response)) {
    const frame = await frameOf(response.clone());
    const shown = terminal.store.shownByFrame(response.headers.get(terminalHeaders.frameId) ?? "");
    shownSteps.push(`${shown?.stepId} ${shown?.roundsDone}`);
    if (shown?.stepId === "cook" && shown.roundsDone === 1) {
      assertMatchesGolden("step-fixture-two-round-rice-3-round-2", frame);
    }
    now = new Date(now.getTime() + hourMs);
    const afterTheWait = await terminal.post();
    assert.deepEqual(await frameOf(afterTheWait.clone()), frame, shownSteps.at(-1));
    const grid = await terminal.post(
      gridPress(afterTheWait.headers.get(terminalHeaders.frameId), now),
    );
    for (const reply of [response, afterTheWait, grid]) assertNamesNoTimer(reply);
    response = await nextOn(grid);
  }
  assertNamesNoTimer(response);
  assert.deepEqual(shownSteps, ["rinse 0", "soak 0", "cook 0", "cook 1", "fluff 0"]);
});

const detailLinesByRecipe = {
  "fixture-chicken-cabbage-pancake": [
    "",
    "",
    "In: frying pan, medium heat · 2 min",
    "In: frying pan, medium heat · 8–10 min · until both sides are golden",
    "",
  ],
  "fixture-chicken-vegetable-curry": [
    "",
    "",
    "In: pot, medium-high heat · 8–10 min · until the onion turns translucent at the edges",
    "In: pot, low heat · 20 min · until the carrot is tender",
    "In: pot, heat off",
    "In: pot, medium-low heat · 3 min",
  ],
  "fixture-cucumber-pickle": ["", "10 min"],
  "fixture-ginger-pork-bowl": [
    "",
    "In: frying pan, high heat · 3–4 min · until no pink remains",
    "In: frying pan, medium heat · 1 min · until the sauce clings",
    "",
  ],
  "fixture-miso-soup": ["In: small pot, medium heat", ""],
  "fixture-plain-rice": ["until the water runs clear", "30 min", "In: rice cooker · 40 min", ""],
};

test("each step's screen gives its equipment, its minutes, a range as a range, and its done-cue, in that order, and leaves out what the step doesn't have", async () => {
  for (const [recipeId, expectedLines] of Object.entries(detailLinesByRecipe)) {
    const terminal = freshTerminal();
    let response = await openFirstStep(terminal, recipeId);
    const lines: string[] = [];
    while (answersInSession(response)) {
      const { screen } = await currentScreen(terminal.store, fixedNow, undefined);
      const [, line = ""] = screen.match(/<p class="details">(.*?)<\/p>/) ?? [];
      lines.push(line.replaceAll(/<.*?>/g, ""));
      response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
    }
    assert.deepEqual(lines, expectedLines, recipeId);
  }
});

test("the grid after a walk-away step shows the steps done and the current one, and no timer", async () => {
  const terminal = freshTerminal();
  const season = await openStep(terminal, "fixture-chicken-vegetable-curry", 5);
  const grid = await terminal.post(gridPress(season.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("grid-fixture-chicken-vegetable-curry-5", await frameOf(grid));
});

test("the glyph strip answers GET by the name each reply carries, as a 1-bit PNG with a rectangle per glyph", async () => {
  assert.equal(planOnly("fixture-plain-rice"), true);
  const token = withToken(store.mintToken());
  const name = (await postTerminal(token)).headers.get(terminalHeaders.glyphStrip);
  assert.match(name ?? "", /^[0-9a-f]{16}$/);
  const getGlyphStrip = (stripName: string | null, headers: Record<string, string>) =>
    fetch(`http://localhost:${port}/terminal/glyph-strip/${stripName}`, { headers });
  const response = await getGlyphStrip(name, token);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.equal(
    response.headers.get(terminalHeaders.glyphs),
    "0,0,14,24 14,0,14,24 28,0,14,24 42,0,14,24 56,0,14,24 70,0,14,24 84,0,14,24 98,0,14,24 112,0,14,24 126,0,14,24 140,0,8,24 148,0,56,24 204,0,48,24 252,0,40,24 292,0,49,24 341,0,42,24 383,0,30,24 413,0,38,24 451,0,42,24 493,0,45,24",
  );
  const strip = await frameOf(response);
  assert.deepEqual(
    { width: strip.readUInt32BE(16), bitDepth: strip[24], colourType: strip[25] },
    { width: 800, bitDepth: 1, colourType: 0 },
  );
  assertMatchesGolden("glyph-strip", strip);
  assert.equal((await getGlyphStrip("0000000000000000", token)).status, 404);
  assert.equal((await getGlyphStrip(name, {})).status, 401);
});

const undo = (terminal: ReturnType<typeof freshTerminal>, response: Response) =>
  terminal.post(undoPress(response.headers.get(terminalHeaders.frameId)));

test("Back over a walk-away step and undo of it each answer the step again, and Next there goes on as before", async () => {
  const terminal = freshTerminal();
  const simmer = await openStep(terminal, "fixture-chicken-vegetable-curry", 4);
  const season = await terminal.post(nextPress(simmer.headers.get(terminalHeaders.frameId)));
  const simmerAgain = await back(terminal, season);
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-4", await frameOf(simmerAgain.clone()));
  const seasonAgain = await terminal.post(
    nextPress(simmerAgain.headers.get(terminalHeaders.frameId)),
  );
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-5", await frameOf(seasonAgain.clone()));
  const undone = await undo(terminal, seasonAgain);
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-4", await frameOf(undone));
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned", "undo"],
  );
});

test("Back and a long Move each go back one round of a step cooked in rounds", async () => {
  const recipeId = "fixture-chicken-cabbage-pancake";
  for (const goBack of [back, undo]) {
    const terminal = freshTerminal();
    assert.equal(terminal.store.planRecipe(recipeId, fixedNow, 2), true);
    let response = await terminal.post();
    for (let pressCount = 0; pressCount < 7; pressCount++) {
      response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
    }
    assertMatchesGolden(`step-${recipeId}-x2-5`, await frameOf(response.clone()));
    for (const round of [2, 1]) {
      response = await goBack(terminal, response);
      const golden = `step-${recipeId}-x2-4-round-${round}`;
      assertMatchesGolden(golden, await frameOf(response.clone()));
    }
    const secondRound = await terminal.post(
      nextPress(response.headers.get(terminalHeaders.frameId)),
    );
    assertMatchesGolden(`step-${recipeId}-x2-4-round-2`, await frameOf(secondRound));
  }
});

test("a store saved mid-session with timers running and one done opens at the same step without them; Next, Back and undo work, and its timers are still there", async () => {
  const storePath = join(temporaryDirectory, "kept-timers.sqlite");
  const before = freshTerminal(fixedClock, storePath);
  const season = await openStep(before, "fixture-chicken-vegetable-curry", 5);
  const seasonFrame = await frameOf(season.clone());
  const fixedUnixSeconds = fixedNow.getTime() / 1000;
  const keptTimers = JSON.stringify([
    { stepId: "cut", endsAtUnixSeconds: fixedUnixSeconds - 60, roundsDone: 0 },
    { stepId: "simmer", endsAtUnixSeconds: fixedUnixSeconds + 1200, roundsDone: 0 },
  ]);
  execFileSync("sqlite3", [
    storePath,
    `ALTER TABLE session ADD COLUMN timers TEXT NOT NULL DEFAULT '[]';
    UPDATE session SET timers = '${keptTimers}';
    UPDATE trail SET entry = json_set(entry, '$.timers', json('${keptTimers}'));
    UPDATE frames SET shown = json_set(shown, '$.timersDoneEndUnixSeconds', json('[${fixedUnixSeconds - 60}]'));`,
  ]);
  const terminal = freshTerminal(fixedClock, storePath);
  const opened = await terminal.post();
  assert.deepEqual(await frameOf(opened.clone()), seasonFrame);
  const finish = await terminal.post(nextPress(season.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-6", await frameOf(finish.clone()));
  const seasonAgain = await back(terminal, finish);
  assert.deepEqual(await frameOf(seasonAgain.clone()), seasonFrame);
  const simmer = await undo(terminal, seasonAgain);
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-4", await frameOf(simmer.clone()));
  for (const reply of [opened, finish, seasonAgain, simmer]) assertNamesNoTimer(reply);
  const timersAfter = execFileSync(
    "sqlite3",
    [
      storePath,
      "SELECT timers FROM session; SELECT DISTINCT json_extract(entry, '$.timers') FROM trail;",
    ],
    { encoding: "utf8" },
  );
  assert.equal(timersAfter, `${keptTimers}\n${keptTimers}\n`);
});

test("undo right after the last Next reopens the session on its last step; after a wake with no press, undo changes nothing", async () => {
  const terminal = freshTerminal();
  const lastStep = await openStep(terminal, "fixture-plain-rice", 4);
  const lastStepFrame = await frameOf(lastStep);
  const homeAfter = await terminal.post(nextPress(lastStep.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("home-empty", await frameOf(homeAfter));
  const reopened = await undo(terminal, homeAfter);
  assert.deepEqual(await frameOf(reopened), lastStepFrame);
  const cook = await undo(terminal, reopened);
  assertMatchesGolden("step-fixture-plain-rice-3", await frameOf(cook));
  const fluff = await terminal.post(nextPress(cook.headers.get(terminalHeaders.frameId)));
  await terminal.post(nextPress(fluff.headers.get(terminalHeaders.frameId)));
  const home = await terminal.post();
  assertMatchesGolden("home-empty", await frameOf(home));
  assertMatchesGolden("home-empty", await frameOf(await undo(terminal, home)));
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned", "undo", "undo"],
  );
});

test("Next, Grid or Back on the home after the last Next, with nothing planned, leaves the long Move that reopens the session", async () => {
  for (const idlePress of [nextPress, gridPress, backPress]) {
    const terminal = freshTerminal();
    const lastStep = await openStep(terminal, "fixture-plain-rice", 4);
    const lastStepFrame = await frameOf(lastStep);
    const homeAfter = await terminal.post(nextPress(lastStep.headers.get(terminalHeaders.frameId)));
    const homeAgain = await terminal.post(
      idlePress(homeAfter.headers.get(terminalHeaders.frameId)),
    );
    assert.deepEqual(await frameOf(await undo(terminal, homeAgain)), lastStepFrame);
  }
});

const back = (terminal: ReturnType<typeof freshTerminal>, response: Response) =>
  terminal.post(backPress(response.headers.get(terminalHeaders.frameId)));

test("Back on a step screen and on its grid answers the step before, and on session start answers home; Grid on session start changes nothing", async () => {
  const terminal = freshTerminal();
  const third = await openThirdPancakeStep(terminal);
  const second = await back(terminal, third);
  assertMatchesGolden("step-fixture-chicken-cabbage-pancake-2", await frameOf(second.clone()));
  const thirdAgain = await terminal.post(nextPress(second.headers.get(terminalHeaders.frameId)));
  const grid = await terminal.post(gridPress(thirdAgain.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden(
    "step-fixture-chicken-cabbage-pancake-2",
    await frameOf(await back(terminal, grid)),
  );

  const planned = freshTerminal();
  assert.equal(planned.store.planRecipe("fixture-plain-rice", fixedNow), true);
  const home = await planned.post();
  const start = await planned.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  const startAgain = await planned.post(gridPress(start.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("session-start-fixture-plain-rice", await frameOf(startAgain.clone()));
  assertMatchesGolden("home-fixture-plain-rice", await frameOf(await back(planned, startAgain)));
});

test("a long Move after Back twice answers the step before the one shown", async () => {
  const terminal = freshTerminal();
  const season = await openStep(terminal, "fixture-chicken-vegetable-curry", 5);
  const brown = await back(terminal, await back(terminal, season));
  const grate = await undo(terminal, brown);
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-2", await frameOf(grate));
});

test("Back goes as far as undo does and no further; one sent twice, or naming a frame already left, goes back once", async () => {
  const terminal = freshTerminal();
  const lastStep = await openStep(terminal, "fixture-chicken-vegetable-curry", 6);
  const backOnce = backPress(lastStep.headers.get(terminalHeaders.frameId));
  await terminal.post(backOnce);
  await terminal.post(backOnce);
  let response = await back(terminal, lastStep);
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-5", await frameOf(response.clone()));
  for (let pressCount = 0; pressCount < 4; pressCount++) response = await back(terminal, response);
  const firstStepFrame = await frameOf(response.clone());
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-1", firstStepFrame);
  assert.deepEqual(await frameOf(await back(terminal, response)), firstStepFrame);
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned"],
  );
});

test("undo walks back five presses, and a sixth changes nothing", async () => {
  const terminal = freshTerminal();
  const lastStep = await openStep(terminal, "fixture-chicken-vegetable-curry", 6);
  let response = await terminal.post(nextPress(lastStep.headers.get(terminalHeaders.frameId)));
  for (const frameName of ["6", "5", "4", "3", "2-nothing-to-go-back-to"]) {
    response = await undo(terminal, response);
    assertMatchesGolden(
      `step-fixture-chicken-vegetable-curry-${frameName}`,
      await frameOf(response),
    );
  }
  response = await undo(terminal, response);
  assertMatchesGolden(
    "step-fixture-chicken-vegetable-curry-2-nothing-to-go-back-to",
    await frameOf(response),
  );
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned", "undo", "undo", "undo", "undo", "undo"],
  );
});

test("removing the recipe being cooked drops the trail: undo in its next session changes nothing", async () => {
  const terminal = freshTerminal();
  await openStep(terminal, "fixture-plain-rice", 3);
  terminal.store.removeFromPlan("fixture-plain-rice", fixedNow);
  const firstStep = await openFirstStep(terminal, "fixture-plain-rice");
  assertMatchesGolden("step-fixture-plain-rice-1", await frameOf(await undo(terminal, firstStep)));
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned", "recipe removed", "recipe planned"],
  );
});

test("undo after the session aged out changes nothing and logs no input", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const step = await openStep(terminal, "fixture-plain-rice", 2);
  now = new Date(fixedNow.getTime() + 13 * hourMs);
  const home = await terminal.post(undoPress(step.headers.get(terminalHeaders.frameId), now));
  assert.equal(answersInSession(home), false);
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned"],
  );
});

const porkBowlId = "fixture-ginger-pork-bowl";
const pantryKeys = ["pork-shoulder", "ginger", "cabbage", "soy-sauce"];

function putPantryKeysOnHand(terminal: ReturnType<typeof freshTerminal>) {
  terminal.store.putOnHand("pork-shoulder", new Date("2026-12-05T10:00:00"));
  terminal.store.putOnHand("ginger", new Date("2026-12-03T10:00:00"));
  terminal.store.putOnHand("cabbage", new Date("2026-12-05T10:00:00"));
  terminal.store.putOnHand("soy-sauce", new Date("2026-12-05T10:00:00"));
}

const onHandOn = (terminal: ReturnType<typeof freshTerminal>, today = "2026-12-06") =>
  pantryKeys.filter((key) => terminal.store.onHand(key, today));

test("the last Next takes out the fresh ingredients its recipe used and leaves its staples and other fresh food; a long Move right after puts them back with the days they had", async () => {
  const terminal = freshTerminal();
  putPantryKeysOnHand(terminal);
  assert.equal(terminal.store.planRecipe(porkBowlId, fixedNow), true);
  const { homeAfter } = await walkToSessionEnd(terminal, 4);
  assert.deepEqual(onHandOn(terminal), ["cabbage", "soy-sauce"]);
  await undo(terminal, homeAfter);
  assert.deepEqual(onHandOn(terminal, "2026-12-08"), pantryKeys);
  assert.deepEqual(
    onHandOn(terminal, "2026-12-09"),
    ["pork-shoulder", "cabbage", "soy-sauce"],
    "ginger was put on hand on the 3rd",
  );
});

test("a session that ages out after 12 h, is ended from the phone, or has its recipe removed on its last step takes out the fresh ingredients its recipe used, leaves its staples, and with no long wait in it does not count as cooked", async () => {
  let now = fixedNow;
  const ways: [string, (terminal: ReturnType<typeof freshTerminal>) => unknown][] = [
    [
      "aged out",
      (terminal) => {
        now = new Date(fixedNow.getTime() + 12 * hourMs);
        return terminal.post();
      },
    ],
    ["ended from the phone", (terminal) => terminal.postFromPhone("/session/end")],
    [
      "recipe removed",
      (terminal) => terminal.postFromPhone("/plan/remove", { recipe: porkBowlId }),
    ],
  ];
  for (const [way, endSession] of ways) {
    now = fixedNow;
    const terminal = freshTerminal(() => now);
    putPantryKeysOnHand(terminal);
    await openStep(terminal, porkBowlId, 4);
    assert.deepEqual(onHandOn(terminal), pantryKeys, way);
    await endSession(terminal);
    assert.deepEqual(onHandOn(terminal), ["cabbage", "soy-sauce"], way);
    assert.equal(await cookedOnWeek(terminal, "Ginger pork rice bowl"), undefined, way);
  }
});

const walkAwayFor = (minutes: number): Partial<Step> => ({
  timer: { minutes, attention: "walk-away" },
});
const twoHourWait = walkAwayFor(120);

async function timesCookedOnceEnded(
  end: "aged out" | "ended from the phone" | "recipe removed",
  changesByStepId: Record<string, Partial<Step>>,
  stepNumber: number,
) {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const recipeId = importRiceWith(terminal, "fixture-rice-with-a-wait", changesByStepId);
  await openStep(terminal, recipeId, stepNumber);
  if (end === "ended from the phone") await terminal.postFromPhone("/session/end");
  if (end === "recipe removed") await terminal.postFromPhone("/plan/remove", { recipe: recipeId });
  if (end === "aged out") now = new Date(fixedNow.getTime() + 14 * hourMs);
  assert.equal(answersInSession(await terminal.post()), false, end);
  return terminal.store.timesCooked(recipeId);
}

test("a session that ages out or is ended from the phone on a walk-away step of 2 h, or after it, counts its recipe as cooked when no later step needs equipment", async () => {
  for (const end of ["aged out", "ended from the phone"] as const) {
    for (const stepNumber of [3, 4]) {
      const timesCooked = await timesCookedOnceEnded(end, { cook: twoHourWait }, stepNumber);
      assert.equal(timesCooked, 1, `${end} on step ${stepNumber}`);
    }
    const timesCooked = await timesCookedOnceEnded(end, { fluff: twoHourWait }, 4);
    assert.equal(timesCooked, 1, `${end} on a wait that is the last step`);
  }
});

test("a session that ends before its long wait, with equipment still to use after it, on a shorter or a hands-on step, with no step done, or as its recipe is removed does not count as cooked", async () => {
  const cases: [string, Record<string, Partial<Step>>, number][] = [
    ["before the wait", { cook: twoHourWait }, 2],
    ["equipment later, on the wait", { soak: twoHourWait }, 2],
    ["equipment later, after the wait", { soak: twoHourWait }, 3],
    ["a shorter wait", { cook: walkAwayFor(119) }, 4],
    ["hands-on", { cook: { timer: { minutes: 120, attention: "hands-on" } } }, 4],
  ];
  for (const [name, changesByStepId, stepNumber] of cases) {
    for (const end of ["aged out", "ended from the phone"] as const) {
      const timesCooked = await timesCookedOnceEnded(end, changesByStepId, stepNumber);
      assert.equal(timesCooked, 0, `${name}, ${end}`);
    }
  }
  const timesCooked = await timesCookedOnceEnded("recipe removed", { cook: twoHourWait }, 3);
  assert.equal(timesCooked, 0, "recipe removed");

  const waitFirst = { rinse: twoHourWait, cook: { equipment: [] } };
  for (const roundsDone of [0, 1]) {
    const terminal = freshTerminal();
    const recipeId = importRiceWith(terminal, "fixture-rice-with-a-wait", waitFirst);
    await back(terminal, await openStep(terminal, recipeId, 2));
    const session = terminal.store.session(fixedNow) ?? assert.fail("no session");
    terminal.store.saveSession({ ...session, roundsDone });
    await terminal.postFromPhone("/session/end");
    const way = `first step taken back, ${roundsDone} rounds of it done`;
    assert.equal(terminal.store.timesCooked(recipeId), 0, way);
  }
});

test("a long Move right after End session on a long wait takes back that its recipe counted as cooked", async () => {
  const terminal = freshTerminal();
  const recipeId = importRiceWith(terminal, "fixture-rice-with-a-wait", { cook: twoHourWait });
  const step = await openStep(terminal, recipeId, 3);
  await terminal.postFromPhone("/session/end");
  assert.equal(terminal.store.timesCooked(recipeId), 1);
  assert.equal(await frameHash(await undo(terminal, step)), await frameHash(step));
  assert.equal(terminal.store.timesCooked(recipeId), 0);
});

test("a batch session ended on one dish's last wait counts that dish as cooked, and not another that has yet to come to its own", async () => {
  const terminal = freshTerminal();
  const recipeIds = ["fixture-first-rice", "fixture-second-rice"].map((id) =>
    importRiceWith(terminal, id, { fluff: twoHourWait }),
  );
  await planFromPhone(terminal, [recipeIds[0], 1], [recipeIds[1], 1]);
  let response = await startBatchSession(terminal);
  while (terminal.store.session(fixedNow)?.stepId !== "fluff") {
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
  }
  const session = terminal.store.session(fixedNow) ?? assert.fail("no session");
  const [otherDish] = session.otherDishes ?? [];
  assert.ok(otherDish.stepsDone.length > 0);
  await terminal.postFromPhone("/session/end");
  assert.equal(terminal.store.timesCooked(session.recipeId), 1);
  assert.equal(terminal.store.timesCooked(otherDish.recipeId), 0);
});

async function pickerLineOf(terminal: ReturnType<typeof freshTerminal>, recipeName: string) {
  const [, picker] = (await (await terminal.backoffice.request("/week")).text()).split(
    'id="picker"',
  );
  const line = picker.split("<li ").find((text) => text.includes(`>${recipeName}</span>`));
  assert.ok(line, recipeName);
  return line;
}

async function cookedOnWeek(terminal: ReturnType<typeof freshTerminal>, recipeName: string) {
  return (await pickerLineOf(terminal, recipeName)).match(/cooked [^<]*/)?.[0];
}

async function groupsOnWeek(
  terminal: ReturnType<typeof freshTerminal>,
): Promise<Record<string, string[]>> {
  const page = await (await terminal.backoffice.request("/week")).text();
  const [, picker] = page.split('id="picker"');
  return Object.fromEntries(
    picker
      .split("<h2>")
      .map((group) => [
        group.split("</h2>")[0],
        [...group.matchAll(/<span class="name">(.*?)<\/span>([\s\S]*?)<\/a>/g)].map(
          ([, name, details]) =>
            [name, ...(details.match(/(?<=>)(?:needs|\d+ to buy).*?(?= ·|<)/g) ?? [])].join(" | "),
        ),
      ])
      .slice(1),
  );
}

async function tapOnKitchen(
  terminal: ReturnType<typeof freshTerminal>,
  change: "put-on" | "take-out",
  ...ingredientKeys: string[]
) {
  for (const key of ingredientKeys) {
    const response = await terminal.postFromPhone("/kitchen/taps", { tap: `${change} ${key}` });
    assert.equal(response.status, 303);
  }
}

const porkBowlKeys = ["pork-shoulder", "ginger", "soy-sauce", "mirin", "neutral-oil", "salt"];

test("food ticked on Saturday and one recipe cooked on Sunday: on Thursday, with nothing pressed since, Week's groups count every staple not flagged out and the fresh food still within its shelf life", async () => {
  let now = new Date("2026-12-05T10:00:00Z");
  const terminal = freshTerminal(() => now);
  await terminal.postFromPhone("/defaults", { "plan age days": "7", "fresh shelf life days": "4" });
  for (const key of ["cabbage", "chicken-thigh", "tofu"]) {
    const fields = { kind: "fresh", shelfLifeDays: "5", shop: "market" };
    const response = await terminal.postFromPhone(`/kitchen/ingredients/${key}`, fields);
    assert.equal(response.status, 303);
  }
  await tapOnKitchen(terminal, "put-on", ...porkBowlKeys, "cucumber", "tofu", "miso");
  await tapOnKitchen(terminal, "put-on", "flour", "egg", "cabbage", "chicken-thigh");
  await tapOnKitchen(terminal, "put-on", "okonomi-sauce", "mayonnaise", "rice", "kombu");
  await tapOnKitchen(terminal, "take-out", "kombu");
  now = fixedNow;
  await terminal.postFromPhone("/plan", { recipe: porkBowlId, multiplier: "1" });
  await walkToSessionEnd(terminal, 4);
  now = new Date("2026-12-10T18:30:00Z");
  assert.deepEqual(await groupsOnWeek(terminal), {
    "Can cook now": ["Tofu miso soup", "Chicken and cabbage pancake"],
    "One item away": ["Quick cucumber pickle | needs cucumber", "Plain rice | needs kombu"],
    "The rest": ["Ginger pork rice bowl | 2 to buy", "Chicken and vegetable curry | 17 to buy"],
  });
});

test("a tick, a flag-out and a session's end each move a recipe between Week's groups", async () => {
  const terminal = freshTerminal();
  const groupOfPorkBowl = async () =>
    Object.entries(await groupsOnWeek(terminal)).flatMap(([group, recipes]) =>
      recipes.filter((recipe) => recipe.startsWith("Ginger pork")).map((recipe) => [group, recipe]),
    );
  await tapOnKitchen(terminal, "put-on", ...porkBowlKeys.slice(1));
  assert.deepEqual(await groupOfPorkBowl(), [
    ["One item away", "Ginger pork rice bowl | needs pork shoulder"],
  ]);
  await tapOnKitchen(terminal, "put-on", "pork-shoulder");
  assert.deepEqual(await groupOfPorkBowl(), [["Can cook now", "Ginger pork rice bowl"]]);
  await tapOnKitchen(terminal, "take-out", "salt");
  assert.deepEqual(await groupOfPorkBowl(), [
    ["One item away", "Ginger pork rice bowl | needs salt"],
  ]);
  await tapOnKitchen(terminal, "put-on", "salt");
  await terminal.postFromPhone("/plan", { recipe: porkBowlId, multiplier: "1" });
  await walkToSessionEnd(terminal, 4);
  assert.deepEqual(await groupOfPorkBowl(), [["The rest", "Ginger pork rice bowl | 2 to buy"]]);
});

test("each last Next adds one to how often Week's picker says that recipe was cooked, and to no other's", async () => {
  const terminal = freshTerminal();
  const labels: (string | undefined)[] = [];
  for (let sessionsCooked = 0; sessionsCooked < 4; sessionsCooked++) {
    labels.push(await cookedOnWeek(terminal, "Plain rice"));
    const lastStep = await openStep(terminal, "fixture-plain-rice", 4);
    assert.equal(await cookedOnWeek(terminal, "Plain rice"), labels.at(-1), "on the last step");
    await terminal.post(nextPress(lastStep.headers.get(terminalHeaders.frameId)));
  }
  labels.push(await cookedOnWeek(terminal, "Plain rice"));
  assert.deepEqual(labels, [
    undefined,
    "cooked once",
    "cooked twice",
    "cooked 3 times",
    "cooked 4 times",
  ]);
  assert.equal(await cookedOnWeek(terminal, "Ginger pork rice bowl"), undefined);
});

async function cook(
  terminal: ReturnType<typeof freshTerminal>,
  recipeId: string,
  stepCount: number,
) {
  const lastStep = await openStep(terminal, recipeId, stepCount);
  await terminal.post(nextPress(lastStep.headers.get(terminalHeaders.frameId)));
}

function importDish(freshStore: Store, name: string, missingKeys: string[], stepCount: number) {
  const pickle = freshStore.recipe("fixture-cucumber-pickle");
  assert.ok(pickle);
  const id = `dish-${name}`;
  const steps = Array.from({ length: stepCount }, (_, index) => ({
    id: `step-${index}`,
    text: "Stir",
    inputs: index === 0 ? missingKeys : [`step-${index - 1}`],
  }));
  const source = {
    ...pickle.source,
    name: { romaji: name, english: `Dish ${name}` },
    ingredients: missingKeys.map((key) => ({ id: key, ingredientKey: key })),
    steps,
    displayOrder: steps.map((step) => step.id),
  };
  assert.deepEqual(freshStore.importRecipe({ ...pickle, id, source }), []);
  return id;
}

test("inside a group recipes come by fewest missing, then cooked before, then fewest steps, then name; how many times one was cooked does not count", async () => {
  const terminal = freshTerminal();
  const twoMissingKeys = ["tofu", "miso"];
  const threeMissingKeys = [...twoMissingKeys, "egg"];
  importDish(terminal.store, "B", threeMissingKeys, 3);
  importDish(terminal.store, "A", threeMissingKeys, 3);
  importDish(terminal.store, "C", threeMissingKeys, 2);
  const cookedThreeTimesId = importDish(terminal.store, "D", threeMissingKeys, 5);
  const cookedOnceId = importDish(terminal.store, "E", threeMissingKeys, 4);
  importDish(terminal.store, "F", twoMissingKeys, 6);
  for (let timesCooked = 0; timesCooked < 3; timesCooked++) {
    await cook(terminal, cookedThreeTimesId, 5);
  }
  await cook(terminal, cookedOnceId, 4);
  const { "The rest": theRest } = await groupsOnWeek(terminal);
  assert.deepEqual(
    theRest.filter((recipe) => recipe.startsWith("Dish")),
    [
      "Dish F | 2 to buy",
      "Dish E | 3 to buy",
      "Dish D | 3 to buy",
      "Dish C | 3 to buy",
      "Dish A | 3 to buy",
      "Dish B | 3 to buy",
    ],
  );
});

test("a picker row says what is to buy, its steps and how often it was cooked, and leaves out what is zero", async () => {
  const terminal = freshTerminal();
  const singleStepId = importDish(terminal.store, "single", ["egg"], 1);
  const rowOf = async (recipeName: string) => {
    const line = await pickerLineOf(terminal, recipeName);
    return [...line.matchAll(/<span class="quiet">(.*?)</g)].map(([, shown]) => shown)[1];
  };
  assert.equal(await rowOf("Plain rice"), "2 to buy · 4 steps");
  await cook(terminal, "fixture-plain-rice", 4);
  await cook(terminal, "fixture-plain-rice", 4);
  assert.equal(await rowOf("Plain rice"), "2 to buy · 4 steps · cooked twice");
  await tapOnKitchen(terminal, "put-on", "rice");
  assert.equal(await rowOf("Plain rice"), "needs kombu · 4 steps · cooked twice");
  await tapOnKitchen(terminal, "put-on", "kombu");
  assert.equal(await rowOf("Plain rice"), "4 steps · cooked twice");
  await tapOnKitchen(terminal, "put-on", "egg");
  assert.equal(await rowOf("Dish single"), "1 step");
  await cook(terminal, singleStepId, 1);
  assert.equal(await rowOf("Dish single"), "needs egg · 1 step · cooked once");
});

test("a long Move right after the last Next takes back that session's cooked record and leaves the one before", async () => {
  const terminal = freshTerminal();
  for (const labelAfterUndo of [undefined, "cooked once"]) {
    const lastStep = await openStep(terminal, "fixture-plain-rice", 4);
    const homeAfter = await terminal.post(nextPress(lastStep.headers.get(terminalHeaders.frameId)));
    const reopened = await undo(terminal, homeAfter);
    assert.equal(await cookedOnWeek(terminal, "Plain rice"), labelAfterUndo);
    await terminal.post(nextPress(reopened.headers.get(terminalHeaders.frameId)));
  }
  assert.equal(await cookedOnWeek(terminal, "Plain rice"), "cooked twice");
});

test("a corrected recipe keeps how often it was cooked; deleted and imported again, it was never cooked", async () => {
  const terminal = freshTerminal();
  const lastStep = await openStep(terminal, porkBowlId, 4);
  await terminal.post(nextPress(lastStep.headers.get(terminalHeaders.frameId)));
  assert.equal(await cookedOnWeek(terminal, "Ginger pork rice bowl"), "cooked once");
  correctPork(terminal.store);
  assert.equal(await cookedOnWeek(terminal, "Ginger pork"), "cooked once");
  const corrected = terminal.store.recipe(porkBowlId);
  assert.ok(corrected);
  await terminal.postFromPhone("/recipes/delete", { recipe: porkBowlId });
  assert.equal(terminal.store.recipe(porkBowlId), undefined);
  assert.deepEqual(terminal.store.importRecipe(corrected), []);
  assert.equal(await cookedOnWeek(terminal, "Ginger pork"), undefined);
});

test("a store from before cooked sessions were kept opens, and a long Move reopens the session that had just ended in it", async () => {
  const { store: olderStore, storePath } = freshTerminal();
  olderStore.saveOpened({ screen: "session ended" });
  execFileSync("sqlite3", [
    storePath,
    `DROP TABLE cooked_sessions;
    INSERT INTO trail (entry) VALUES
      ('{"undoes":"session end","recipeId":"fixture-plain-rice","stepsDone":["rinse","soak","cook"],"roundsDone":0,"timers":[],"multiplier":2,"plannedAt":"2026-12-06T18:00:00.000Z","firstPlannedAt":"2026-12-06T18:00:00.000Z","usedUp":[]}');`,
  ]);
  const terminal = freshTerminal(fixedClock, storePath);
  const reopened = await terminal.post(undoPress(null));
  assert.equal(answersInSession(reopened), true);
  assert.deepEqual(await planOnPhone(terminal), ["Plain rice ×2"]);
  assert.equal(await cookedOnWeek(terminal, "Plain rice"), undefined);
});

// Rows as the release before sessions held several dishes wrote them.
function openStoreOfOneDishSessions(rows: string) {
  const { storePath } = freshTerminal();
  execFileSync("sqlite3", [
    storePath,
    `DROP TABLE session;
    CREATE TABLE session (id INTEGER PRIMARY KEY, recipe_id TEXT NOT NULL, steps_done TEXT NOT NULL, rounds_done INTEGER NOT NULL DEFAULT 0, idle_from TEXT, grid_showing INTEGER NOT NULL DEFAULT 0);
    ${rows}`,
  ]);
  return freshTerminal(fixedClock, storePath);
}

test("a store saved in the middle of a step's rounds, before sessions held several dishes, opens at the same round; Next, Back and undo work", async () => {
  const recipeId = "fixture-chicken-cabbage-pancake";
  const terminal = openStoreOfOneDishSessions(`
    INSERT INTO plan (recipe_id, multiplier, planned_at, first_planned_at) VALUES
      ('${recipeId}', 2, '2026-12-06T18:30:00.000Z', '2026-12-06T18:30:00.000Z');
    INSERT INTO session VALUES (1, '${recipeId}', '["batter","fold","heat"]', 1, '2026-12-06T18:30:00.000Z', 0);
    INSERT INTO frames (id, shown) VALUES
      ('drawn-before', '{"recipeId":"${recipeId}","stepId":"cook","roundsDone":1}');
    INSERT INTO trail (entry) VALUES
      ('{"undoes":"step done","recipeId":"${recipeId}","stepsDone":["batter","fold"],"roundsDone":0,"idleFrom":"2026-12-06T18:30:00.000Z"}'),
      ('{"undoes":"step done","recipeId":"${recipeId}","stepsDone":["batter","fold","heat"],"roundsDone":0,"idleFrom":"2026-12-06T18:30:00.000Z"}');`);
  const secondRound = `step-${recipeId}-x2-4-round-2`;
  assertMatchesGolden(secondRound, await frameOf(await terminal.post()));
  const finish = await terminal.post(nextPress("drawn-before"));
  assertMatchesGolden(`step-${recipeId}-x2-5`, await frameOf(finish.clone()));
  const secondRoundAgain = await back(terminal, finish);
  assertMatchesGolden(secondRound, await frameOf(secondRoundAgain.clone()));
  const firstRound = await undo(terminal, secondRoundAgain);
  assertMatchesGolden(`step-${recipeId}-x2-4-round-1`, await frameOf(firstRound.clone()));
  const secondRoundOnceMore = await terminal.post(
    nextPress(firstRound.headers.get(terminalHeaders.frameId)),
  );
  assertMatchesGolden(secondRound, await frameOf(secondRoundOnceMore));
});

test("a store saved right after a last Next, before sessions held several dishes, reopens that session with a long Move", async () => {
  const terminal = openStoreOfOneDishSessions(`
    INSERT INTO opened (id, screen) VALUES (1, 'session ended');
    INSERT INTO pantry (ingredient_key, put_on) VALUES ('soy-sauce', '2026-12-05');
    INSERT INTO cooked_sessions VALUES (1, '${porkBowlId}', '2026-12-06T18:30:00.000Z');
    INSERT INTO trail (entry) VALUES
      ('{"undoes":"step done","recipeId":"${porkBowlId}","stepsDone":["grate"],"roundsDone":0,"idleFrom":"2026-12-06T18:30:00.000Z"}'),
      ('{"undoes":"step done","recipeId":"${porkBowlId}","stepsDone":["grate","sear"],"roundsDone":0,"idleFrom":"2026-12-06T18:30:00.000Z"}'),
      ('{"undoes":"session end","recipeId":"${porkBowlId}","stepsDone":["grate","sear","glaze"],"roundsDone":0,"multiplier":1,"plannedAt":"2026-12-06T18:30:00.000Z","firstPlannedAt":"2026-12-06T18:30:00.000Z","usedUp":[{"ingredientKey":"pork-shoulder","putOn":"2026-12-05"}],"cookedSessionId":1,"idleFrom":"2026-12-06T18:30:00.000Z"}');`);
  assert.equal(await cookedOnWeek(terminal, "Ginger pork rice bowl"), "cooked once");
  const reopened = await terminal.post(undoPress(null));
  assertMatchesGolden(`step-${porkBowlId}-4`, await frameOf(reopened.clone()));
  assert.deepEqual(await planOnPhone(terminal), ["Ginger pork rice bowl ×1"]);
  assert.equal(await cookedOnWeek(terminal, "Ginger pork rice bowl"), undefined);
  assert.deepEqual(onHandOn(terminal), ["pork-shoulder", "soy-sauce"]);
  assertMatchesGolden(`step-${porkBowlId}-3`, await frameOf(await undo(terminal, reopened)));
});

test("a session of two dishes ended from the phone takes both off the plan; a long Move reopens it with both on the step it left", async () => {
  const terminal = freshTerminal();
  terminal.store.planRecipe("fixture-plain-rice", fixedNow, 2);
  terminal.store.planRecipe(porkBowlId, new Date(fixedNow.getTime() + 60_000));
  putPantryKeysOnHand(terminal);
  terminal.store.saveSession({
    recipeId: porkBowlId,
    stepId: "sear",
    stepsDone: ["grate"],
    roundsDone: 0,
    otherDishes: [
      {
        recipeId: "fixture-plain-rice",
        stepsDone: ["rinse", "soak"],
        roundsDone: 0,
      },
    ],
    idleFrom: fixedNow,
  });
  const saved = terminal.store.session(fixedNow);
  assert.equal(saved?.otherDishes?.length, 1);
  await terminal.postFromPhone("/session/end");
  assert.deepEqual(await planOnPhone(terminal), []);
  assert.deepEqual(onHandOn(terminal), ["cabbage", "soy-sauce"]);
  terminal.store.saveOpened({ screen: "session ended" });
  await terminal.post(undoPress(null));
  assert.deepEqual(terminal.store.session(fixedNow), saved);
  assert.deepEqual(await planOnPhone(terminal), ["Plain rice ×2", "Ginger pork rice bowl ×1"]);
  assert.deepEqual(onHandOn(terminal), pantryKeys);
});

test("the terminal is answered while a pasted recipe is still being measured", async () => {
  const { store: freshStore, post, postFromPhone } = freshTerminal();
  const answered: string[] = [];
  const pasted = JSON.stringify(freshStore.recipe("fixture-chicken-vegetable-curry"));
  const reviewed = async () => {
    const { status } = await postFromPhone("/recipes/review", { pasted });
    assert.equal(status, 200);
    answered.push("review");
  };
  const review = reviewed();
  await renderer.render("<p>Another frame</p>");
  await post();
  answered.push("terminal");
  await review;
  assert.deepEqual(answered, ["terminal", "review"]);
});

function correctedPork(freshStore: Store) {
  const recipe = freshStore.recipe("fixture-ginger-pork-bowl");
  assert.ok(recipe);
  const [grate, ...laterSteps] = recipe.source.steps;
  const steps = [{ ...grate, id: "grate-finely" }, ...laterSteps].map((step) => ({
    ...step,
    inputs: step.inputs.map((input) => (input === "grate" ? "grate-finely" : input)),
  }));
  const displayOrder = steps.map(({ id }) => id);
  const name = { romaji: "Shōga-yaki", english: "Ginger pork" };
  return { ...recipe, source: { ...recipe.source, name, steps, displayOrder } };
}

function correctPork(freshStore: Store) {
  const held = freshStore.recipe("fixture-ginger-pork-bowl");
  assert.ok(held);
  const refusal = freshStore.approveRecipe(
    { recipe: correctedPork(freshStore), newIngredients: [] },
    fixedNow,
    contentHash(held),
  );
  assert.equal(refusal, undefined);
}

test("Next on a session start drawn before its recipe was corrected answers the new version's session start, and Next there starts the session", async () => {
  const terminal = freshTerminal();
  terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow);
  const home = await terminal.post();
  const before = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  correctPork(terminal.store);
  const after = await terminal.post(nextPress(before.headers.get(terminalHeaders.frameId)));
  assert.equal(terminal.store.session(fixedNow), undefined);
  assert.notDeepEqual(await frameOf(after.clone()), await frameOf(before.clone()));
  await terminal.post(nextPress(after.headers.get(terminalHeaders.frameId)));
  assert.equal(terminal.store.session(fixedNow)?.recipeId, "fixture-ginger-pork-bowl");
});

async function replaceAdditions(
  terminal: ReturnType<typeof freshTerminal>,
  recipeId: string,
  fields: Record<string, string>,
) {
  const saved = await terminal.postFromPhone(`/recipes/${recipeId}/additions`, fields);
  assert.equal(saved.status, 303);
}

test("a planned recipe whose additions are changed stays planned at its multiplier; Next on its session start drawn before answers a new one, and Next there starts the session", async () => {
  const terminal = freshTerminal();
  terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow, 3);
  const home = await terminal.post();
  const before = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  await replaceAdditions(terminal, "fixture-ginger-pork-bowl", {
    handsOnMinutes: "15",
    utensils: "mortar",
  });
  assert.deepEqual(await planOnPhone(terminal), ["Ginger pork rice bowl ×3"]);
  const after = await terminal.post(nextPress(before.headers.get(terminalHeaders.frameId)));
  assert.equal(answersInSession(after), false);
  assert.notDeepEqual(await frameOf(after.clone()), await frameOf(before.clone()));
  const firstStep = await terminal.post(nextPress(after.headers.get(terminalHeaders.frameId)));
  assert.equal(answersInSession(firstStep), true);
});

test("a long Move reopens a session that ended before its recipe's additions were changed", async () => {
  const terminal = freshTerminal();
  terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow);
  const { lastStep, homeAfter } = await walkToSessionEnd(terminal, 4);
  await replaceAdditions(terminal, "fixture-ginger-pork-bowl", { handsOnMinutes: "40" });
  const reopened = await terminal.post(undoPress(homeAfter.headers.get(terminalHeaders.frameId)));
  assert.deepEqual(await frameOf(reopened), await frameOf(lastStep));
});

test("a long Move can't reopen a session of a recipe corrected since it ended", async () => {
  const terminal = freshTerminal();
  terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow);
  const { homeAfter } = await walkToSessionEnd(terminal, 4);
  correctPork(terminal.store);
  await terminal.post(undoPress(homeAfter.headers.get(terminalHeaders.frameId)));
  assert.equal(terminal.store.session(fixedNow), undefined);
});

test("a long Move after a correction doesn't skip to the session that ended before the corrected one", async () => {
  const terminal = freshTerminal();
  terminal.store.planRecipe("fixture-plain-rice", fixedNow);
  await walkToSessionEnd(terminal, 4);
  terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow);
  terminal.store.pushTrail({
    undoes: "session end",
    recipeId: "fixture-ginger-pork-bowl",
    multiplier: 1,
    stepsDone: [],
    roundsDone: 0,
  });
  correctPork(terminal.store);
  const home = await terminal.post();
  await terminal.post(undoPress(home.headers.get(terminalHeaders.frameId)));
  assert.equal(terminal.store.session(fixedNow), undefined);
});

test("a recipe held with no heats opens, shows its equipment alone and cooks to its last step", async () => {
  const terminal = freshTerminal();
  const pork = terminal.store.recipe("fixture-ginger-pork-bowl") ?? assert.fail("no pork");
  const steps = pork.source.steps.map(({ heat: _heat, ...step }) => step);
  const recipe = { ...pork, id: "fixture-no-heats", source: { ...pork.source, steps } };
  assert.deepEqual(terminal.store.importRecipe(recipe), []);
  let response = await openFirstStep(terminal, recipe.id);
  for (const stepNumber of [1, 2, 3, 4]) {
    if (stepNumber === 2) assertMatchesGolden("step-no-heat", await frameOf(response.clone()));
    assert.ok(answersInSession(response), `step ${stepNumber}`);
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
  }
  assertMatchesGolden("home-empty", await frameOf(response));
});

test("a recipe of a store that held dish categories and session orderings is planned on the phone and cooked to its last step", async () => {
  const { store: olderStore, storePath } = freshTerminal();
  const pork = olderStore.recipe(porkBowlId) ?? assert.fail("no pork");
  const recipeId = "fixture-older-pork";
  assert.deepEqual(olderStore.importRecipe({ ...pork, id: recipeId }), []);
  execFileSync("sqlite3", [
    storePath,
    `UPDATE recipes SET document = json_set(
      document, '$.additions.category', 'main', '$.additions.sessionOrdering', 'Start it first.'
    );`,
  ]);
  const terminal = freshTerminal(fixedClock, storePath);
  const planned = await terminal.postFromPhone("/plan", { recipe: recipeId, multiplier: "1" });
  assert.equal(planned.status, 303);
  let response = await terminal.post();
  for (const frameName of [
    `session-start-${porkBowlId}`,
    ...pork.source.steps.map((_, index) => `step-${porkBowlId}-${index + 1}`),
    "home-empty",
  ]) {
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
    assertMatchesGolden(frameName, await frameOf(response.clone()));
  }
  assert.equal(terminal.store.timesCooked(recipeId), 1);
});

test("a step in the oven shows its temperature beside the oven", async () => {
  const terminal = freshTerminal();
  const pork = terminal.store.recipe("fixture-ginger-pork-bowl") ?? assert.fail("no pork");
  const [firstStep, ...laterSteps] = pork.source.steps;
  const roast = { ...firstStep, text: "Roast the ginger", equipment: ["oven"], heat: "180 °C" };
  const source = { ...pork.source, steps: [roast, ...laterSteps] };
  const recipe = { ...pork, id: "fixture-oven", source };
  assert.deepEqual(terminal.store.importRecipe(recipe), []);
  const frame = await frameOf(await openFirstStep(terminal, recipe.id));
  assertMatchesGolden("step-oven-temperature", frame);
});

function importWithOptional(
  { store: freshStore }: ReturnType<typeof freshTerminal>,
  recipeId: string,
  ...lineIds: string[]
) {
  const recipe = freshStore.recipe(recipeId) ?? assert.fail(recipeId);
  const ingredients = recipe.source.ingredients.map((line) =>
    lineIds.includes(line.id) ? { ...line, optional: true } : line,
  );
  const marked = { ...recipe, source: { ...recipe.source, ingredients } };
  assert.deepEqual(freshStore.importRecipe(marked), []);
}

test("optional ingredients are marked in session start's list", async () => {
  const terminal = freshTerminal();
  const recipeId = "fixture-chicken-vegetable-curry";
  importWithOptional(terminal, recipeId, "peas", "relish");
  terminal.store.planRecipe(recipeId, fixedNow);
  const home = await terminal.post();
  const start = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("session-start-optional-ingredients", await frameOf(start));
});

test("an optional ingredient is marked on its step and in the process grid, and its step is cooked like any other", async (context: TestContext) => {
  const terminal = freshTerminal();
  const recipeId = "fixture-chicken-cabbage-pancake";
  importWithOptional(terminal, recipeId, "mayonnaise");
  const step = await openStep(terminal, recipeId, 5);
  const grid = await terminal.post(gridPress(step.headers.get(terminalHeaders.frameId)));
  for (const [frameName, response] of [
    ["step-optional-ingredient", step],
    ["grid-optional-ingredient", grid.clone()],
  ] as const) {
    const frame = await frameOf(response);
    await context.test(frameName, () => assertMatchesGolden(frameName, frame));
  }
  const home = await terminal.post(nextPress(grid.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("home-empty", await frameOf(home));
});

const spanishNames = {
  "chicken-thigh": "muslo de pollo",
  cucumber: "pepino",
  garlic: "ajo",
  ginger: "jengibre",
  onion: "cebolla",
  "pork-shoulder": "paleta de cerdo",
  potato: "patata",
  rice: "arroz",
  salt: "sal",
};
// The pancake's grid would hold it at 14 px, just under the smallest a grid opens a session at.
const longName = "long ".repeat(9).trim();

function terminalWithSecondNames(names: Record<string, string> = spanishNames) {
  const terminal = freshTerminal();
  for (const [key, spanishName] of Object.entries(names)) {
    terminal.store.setLocalNames(key, { spanishName, catalanName: `not ${key}` }, fixedNow);
  }
  terminal.store.chooseSecondName("spanishName", fixedNow);
  return terminal;
}

test("a second name follows the English one on session start and on a step, and an ingredient without it shows the English one alone", async (context: TestContext) => {
  const terminal = terminalWithSecondNames();
  const recipeId = "fixture-ginger-pork-bowl";
  assert.equal(terminal.store.planRecipe(recipeId, fixedNow), true);
  const home = await terminal.post();
  const start = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  const step = await terminal.post(nextPress(start.headers.get(terminalHeaders.frameId)));
  for (const [frameName, response] of [
    [`home-${recipeId}`, home],
    ["session-start-second-name", start],
    ["step-second-name", step],
  ] as const) {
    const frame = await frameOf(response);
    await context.test(frameName, () => assertMatchesGolden(frameName, frame));
  }
  terminal.store.chooseSecondName(undefined, fixedNow);
  assertMatchesGolden(`step-${recipeId}-1`, await frameOf(await terminal.post()));
});

test("session start's list shows the second names", async () => {
  const terminal = terminalWithSecondNames();
  const pickle = terminal.store.recipe(pickleId) ?? assert.fail(pickleId);
  const [first, ...laterSteps] = pickle.source.steps;
  const wordy = { ...first, text: `Slice the cucumber${", then turn it".repeat(150)}` };
  const source = { ...pickle.source, steps: [wordy, ...laterSteps] };
  assert.deepEqual(terminal.store.importRecipe({ ...pickle, source }), []);
  assert.equal(terminal.store.planRecipe(pickleId, fixedNow), true);
  const home = await terminal.post();
  const start = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("session-start-second-name-list", await frameOf(start));
});

test("session start with no room for second names is as it is without them", async () => {
  const longNames = Object.fromEntries(store.ingredients().map(({ key }) => [key, longName]));
  for (const [names, recipeId] of [
    [spanishNames, curryId],
    [longNames, pancakeId],
  ] as const) {
    const terminal = terminalWithSecondNames(names);
    assert.equal(terminal.store.planRecipe(recipeId, fixedNow), true);
    const home = await terminal.post();
    const start = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
    assertMatchesGolden(`session-start-${recipeId}`, await frameOf(start));
  }
});

test("the Grid key's process grid shows no second name", async () => {
  const terminal = terminalWithSecondNames();
  const step = await openStep(terminal, pancakeId, 3);
  const grid = await terminal.post(gridPress(step.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden(`grid-${pancakeId}-3`, await frameOf(grid));
});

test("a dish whose two names are the same shows its name once on home and session start", async () => {
  const terminal = freshTerminal();
  for (const [heldId, english] of [
    ["fixture-ginger-pork-bowl", "Traybake"],
    ["fixture-plain-rice", "Flatbread"],
  ]) {
    const held = terminal.store.recipe(heldId);
    assert.ok(held);
    const source = { ...held.source, name: { romaji: english, english } };
    const recipe = { ...held, id: `fixture-${english}`, source };
    terminal.store.approveRecipe({ recipe, newIngredients: [] }, fixedNow);
    terminal.store.planRecipe(recipe.id, fixedNow);
  }
  const home = await terminal.post();
  assertMatchesGolden("home-names-shown-once", await frameOf(home.clone()));
  const start = await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("session-start-name-shown-once", await frameOf(start));
  const [firstPlanned] = terminal.store.plan(fixedNow);
  const gridAndList = await sessionStart(firstPlanned, terminal.store.ingredient);
  assert.equal(gridAndList.split("Traybake").length - 1, 2, "once in each layout");
});

async function tightStepFrame(textRepeats: number, terminal = freshTerminal()) {
  const recipe = terminal.store.recipe("fixture-chicken-vegetable-curry");
  assert.ok(recipe);
  const [cut, grate, ...laterSteps] = recipe.source.steps;
  const steps = [
    cut,
    {
      ...grate,
      text: `Shave the ginger${", then the garlic".repeat(textRepeats)}`,
      doneCue: "until you have a spoonful of each",
    },
    ...laterSteps,
  ];
  const id = `fixture-tight-${textRepeats}`;
  const refusal = terminal.store.approveRecipe(
    { recipe: { ...recipe, id, source: { ...recipe.source, steps } }, newIngredients: [] },
    fixedNow,
  );
  assert.equal(refusal, undefined);
  terminal.store.planRecipe(id, fixedNow);
  terminal.store.saveSession({
    recipeId: id,
    stepsDone: ["cut"],
    roundsDone: 0,
    idleFrom: fixedNow,
  });
  return frameOf(await terminal.post());
}

test("a step that doesn't fit gives up its Then line, then its Next line, and keeps its done-cue", async (context: TestContext) => {
  for (const [textRepeats, gone] of [
    [46, "then"],
    [55, "next"],
  ] as const) {
    const frameName = `step-tight-without-${gone}`;
    const frame = await tightStepFrame(textRepeats);
    await context.test(frameName, () => assertMatchesGolden(frameName, frame));
  }
});

test("a step gives up its second names before anything else", async () => {
  const terminal = terminalWithSecondNames({ garlic: longName, ginger: longName });
  assertMatchesGolden("step-tight-without-then", await tightStepFrame(46, terminal));
});

test("a step with no line to spare for its second names still fits at import", async () => {
  const terminal = terminalWithSecondNames({ garlic: longName, ginger: longName });
  const longestThatFits = 38;
  await tightStepFrame(longestThatFits, terminal);
  const tight = terminal.store.recipe(`fixture-tight-${longestThatFits}`) ?? assert.fail("none");
  assert.deepEqual(await unfitSteps(tight, terminal.store.ingredient, renderer), []);
});

const curryId = "fixture-chicken-vegetable-curry";
const riceId = "fixture-plain-rice";
const pickleId = "fixture-cucumber-pickle";
const pancakeId = "fixture-chicken-cabbage-pancake";

async function planFromPhone(
  terminal: ReturnType<typeof freshTerminal>,
  ...dishes: [recipeId: string, multiplier: number][]
) {
  for (const [recipe, multiplier] of dishes) {
    const planned = await terminal.postFromPhone("/plan", {
      recipe,
      multiplier: String(multiplier),
    });
    assert.equal(planned.status, 303);
  }
}

test("with one dish planned home has no batch row; with more, the row is Move's first stop, and Next with nothing highlighted opens the first dish's session start", async () => {
  const terminal = freshTerminal();
  await planFromPhone(terminal, [riceId, 1]);
  const onePlanned = await terminal.post();
  assertMatchesGolden(`home-${riceId}`, await frameOf(onePlanned.clone()));
  assert.equal(onePlanned.headers.get(terminalHeaders.moveStops)?.split(" ").length, 1);
  await planFromPhone(terminal, [curryId, 1], [pickleId, 1]);
  const threePlanned = await terminal.post();
  assertMatchesGolden("home-batch-row", await frameOf(threePlanned.clone()));
  const [batchRow, ...dishes] =
    threePlanned.headers.get(terminalHeaders.moveStops)?.split(" ") ?? [];
  assert.equal(dishes.length, 3);
  const topOf = (stop: string) => Number(stop.split(",")[1]);
  assert.ok(topOf(batchRow) > Math.max(...dishes.map(topOf)), "drawn under the dishes");
  const next = await terminal.post(nextPress(threePlanned.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden(`session-start-${riceId}`, await frameOf(next));
  assertMatchesGolden(
    `session-start-${curryId}`,
    await frameOf(await pressStop(terminal, threePlanned, 2)),
  );
});

async function openBatchStart(terminal: ReturnType<typeof freshTerminal>) {
  return pressStop(terminal, await terminal.post(), 0);
}

test("Next on home's batch row opens the batch start, which a wake keeps and Back leaves for home", async () => {
  const terminal = freshTerminal();
  await planFromPhone(terminal, [riceId, 1], [curryId, 2], [pickleId, 1]);
  const batchStart = await openBatchStart(terminal);
  assertMatchesGolden("batch-start", await frameOf(batchStart.clone()));
  assert.equal(batchStart.headers.get(terminalHeaders.moveStops), null);
  assert.equal(answersInSession(batchStart), false);
  assertMatchesGolden("batch-start", await frameOf(await terminal.post()));
  const home = await back(terminal, batchStart);
  assert.equal(home.headers.get(terminalHeaders.moveStops)?.split(" ").length, 4);
});

test("Next on a batch start drawn before a dish was added, removed, corrected, changed or planned at another multiplier starts nothing and answers the batch start as it now is, or home with one dish left", async () => {
  const terminal = freshTerminal();
  await planFromPhone(terminal, [riceId, 1], [porkBowlId, 1]);
  let batchStart = await openBatchStart(terminal);
  const changes: Record<string, () => unknown> = {
    added: () => planFromPhone(terminal, [pickleId, 1]),
    removed: () => terminal.postFromPhone("/plan/remove", { recipe: pickleId }),
    "at another multiplier": () => planFromPhone(terminal, [riceId, 2]),
    corrected: () => correctPork(terminal.store),
    "with other additions": () =>
      replaceAdditions(terminal, porkBowlId, { handsOnMinutes: "15", utensils: "mortar" }),
  };
  for (const [change, makeChange] of Object.entries(changes)) {
    await makeChange();
    const drawnNow = await terminal.post();
    const answered = await terminal.post(
      nextPress(batchStart.headers.get(terminalHeaders.frameId)),
    );
    assert.equal(answersInSession(answered), false, change);
    assert.notDeepEqual(await frameOf(answered.clone()), await frameOf(batchStart), change);
    assert.deepEqual(await frameOf(answered.clone()), await frameOf(drawnNow), change);
    batchStart = answered;
  }
  await terminal.postFromPhone("/plan/remove", { recipe: porkBowlId });
  const home = await terminal.post(nextPress(batchStart.headers.get(terminalHeaders.frameId)));
  assert.equal(answersInSession(home), false);
  assert.equal(home.headers.get(terminalHeaders.moveStops)?.split(" ").length, 1);
  await planFromPhone(terminal, [pickleId, 1]);
  const homeAgain = await terminal.post();
  assert.equal(homeAgain.headers.get(terminalHeaders.moveStops)?.split(" ").length, 3);
});

async function startBatchSession(terminal: ReturnType<typeof freshTerminal>, pressedAt = fixedNow) {
  const batchStart = await openBatchStart(terminal);
  return terminal.post(nextPress(batchStart.headers.get(terminalHeaders.frameId), "", pressedAt));
}

const stepOnScreen = (terminal: ReturnType<typeof freshTerminal>, now = fixedNow) => {
  const session = terminal.store.session(now);
  return session && `${session.recipeId} ${session.stepId}`;
};

test("three dishes planned on the phone are cooked from home to the last Next in their number of steps, each round counting as one, plus 2 presses", async () => {
  const terminal = freshTerminal();
  await planFromPhone(terminal, [riceId, 1], [curryId, 1], [porkBowlId, 3]);
  const roundsOfSearing = 2;
  const stepPresses = 4 + 6 + (3 + roundsOfSearing);
  let response = await openBatchStart(terminal);
  let pressCount = 1;
  let lastStepFrame: Buffer | undefined;
  const stepsShown: (string | undefined)[] = [];
  do {
    lastStepFrame = await frameOf(response.clone());
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
    pressCount++;
    stepsShown.push(stepOnScreen(terminal));
  } while (answersInSession(response) && pressCount < 100);
  assert.equal(pressCount, stepPresses + 2);
  assert.equal(stepsShown.pop(), undefined);
  assert.equal(stepsShown.length, stepPresses);
  const expectedSteps = [riceId, curryId, porkBowlId].flatMap(
    (recipeId) =>
      terminal.store.recipe(recipeId)?.source.steps.map(({ id }) => `${recipeId} ${id}`) ?? [],
  );
  assert.deepEqual(new Set(stepsShown), new Set(expectedSteps));
  assertMatchesGolden("home-empty", await frameOf(response.clone()));
  assert.deepEqual(
    terminal.store.inputsSince(new Date(0)).map(({ kind }) => kind),
    ["recipe planned", "recipe planned", "recipe planned", "batch session started"],
  );
  const reopened = await undo(terminal, response);
  assert.deepEqual(await frameOf(reopened), lastStepFrame, "a long Move reopens the last step");
  assert.equal(terminal.store.plan(fixedNow).length, 1);
});

async function pressNextUntil(
  terminal: ReturnType<typeof freshTerminal>,
  response: Response,
  isReached: () => boolean,
) {
  let latest = response;
  for (let pressCount = 0; !isReached(); pressCount++) {
    assert.ok(pressCount < 50, "never reached");
    latest = await terminal.post(nextPress(latest.headers.get(terminalHeaders.frameId)));
  }
  return latest;
}

const textOnScreen = async ({ store }: ReturnType<typeof freshTerminal>, now = fixedNow) =>
  (await currentScreen(store, now, store.opened())).screen
    .replace(/<style>[\s\S]*<\/style>/, "")
    .replaceAll(/<.*?>/g, "");

test("a dish rated cook fresh and one with a long wait stay out of a batch session: home counts the two others, the batch start names those left out, and they are still planned after the last Next", async () => {
  const terminal = freshTerminal();
  const overnightRiceId = importOvernightRice(terminal);
  await planFromPhone(terminal, [pancakeId, 1], [curryId, 2], [overnightRiceId, 1], [pickleId, 1]);
  assert.match(await textOnScreen(terminal), /Cook 2 together/);
  const batchStart = await openBatchStart(terminal);
  assert.match(
    await textOnScreen(terminal),
    /Stays planned: Chikin okonomiyaki \(cook fresh\), Gohan \(long wait\)/,
  );
  assertMatchesGolden("batch-start-dishes-left-out", await frameOf(batchStart.clone()));
  await pressNextUntil(
    terminal,
    await terminal.post(nextPress(batchStart.headers.get(terminalHeaders.frameId))),
    () => terminal.store.session(fixedNow) === undefined,
  );
  assert.deepEqual(await planOnPhone(terminal), [
    "Chicken and cabbage pancake ×1",
    "Plain rice ×1",
  ]);
});

test("a dish rated cook fresh joins the batch start once its page rates it batch OK", async () => {
  const terminal = freshTerminal();
  await planFromPhone(terminal, [pancakeId, 1], [curryId, 1], [pickleId, 1]);
  await openBatchStart(terminal);
  assert.match(await textOnScreen(terminal), /Stays planned: Chikin okonomiyaki \(cook fresh\)/);
  await replaceAdditions(terminal, pancakeId, { handsOnMinutes: "20", batchRating: "batch OK" });
  const batchStart = await textOnScreen(terminal);
  assert.doesNotMatch(batchStart, /Stays planned/);
  assert.match(batchStart, /Chikin okonomiyaki/);
});

test("a wait of 2 h partway keeps a dish out, and home has no batch row when that leaves one; a shorter wait, a range that starts under 2 h, a hands-on step, a last step of any length and no batch rating keep none out", async () => {
  const terminal = freshTerminal();
  const riceWith = (id: string, stepId: string, timer: Timer) =>
    importRiceWith(terminal, id, { [stepId]: { timer } });
  const pickle = terminal.store.recipe(pickleId);
  assert.ok(pickle);
  const additions = { ...pickle.additions, batchRating: undefined };
  const unrated = { ...pickle, id: "fixture-unrated-pickle", additions };
  assert.deepEqual(terminal.store.importRecipe(unrated), []);
  await planFromPhone(terminal, [curryId, 1]);
  const batchRowBeside = async (recipeId: string) => {
    await planFromPhone(terminal, [recipeId, 1]);
    const home = await terminal.post();
    const stopCount = home.headers.get(terminalHeaders.moveStops)?.split(" ").length;
    const [batchRow] = (await textOnScreen(terminal)).match(/Cook \d together/) ?? [];
    assert.equal(stopCount, batchRow ? 3 : 2);
    await terminal.postFromPhone("/plan/remove", { recipe: recipeId });
    return batchRow;
  };
  const attention = "walk-away";
  for (const leftOut of [
    riceWith("two-hours", "cook", { minutes: 120, attention }),
    riceWith("two-hours-with-no-mark", "cook", { minutes: 120 }),
    pancakeId,
  ]) {
    assert.equal(await batchRowBeside(leftOut), undefined, leftOut);
  }
  for (const joining of [
    riceWith("under-two-hours", "cook", { minutes: 119, attention }),
    riceWith("range-around-two-hours", "cook", { minutes: 110, upToMinutes: 130, attention }),
    riceWith("two-hours-hands-on", "cook", { minutes: 120, attention: "hands-on" }),
    riceWith("last-step", "fluff", { minutes: 600, attention }),
    unrated.id,
  ]) {
    assert.equal(await batchRowBeside(joining), "Cook 2 together", joining);
  }
});

test("the batch start says how long the session takes and how much of it is hands-on, both longer at a higher multiplier", async () => {
  const terminal = freshTerminal();
  await planFromPhone(terminal, [riceId, 1], [pickleId, 1]);
  await openBatchStart(terminal);
  assert.match(await textOnScreen(terminal), /^about 1 h 15 min · 10 min hands-on$/m);
  await planFromPhone(terminal, [riceId, 3], [pickleId, 3]);
  assert.match(await textOnScreen(terminal), /^about 1 h 20 min · 20 min hands-on$/m);
});

test("the batch start's time is for the counts on Kitchen: two dishes that share a rice cooker take longer than with one each", async () => {
  const terminal = freshTerminal();
  await planFromPhone(terminal, [riceId, 1], [importRiceWith(terminal, "other-rice", {}), 1]);
  await openBatchStart(terminal);
  assert.match(await textOnScreen(terminal), /^about 2 h · 10 min hands-on$/m);
  terminal.store.setCount("rice-cooker", 2, fixedNow);
  assert.match(await textOnScreen(terminal), /^about 1 h 20 min · 10 min hands-on$/m);
});

test("the batch start says 0 min hands-on when every step carries on by itself", async () => {
  const terminal = freshTerminal();
  const timer: Timer = { minutes: 10, attention: "walk-away" };
  const everyStep = { rinse: { timer }, soak: { timer }, cook: { timer }, fluff: { timer } };
  for (const id of ["one", "other"]) {
    await planFromPhone(terminal, [importRiceWith(terminal, id, everyStep), 1]);
  }
  await openBatchStart(terminal);
  assert.match(await textOnScreen(terminal), /^about 50 min · 0 min hands-on$/m);
});

test("a batch session's step names its dish, counts the whole session, says what an earlier step made in its own words, and names the dish of a next step that is another's; Grid shows that dish's grid", async () => {
  const terminal = freshTerminal();
  await planFromPhone(terminal, [riceId, 1], [curryId, 1], [pickleId, 1]);
  const simmer = await pressNextUntil(
    terminal,
    await startBatchSession(terminal),
    () => stepOnScreen(terminal) === `${curryId} simmer`,
  );
  assertMatchesGolden("batch-step", await frameOf(simmer.clone()));
  const grid = await terminal.post(gridPress(simmer.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("batch-grid", await frameOf(grid.clone()));
  const stepAgain = await terminal.post(gridPress(grid.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("batch-step", await frameOf(stepAgain));
});

test("at a dish's last step it leaves the plan, counts as cooked and takes its fresh food out, while the others stay planned and the session goes on", async () => {
  const terminal = freshTerminal();
  putPantryKeysOnHand(terminal);
  terminal.store.putOnHand("cucumber", new Date("2026-12-05T10:00:00"));
  await planFromPhone(terminal, [porkBowlId, 1], [pickleId, 1], [riceId, 2]);
  const lastStep = await pressNextUntil(
    terminal,
    await startBatchSession(terminal),
    () => stepOnScreen(terminal) === `${porkBowlId} serve`,
  );
  const plannedBefore = await planOnPhone(terminal);
  assert.ok(plannedBefore.includes("Ginger pork rice bowl ×1"));
  assert.deepEqual(onHandOn(terminal), pantryKeys);
  const cucumberBefore = terminal.store.onHand("cucumber", "2026-12-06");
  const goesOn = await terminal.post(nextPress(lastStep.headers.get(terminalHeaders.frameId)));
  assert.equal(answersInSession(goesOn), true);
  assertMatchesGolden("batch-step-after-dish-end", await frameOf(goesOn.clone()));
  assert.deepEqual(
    await planOnPhone(terminal),
    plannedBefore.filter((dish) => dish !== "Ginger pork rice bowl ×1"),
  );
  assert.equal(await cookedOnWeek(terminal, "Ginger pork rice bowl"), "cooked once");
  assert.equal(await cookedOnWeek(terminal, "Plain rice"), undefined);
  assert.deepEqual(onHandOn(terminal), ["cabbage", "soy-sauce"]);
  assert.equal(terminal.store.onHand("cucumber", "2026-12-06"), cucumberBefore);
});

test("a wake or a server restart mid-session answers the same frame, after a wait has ended and with other counts on Kitchen too", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  await planFromPhone(terminal, [riceId, 1], [curryId, 1], [pickleId, 1]);
  const afterCook = await pressNextUntil(
    terminal,
    await startBatchSession(terminal),
    () => terminal.store.session(now)?.batchSession?.presses.at(-1)?.stepId === "simmer",
  );
  const frame = await frameOf(afterCook);
  now = new Date(fixedNow.getTime() + 3 * hourMs);
  terminal.store.setCount("pot", 0, now);
  assert.deepEqual(await frameOf(await terminal.post()), frame, "a wake");
  const restarted = freshTerminal(() => now, terminal.storePath);
  assert.deepEqual(await frameOf(await restarted.post()), frame, "a restart");
});

test("a Next sent twice, or pressed twice on one frame, marks one step done, across a change of dish too", async () => {
  const terminal = freshTerminal();
  await planFromPhone(terminal, [riceId, 1], [curryId, 1], [pickleId, 1]);
  let response = await startBatchSession(terminal);
  let dishChanges = 0;
  for (let stepsDone = 1; stepsDone < 4 + 6 + 2; stepsDone++) {
    const dishBefore = terminal.store.session(fixedNow)?.recipeId;
    const pressed = nextPress(response.headers.get(terminalHeaders.frameId));
    const pressedAgain = nextPress(response.headers.get(terminalHeaders.frameId));
    const afterOne = await terminal.post(pressed);
    const frame = await frameOf(afterOne.clone());
    assert.deepEqual(await frameOf(await terminal.post(pressed)), frame, "replayed");
    assert.deepEqual(await frameOf(await terminal.post(pressedAgain)), frame, "pressed again");
    assert.equal(terminal.store.session(fixedNow)?.batchSession?.presses.length, stepsDone);
    if (terminal.store.session(fixedNow)?.recipeId !== dishBefore) dishChanges++;
    response = afterOne;
  }
  assert.ok(dishChanges > 0);
});

test("with 0 or 1 frying pans on Kitchen, two dishes that need one never hold it together; with 2 they do", async () => {
  const panStepsWith = async (panCount: number) => {
    const terminal = freshTerminal();
    const porkBowl = terminal.store.recipe(porkBowlId);
    assert.ok(porkBowl);
    const steps = porkBowl.source.steps.map((step) =>
      step.id === "sear"
        ? { ...step, timer: { minutes: 20, attention: "walk-away" as const } }
        : step,
    );
    const source = { ...porkBowl.source, steps };
    for (const id of ["one", "other"]) {
      assert.deepEqual(terminal.store.importRecipe({ ...porkBowl, id, source }), []);
      await planFromPhone(terminal, [id, 1]);
    }
    terminal.store.setCount("frying-pan", panCount, fixedNow);
    let response = await startBatchSession(terminal);
    const panSteps: string[] = [];
    while (answersInSession(response)) {
      const { recipeId, stepId } = terminal.store.session(fixedNow) ?? {};
      if (stepId === "sear" || stepId === "glaze") panSteps.push(`${recipeId} ${stepId}`);
      response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
    }
    return panSteps;
  };
  const oneAtATime = ["one sear", "one glaze", "other sear", "other glaze"];
  assert.deepEqual(await panStepsWith(0), oneAtATime);
  assert.deepEqual(await panStepsWith(1), oneAtATime);
  assert.deepEqual((await panStepsWith(2)).slice(0, 2), ["one sear", "other sear"]);
});

// Quick to compare in bulk, where a failed comparison of whole frames takes minutes to print.
const frameHash = async (response: Response) =>
  createHash("sha256")
    .update(await frameOf(response.clone()))
    .digest("hex");

test("Back and a long Move in a batch session each answer the frames shown before, in reverse order, across a change of dish and a dish's end, and Next then goes on as before", async () => {
  // One fewer than the trail holds: a frame at its end has no Back label.
  const stepsBackTried = 4;
  for (const takeBack of [back, undo]) {
    const terminal = freshTerminal();
    await planFromPhone(terminal, [riceId, 1], [curryId, 1], [pickleId, 1]);
    let response = await startBatchSession(terminal);
    const framesShown = [await frameHash(response)];
    while (answersInSession(response)) {
      const [furthestBack, ...laterFrames] = framesShown.slice(-stepsBackTried - 1);
      for (const earlierFrame of [furthestBack, ...laterFrames].reverse().slice(1)) {
        response = await takeBack(terminal, response);
        assert.equal(await frameHash(response), earlierFrame, takeBack.name);
      }
      if (laterFrames.length === framesShown.length - 1) {
        const unchanged = await takeBack(terminal, response);
        assert.equal(await frameHash(unchanged), furthestBack, "nothing left to take back");
      }
      for (const laterFrame of laterFrames) {
        response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
        assert.equal(await frameHash(response), laterFrame, "Next goes on as before");
      }
      response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
      framesShown.push(await frameHash(response));
    }
    assert.deepEqual(terminal.store.plan(fixedNow), []);
  }
});

test("Back or a long Move on the step after a dish's last one puts the dish back in the session and in its place in the plan, its fresh food on hand and its cooked record gone; the others stay as they were", async () => {
  for (const takeBack of [back, undo]) {
    let now = fixedNow;
    const terminal = freshTerminal(() => now);
    putPantryKeysOnHand(terminal);
    for (const dish of [riceId, porkBowlId, curryId]) {
      await planFromPhone(terminal, [dish, dish === porkBowlId ? 2 : 1]);
      now = new Date(now.getTime() + 1000);
    }
    const lastStep = await pressNextUntil(
      terminal,
      await startBatchSession(terminal, now),
      () => stepOnScreen(terminal, now) === `${porkBowlId} serve`,
    );
    const lastStepFrame = await frameHash(lastStep);
    const sessionBefore = terminal.store.session(now);
    const plannedBefore = await planOnPhone(terminal);
    assert.ok(plannedBefore.indexOf("Ginger pork rice bowl ×2") < plannedBefore.length - 1);
    const goesOn = await terminal.post(nextPress(lastStep.headers.get(terminalHeaders.frameId)));
    assert.equal(await cookedOnWeek(terminal, "Ginger pork rice bowl"), "cooked once");
    const takenBack = await takeBack(terminal, goesOn);
    assert.equal(await frameHash(takenBack), lastStepFrame, takeBack.name);
    assert.deepEqual(terminal.store.session(now)?.otherDishes, sessionBefore?.otherDishes);
    assert.deepEqual(await planOnPhone(terminal), plannedBefore);
    assert.deepEqual(onHandOn(terminal), pantryKeys);
    assert.equal(await cookedOnWeek(terminal, "Ginger pork rice bowl"), undefined);
    const goesOnAgain = await terminal.post(
      nextPress(takenBack.headers.get(terminalHeaders.frameId)),
    );
    assert.equal(await frameHash(goesOnAgain), await frameHash(goesOn), "Next goes on as before");
    assert.equal(await cookedOnWeek(terminal, "Ginger pork rice bowl"), "cooked once");
  }
});

const isPorkBowlPlanned = ({ store }: ReturnType<typeof freshTerminal>) =>
  store.plan(fixedNow).some(({ recipe }) => recipe.id === porkBowlId);

test("with a dish's end among them, five presses go back and a sixth changes nothing", async () => {
  for (const takeBack of [back, undo]) {
    const terminal = freshTerminal();
    await planFromPhone(terminal, [porkBowlId, 1], [curryId, 1], [riceId, 1]);
    let response = await startBatchSession(terminal);
    const stepsShown = [stepOnScreen(terminal)];
    const pressNextOnce = async () => {
      response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
      stepsShown.push(stepOnScreen(terminal));
    };
    while (isPorkBowlPlanned(terminal)) await pressNextOnce();
    for (let pressCount = 0; pressCount < 2; pressCount++) await pressNextOnce();
    assert.ok(stepsShown.length > 6, "more presses made than the trail holds");
    for (const stepBefore of stepsShown.slice(-6, -1).reverse()) {
      response = await takeBack(terminal, response);
      assert.equal(stepOnScreen(terminal), stepBefore, takeBack.name);
    }
    assert.equal(isPorkBowlPlanned(terminal), true);
    const unchanged = await takeBack(terminal, response);
    assert.equal(await frameHash(unchanged), await frameHash(response), "a sixth");
  }
});

test("a long Move after a batch session's last Next brings back only the last dish; further ones bring back a dish that ended before it", async () => {
  const terminal = freshTerminal();
  await planFromPhone(terminal, [riceId, 1], [curryId, 1], [pickleId, 1]);
  let response = await startBatchSession(terminal);
  let lastStep: string | undefined;
  while (answersInSession(response)) {
    lastStep = stepOnScreen(terminal);
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
  }
  response = await undo(terminal, response);
  assert.equal(stepOnScreen(terminal), lastStep);
  const planned = () => terminal.store.plan(fixedNow).map(({ recipe }) => recipe.id);
  const lastDish = terminal.store.session(fixedNow)?.recipeId;
  assert.deepEqual(planned(), [lastDish]);
  assert.deepEqual(terminal.store.session(fixedNow)?.otherDishes, []);
  for (let pressCount = 0; pressCount < 4; pressCount++) response = await undo(terminal, response);
  const session = terminal.store.session(fixedNow);
  assert.ok(session?.otherDishes?.length, "an earlier dish is back");
  const beingCooked = [session.recipeId, ...session.otherDishes.map(({ recipeId }) => recipeId)];
  assert.deepEqual(planned().toSorted(), beingCooked.toSorted());
});

test("Back or a long Move over a walk-away step takes back its wait: its dish is no longer waiting", async () => {
  for (const takeBack of [back, undo]) {
    const terminal = freshTerminal();
    await planFromPhone(terminal, [riceId, 1], [curryId, 1], [pickleId, 1]);
    const waitingSteps = () => {
      const batchSession = terminal.store.session(fixedNow)?.batchSession;
      assert.ok(batchSession);
      const presses = batchSession.presses.map((next) => ({ ...next, at: new Date(next.at) }));
      const { dishes } = batchSession;
      return conduct({ dishes, presses, counts: terminal.store.counts() }, fixedNow).waiting.map(
        ({ recipeId, stepId }) => `${recipeId} ${stepId}`,
      );
    };
    const simmer = await pressNextUntil(
      terminal,
      await startBatchSession(terminal),
      () => stepOnScreen(terminal) === `${curryId} simmer`,
    );
    const waitingBefore = waitingSteps();
    const afterSimmer = await terminal.post(nextPress(simmer.headers.get(terminalHeaders.frameId)));
    assert.ok(waitingSteps().includes(`${curryId} simmer`));
    await takeBack(terminal, afterSimmer);
    assert.deepEqual(waitingSteps(), waitingBefore, takeBack.name);
    assert.equal(waitingBefore.includes(`${curryId} simmer`), false);
  }
});

test("a dish that ended mid-session and was corrected or deleted since is never brought back", async () => {
  const changes: Record<string, (freshStore: Store) => void> = {
    corrected: correctPork,
    deleted: (freshStore) => assert.equal(freshStore.deleteRecipes([porkBowlId], fixedNow), true),
  };
  for (const [change, makeChange] of Object.entries(changes)) {
    for (const takeBack of [back, undo]) {
      const terminal = freshTerminal();
      await planFromPhone(terminal, [porkBowlId, 1], [curryId, 1], [riceId, 1]);
      const afterEnd = await pressNextUntil(
        terminal,
        await startBatchSession(terminal),
        () => !isPorkBowlPlanned(terminal),
      );
      const stepAfterEnd = stepOnScreen(terminal);
      const afterNextStep = await terminal.post(
        nextPress(afterEnd.headers.get(terminalHeaders.frameId)),
      );
      makeChange(terminal.store);
      let response = await takeBack(terminal, afterNextStep);
      assert.equal(stepOnScreen(terminal), stepAfterEnd, `${change}, ${takeBack.name}`);
      const frame = await frameHash(response);
      response = await takeBack(terminal, response);
      assert.equal(await frameHash(response), frame, `${change}, ${takeBack.name} again`);
      assert.equal(isPorkBowlPlanned(terminal), false);
      assert.equal(isBeingCooked(terminal.store.session(fixedNow), porkBowlId), false);
    }
  }
});

test("a dish that ended mid-session and was planned again since, on the phone or by the assistant, is never brought back, and that new plan outlives the session", async () => {
  const waysToPlan: Record<string, (terminal: ReturnType<typeof freshTerminal>) => unknown> = {
    phone: (terminal) => planFromPhone(terminal, [porkBowlId, 3]),
    assistant: ({ store }) => store.planForAssistant(porkBowlId, fixedNow, 3),
  };
  for (const [way, planAgain] of Object.entries(waysToPlan)) {
    for (const takeBack of [back, undo]) {
      const terminal = freshTerminal();
      await planFromPhone(terminal, [porkBowlId, 2], [curryId, 1], [riceId, 1]);
      let response = await pressNextUntil(
        terminal,
        await startBatchSession(terminal),
        () => !isPorkBowlPlanned(terminal),
      );
      await planAgain(terminal);
      response = await takeBack(terminal, response);
      const isPorkBack = isBeingCooked(terminal.store.session(fixedNow), porkBowlId);
      assert.equal(isPorkBack, false, `${way}, ${takeBack.name}`);
      while (answersInSession(response)) {
        response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
      }
      assert.deepEqual(await planOnPhone(terminal), ["Ginger pork rice bowl ×3"]);
    }
  }
});

test("a dish planned at another multiplier mid-session, or finished and then corrected or deleted, changes no frame of the session", async () => {
  const framesOf = async (change?: (terminal: ReturnType<typeof freshTerminal>) => unknown) => {
    const terminal = freshTerminal();
    await planFromPhone(terminal, [porkBowlId, 1], [curryId, 1], [riceId, 1]);
    let response = await pressNextUntil(
      terminal,
      await startBatchSession(terminal),
      () => !isPorkBowlPlanned(terminal),
    );
    // One step on, so that Back has a step to go back to whether or not that dish can come back.
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
    await change?.(terminal);
    response = await terminal.post();
    const frames: string[] = [];
    while (answersInSession(response)) {
      assert.ok(frames.length < 50, "never ends");
      frames.push(await frameHash(response));
      response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
    }
    assert.deepEqual(terminal.store.plan(fixedNow), []);
    return frames;
  };
  const unchanged = await framesOf();
  assert.ok(unchanged.length > 1);
  const corrected = await framesOf(({ store }) => correctPork(store));
  assert.deepEqual(corrected, unchanged, "corrected");
  const deleted = await framesOf(({ store }) =>
    assert.equal(store.deleteRecipes([porkBowlId], fixedNow), true),
  );
  assert.deepEqual(deleted, unchanged, "deleted");
  const replanned = await framesOf((terminal) =>
    planFromPhone(terminal, [curryId, 3], [riceId, 3]),
  );
  assert.deepEqual(replanned, unchanged, "at another multiplier");
});

async function pressNextPast(
  terminal: ReturnType<typeof freshTerminal>,
  response: Response,
  step: string,
) {
  const onStep = await pressNextUntil(terminal, response, () => stepOnScreen(terminal) === step);
  return terminal.post(nextPress(onStep.headers.get(terminalHeaders.frameId)));
}

// A session with the pickle finished, the curry started, and the pork bowl on screen with no step done.
async function openSessionOfOneDishEach(terminal: ReturnType<typeof freshTerminal>) {
  for (const key of ["cucumber", "carrot", "pork-shoulder"]) {
    terminal.store.putOnHand(key, new Date("2026-12-05T10:00:00"));
  }
  await planFromPhone(terminal, [pickleId, 1], [curryId, 1], [porkBowlId, 1]);
  const response = await pressNextPast(
    terminal,
    await startBatchSession(terminal),
    `${pickleId} press`,
  );
  assert.equal(stepOnScreen(terminal), `${porkBowlId} grate`);
  return response;
}

async function assertOnlyStartedDishEnded(terminal: ReturnType<typeof freshTerminal>, way: string) {
  assert.deepEqual(await planOnPhone(terminal), ["Ginger pork rice bowl ×1"], way);
  assert.equal(await cookedOnWeek(terminal, "Quick cucumber pickle"), "cooked once", way);
  for (const name of ["Chicken and vegetable curry", "Ginger pork rice bowl"]) {
    assert.equal(await cookedOnWeek(terminal, name), undefined, `${way}, ${name}`);
  }
  const onHand = ["cucumber", "carrot", "pork-shoulder"].filter((key) =>
    terminal.store.onHand(key, "2026-12-06"),
  );
  assert.deepEqual(onHand, ["pork-shoulder"], way);
}

test("a batch session ended from the phone counts its finished dish as cooked, takes the started one off the plan uncooked with its fresh food, and leaves the untouched one planned", async () => {
  const terminal = freshTerminal();
  await openSessionOfOneDishEach(terminal);
  await terminal.postFromPhone("/session/end");
  assert.equal(answersInSession(await terminal.post()), false);
  await assertOnlyStartedDishEnded(terminal, "ended from the phone");
  await terminal.postFromPhone("/session/end");
  assert.deepEqual(
    terminal.store.inputsSince(new Date(0)).map(({ kind }) => kind),
    [...Array(3).fill("recipe planned"), "batch session started", "session ended from the phone"],
  );
});

test("a dish with one round of its first step done has started: ending the batch session takes it off the plan", async () => {
  const terminal = freshTerminal();
  await openSessionOfOneDishEach(terminal);
  const session = terminal.store.session(fixedNow);
  assert.ok(session);
  terminal.store.saveSession({ ...session, roundsDone: 1 });
  await terminal.postFromPhone("/session/end");
  assert.deepEqual(await planOnPhone(terminal), []);
  assert.equal(terminal.store.onHand("pork-shoulder", "2026-12-06"), false);
});

test("a batch session left alone ends the same way 12 h after the last press, or after the latest wait if that ends later, and not before", async () => {
  const simmerMinutes = 20;
  for (const lastPressMinute of [0, simmerMinutes + 10]) {
    let now = fixedNow;
    const terminal = freshTerminal(() => now);
    const response = await openSessionOfOneDishEach(terminal);
    now = new Date(fixedNow.getTime() + lastPressMinute * 60_000);
    await terminal.post(gridPress(response.headers.get(terminalHeaders.frameId), now));
    const agesOutAtMs =
      fixedNow.getTime() + Math.max(lastPressMinute, simmerMinutes) * 60_000 + 12 * hourMs;
    const way = `last press at minute ${lastPressMinute}`;
    now = new Date(agesOutAtMs - 60_000);
    assert.equal(answersInSession(await terminal.post()), true, way);
    now = new Date(agesOutAtMs);
    assert.equal(answersInSession(await terminal.post()), false, way);
    await assertOnlyStartedDishEnded(terminal, way);
  }
});

test("a long Move right after End session on the phone reopens the session with every dish the end took out of it, for one recipe too", async () => {
  const terminal = freshTerminal();
  const step = await openSessionOfOneDishEach(terminal);
  const sessionBefore = terminal.store.session(fixedNow);
  const plannedBefore = await planOnPhone(terminal);
  await terminal.postFromPhone("/session/end");
  const reopened = await undo(terminal, step);
  assert.equal(await frameHash(reopened), await frameHash(step));
  assert.deepEqual(terminal.store.session(fixedNow), sessionBefore);
  assert.deepEqual((await planOnPhone(terminal)).toSorted(), plannedBefore.toSorted());
  assert.equal(terminal.store.onHand("carrot", "2026-12-06"), true);
  assert.equal(await cookedOnWeek(terminal, "Quick cucumber pickle"), "cooked once");

  const oneRecipeTerminal = freshTerminal();
  const soak = await openStep(oneRecipeTerminal, riceId, 2);
  await oneRecipeTerminal.postFromPhone("/session/end");
  assert.deepEqual(await planOnPhone(oneRecipeTerminal), []);
  assert.equal(await frameHash(await undo(oneRecipeTerminal, soak)), await frameHash(soak));
  assert.deepEqual(await planOnPhone(oneRecipeTerminal), ["Plain rice ×1"]);
});

test("a dish that stayed planned when its session ended and was removed since is never brought back", async () => {
  const terminal = freshTerminal();
  const step = await openSessionOfOneDishEach(terminal);
  await terminal.postFromPhone("/session/end");
  await terminal.postFromPhone("/plan/remove", { recipe: porkBowlId });
  assert.equal(answersInSession(await undo(terminal, step)), false);
  assert.deepEqual(await planOnPhone(terminal), []);
});

// A session of the rice, waiting, the curry on screen partway, and the pickle with no step done.
async function openSessionOnTheCurry(terminal: ReturnType<typeof freshTerminal>) {
  for (const key of ["cucumber", "carrot"]) {
    terminal.store.putOnHand(key, new Date("2026-12-05T10:00:00"));
  }
  await planFromPhone(terminal, [riceId, 1], [curryId, 1], [pickleId, 1]);
  return pressNextUntil(
    terminal,
    await startBatchSession(terminal),
    () => stepOnScreen(terminal) === `${curryId} brown`,
  );
}

const cookingOnWeek = async (terminal: ReturnType<typeof freshTerminal>) =>
  (await (await terminal.backoffice.request("/week")).text())
    .match(/class="cooking">.*?<\/form>/)?.[0]
    .replaceAll(/<.*?>/g, "|")
    .split("|")
    .filter((text) => text !== "")
    .slice(1);

test("removing the dish on screen gives another dish's step at the next frame, takes its fresh food out uncooked, and undo then changes nothing", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const brown = await openSessionOnTheCurry(terminal);
  await terminal.post(gridPress(brown.headers.get(terminalHeaders.frameId)));
  const idleFrom = terminal.store.session(now)?.idleFrom;
  now = new Date(fixedNow.getTime() + 60_000);
  await terminal.postFromPhone("/plan/remove", removeCurry);
  assert.deepEqual(terminal.store.session(now)?.idleFrom, idleFrom, "not a press");
  now = fixedNow;
  const goesOn = await terminal.post();
  assert.equal(stepOnScreen(terminal), `${pickleId} rub`);
  const text = await textOnScreen(terminal);
  assert.match(text, /step 3 of 6/);
  assert.match(text, /Waiting: Gohan, 30 min/);
  assert.doesNotMatch(text, /karē/);
  assert.deepEqual(await planOnPhone(terminal), ["Plain rice ×1", "Quick cucumber pickle ×1"]);
  assert.equal(await cookedOnWeek(terminal, "Chicken and vegetable curry"), undefined);
  assert.equal(terminal.store.onHand("carrot", "2026-12-06"), false);
  assert.equal(terminal.store.onHand("cucumber", "2026-12-06"), true);
  for (const takeBack of [back, undo]) {
    assert.equal(await frameHash(await takeBack(terminal, goesOn)), await frameHash(goesOn));
  }
  const stale = await terminal.post(nextPress(brown.headers.get(terminalHeaders.frameId)));
  assert.equal(await frameHash(stale), await frameHash(goesOn), "Next on the removed dish's step");
  assert.equal(terminal.store.inputsSince(fixedNow).at(-1)?.kind, "recipe removed");
});

test("removing another dish leaves the step on screen, no longer names that dish, and undo then changes nothing", async () => {
  for (const removedId of [riceId, pickleId]) {
    let now = fixedNow;
    const terminal = freshTerminal(() => now);
    await openSessionOnTheCurry(terminal);
    const removedName = terminal.store.recipe(removedId)?.source.name.romaji ?? "";
    assert.ok((await textOnScreen(terminal)).includes(removedName), removedId);
    // The rice's wait is over by then, so a step chosen again would be the rice's.
    now = new Date(fixedNow.getTime() + hourMs);
    await terminal.postFromPhone("/plan/remove", { recipe: removedId });
    const goesOn = await terminal.post();
    assert.equal(stepOnScreen(terminal), `${curryId} brown`, removedId);
    const text = await textOnScreen(terminal);
    assert.ok(!text.includes(removedName), removedId);
    const curry = terminal.store.recipe(curryId);
    const simmerText = curry?.source.steps.find(({ id }) => id === "simmer")?.text;
    assert.ok(text.includes(`\nNext: ${simmerText}\n`), removedId);
    assert.deepEqual(await cookingOnWeek(terminal), ["Cooking now", "2 dishes", "End session"]);
    assert.equal(terminal.store.onHand("cucumber", "2026-12-06"), true, removedId);
    assert.equal(await frameHash(await undo(terminal, goesOn)), await frameHash(goesOn));
    const simmer = await terminal.post(nextPress(goesOn.headers.get(terminalHeaders.frameId)));
    assert.equal(answersInSession(simmer), true);
    assert.equal(stepOnScreen(terminal), `${curryId} simmer`, removedId);
  }
});

test("removing the dish of both next steps names the next step of a dish that is left", async () => {
  const terminal = freshTerminal();
  await planFromPhone(terminal, [riceId, 1], [curryId, 1], [pickleId, 1]);
  await pressNextUntil(
    terminal,
    await startBatchSession(terminal),
    () => stepOnScreen(terminal) === `${riceId} soak`,
  );
  assert.match(
    await textOnScreen(terminal),
    /^Next · Chikin yasai karē: .*\nThen · Chikin yasai karē: /m,
  );
  await terminal.postFromPhone("/plan/remove", removeCurry);
  assert.equal(stepOnScreen(terminal), `${riceId} soak`);
  assert.match(await textOnScreen(terminal), /^Next · Kyūri no asazuke: /m);
});

test("after a removal the next step is the one that comes once the step on screen has taken its minutes", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  await planFromPhone(terminal, [riceId, 1], [curryId, 1], [pickleId, 1], [porkBowlId, 1]);
  let response = await startBatchSession(terminal);
  const pressNextAt = async (minute: number) => {
    now = new Date(fixedNow.getTime() + minute * 60_000);
    response = await terminal.post(
      nextPress(response.headers.get(terminalHeaders.frameId), "", now),
    );
  };
  // The soak's Next is at minute 3, so its 30 minutes end while the ginger is grated.
  for (const minute of [2, 3, 9, 15, 23, 24, 28, 29]) await pressNextAt(minute);
  assert.equal(stepOnScreen(terminal, now), `${porkBowlId} grate`);
  await terminal.postFromPhone("/plan/remove", removeCurry);
  assert.match(await textOnScreen(terminal, now), /^Next · Gohan: /m);
  response = await terminal.post();
  await pressNextAt(35);
  assert.equal(stepOnScreen(terminal, now), `${riceId} cook`);
});

test("removing dishes until one is left goes on with that one to its last Next, and removing the last one ends the session", async () => {
  for (const removesTheLast of [false, true]) {
    const terminal = freshTerminal();
    await openSessionOnTheCurry(terminal);
    await terminal.postFromPhone("/plan/remove", removeCurry);
    await terminal.postFromPhone("/plan/remove", { recipe: pickleId });
    let response = await terminal.post();
    assert.equal(stepOnScreen(terminal), `${riceId} cook`);
    if (removesTheLast) {
      await terminal.postFromPhone("/plan/remove", { recipe: riceId });
      response = await terminal.post();
    } else {
      for (const step of ["cook", "fluff"]) {
        assert.equal(stepOnScreen(terminal), `${riceId} ${step}`);
        response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
      }
    }
    assert.equal(answersInSession(response), false);
    assertMatchesGolden("home-empty", await frameOf(response));
    assert.equal(
      await cookedOnWeek(terminal, "Plain rice"),
      removesTheLast ? undefined : "cooked once",
    );
  }
});

test("a dish planned mid-session is on Week and in no step, and is on home once the session ends", async () => {
  const terminal = freshTerminal();
  await planFromPhone(terminal, [curryId, 1], [pickleId, 1]);
  let response = await startBatchSession(terminal);
  await planFromPhone(terminal, [riceId, 1]);
  assert.ok((await planOnPhone(terminal)).includes("Plain rice ×1"));
  while (answersInSession(response)) {
    assert.doesNotMatch(await textOnScreen(terminal), /Gohan/);
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
  }
  assertMatchesGolden(`home-${riceId}`, await frameOf(response));
});

test("Week says how many dishes are being cooked, one fewer once a dish has ended, and names a dish alone", async () => {
  const terminal = freshTerminal();
  await openSessionOnTheCurry(terminal);
  assert.deepEqual(await cookingOnWeek(terminal), ["Cooking now", "3 dishes", "End session"]);
  await pressNextUntil(terminal, await terminal.post(), () =>
    terminal.store.plan(fixedNow).every(({ recipe }) => recipe.id !== pickleId),
  );
  assert.deepEqual(await cookingOnWeek(terminal), ["Cooking now", "2 dishes", "End session"]);
  await terminal.postFromPhone("/plan/remove", removeCurry);
  assert.deepEqual(await cookingOnWeek(terminal), ["Cooking now", "Plain rice", "End session"]);
  await terminal.postFromPhone("/session/end");
  assert.equal(await cookingOnWeek(terminal), undefined);
  await openFirstStep(terminal, riceId);
  assert.deepEqual(await cookingOnWeek(terminal), ["Cooking now", "Plain rice", "End session"]);
});

// Presses Next at each minute of a batch session of rice, curry and pickle, and answers the step each
// press shows, with the wait it follows and the dishes waiting.
async function stepsShownAt(minutes: number[], riceChanges: Record<string, Partial<Step>> = {}) {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  importRiceWith(terminal, riceId, riceChanges);
  await planFromPhone(terminal, [riceId, 1], [curryId, 1], [pickleId, 1]);
  let response = await startBatchSession(terminal);
  const shown: string[] = [];
  for (const minute of minutes) {
    now = new Date(fixedNow.getTime() + minute * 60_000);
    response = await terminal.post(
      nextPress(response.headers.get(terminalHeaders.frameId), "", now),
    );
    const waitLines = (await textOnScreen(terminal, now)).match(/^(After the wait|Waiting).*$/gm);
    shown.push([stepOnScreen(terminal, now), ...(waitLines ?? [])].join(" | "));
  }
  return shown;
}

test("a step names the dishes waiting with their minutes, the soonest first; a press before a wait is over goes on with other work, and the first one after it brings the dish back, headed by the wait's minutes and its done-cue if it has one", async () => {
  assert.deepEqual(await stepsShownAt([2, 3, 7, 11, 21, 31, 32, 34, 52]), [
    `${riceId} soak`,
    `${curryId} cut | Waiting: Gohan, 30 min`,
    `${curryId} grate | Waiting: Gohan, 30 min`,
    `${curryId} brown | Waiting: Gohan, 30 min`,
    `${curryId} simmer | Waiting: Gohan, 30 min`,
    `${pickleId} rub | Waiting: Gohan, 30 min · Chikin yasai karē, 20 min`,
    `${pickleId} press | Waiting: Gohan, 30 min · Chikin yasai karē, 20 min`,
    `${riceId} cook | After the wait: 30 min | Waiting: Kyūri no asazuke, 10 min · Chikin yasai karē, 20 min`,
    `${curryId} season | After the wait: 20 min · until the carrot is tender | Waiting: Gohan, 40 min`,
  ]);
});

test("a dish finished on a walk-away step is named as waiting until its minutes are over", async () => {
  const lastStepsShown = async (minuteAfterItsLastNext: number) =>
    (await stepsShownAt([2, 3, 7, 11, 21, 31, 32, 34, minuteAfterItsLastNext])).at(-1);
  assert.match((await lastStepsShown(43)) ?? "", /Waiting: Kyūri no asazuke, 10 min/);
  assert.doesNotMatch((await lastStepsShown(44)) ?? "", /Kyūri/);
});

test("a wait with a range shows it as a range, and its dish comes back from the low end", async () => {
  const soak = { timer: { minutes: 20, upToMinutes: 30 }, doneCue: "until the grains are white" };
  assert.deepEqual((await stepsShownAt([2, 3, 7, 11, 21, 22, 23], { soak })).slice(-2), [
    `${pickleId} rub | Waiting: Gohan, 20–30 min · Chikin yasai karē, 20 min`,
    `${riceId} cook | After the wait: 20–30 min · until the grains are white | Waiting: Chikin yasai karē, 20 min`,
  ]);
});

test("when only waiting is left, the step after the soonest wait shows, headed by that wait", async () => {
  assert.deepEqual((await stepsShownAt([2, 3, 7, 11, 21, 31, 32, 34, 45, 46, 47])).slice(-3), [
    `${curryId} season | After the wait: 20 min · until the carrot is tender | Waiting: Gohan, 40 min`,
    `${curryId} finish | Waiting: Gohan, 40 min`,
    `${riceId} fluff | After the wait: 40 min`,
  ]);
});

test("a dish waiting is named while the cook does its other steps, and not on the step that needs that wait", async () => {
  const terminal = freshTerminal();
  const attention = "walk-away";
  importRiceWith(terminal, riceId, {
    rinse: { timer: { minutes: 30, attention } },
    soak: { inputs: ["water"], timer: { minutes: 10, attention } },
    cook: { inputs: ["rinse", "soak", "kombu"] },
  });
  await planFromPhone(terminal, [riceId, 1], [pickleId, 1]);
  const waitLines = async () =>
    (await textOnScreen(terminal)).match(/^(After the wait|Waiting).*$/gm);
  const afterRinse = await pressNextPast(
    terminal,
    await startBatchSession(terminal),
    `${riceId} rinse`,
  );
  assert.equal(stepOnScreen(terminal), `${riceId} soak`);
  assert.deepEqual(await waitLines(), ["Waiting: Gohan, 30 min"]);
  await pressNextUntil(terminal, afterRinse, () => stepOnScreen(terminal) === `${riceId} cook`);
  assert.deepEqual(await waitLines(), [
    "After the wait: 30 min · until the water runs clear",
    "Waiting: Kyūri no asazuke, 10 min",
  ]);
});

test("a batch session saved before its waits were kept shows its step without them, and names them from the next press on", async () => {
  const terminal = freshTerminal();
  await planFromPhone(terminal, [riceId, 1], [curryId, 1]);
  await pressNextPast(terminal, await startBatchSession(terminal), `${riceId} soak`);
  const session = terminal.store.session(fixedNow);
  assert.ok(session?.batchSession);
  const { waiting, follows, ...olderRecord } = session.batchSession;
  assert.equal(waiting?.length, 1);
  assert.equal(follows, undefined);
  terminal.store.saveSession({ ...session, batchSession: olderRecord });
  const wake = await terminal.post();
  assert.equal(wake.status, 200);
  assert.doesNotMatch(await textOnScreen(terminal), /^Waiting/m);
  await terminal.post(nextPress(wake.headers.get(terminalHeaders.frameId)));
  assert.match(await textOnScreen(terminal), /^Waiting: Gohan, 30 min$/m);
});

test("a step that waited for another dish's equipment is headed by that wait, with the other dish's name", async () => {
  const terminal = freshTerminal();
  const keptWarm = {
    fluff: {
      equipment: ["rice-cooker"],
      timer: { minutes: 60, attention: "walk-away" as const },
      doneCue: "until everything else is on the table and everyone has sat down to eat",
    },
  };
  for (const id of ["one", "other"]) {
    await planFromPhone(terminal, [importRiceWith(terminal, id, keptWarm), 1]);
  }
  const afterFirstDish = await pressNextUntil(
    terminal,
    await startBatchSession(terminal),
    () => terminal.store.plan(fixedNow).length === 1,
  );
  assert.equal(stepOnScreen(terminal), "other cook");
  const text = await textOnScreen(terminal);
  assert.match(text, /^After the wait · Gohan: 60 min · until everything/m);
  assert.doesNotMatch(text, /^Waiting/m);
  assertMatchesGolden("batch-step-after-others-wait", await frameOf(afterFirstDish));
});

async function frameAfterSimmer(seasonText?: string) {
  const terminal = freshTerminal();
  const curry = terminal.store.recipe(curryId);
  assert.ok(curry);
  const steps = curry.source.steps.map((step) =>
    step.id === "season" ? { ...step, text: seasonText ?? step.text } : step,
  );
  const refusals = terminal.store.importRecipe({ ...curry, source: { ...curry.source, steps } });
  assert.deepEqual(refusals, []);
  await planFromPhone(terminal, [riceId, 1], [curryId, 1], [pickleId, 1]);
  const season = await pressNextUntil(
    terminal,
    await startBatchSession(terminal),
    () => stepOnScreen(terminal) === `${curryId} season`,
  );
  const lines = (await textOnScreen(terminal)).match(/^(After the wait|Next|Then|Waiting)/gm);
  assert.deepEqual(lines, ["After the wait", "Next", "Then", "Waiting"]);
  return frameOf(season);
}

test("a crowded step of a batch session gives up its Then line, then its Next line, both before its text gets smaller than they are, then the dishes waiting, and keeps its heading", async (context: TestContext) => {
  const framesByName = {
    "batch-step-after-wait": await frameAfterSimmer(),
    "batch-step-tight-without-then": await frameAfterSimmer("Melt in the roux, then the honey"),
    "batch-step-tight-without-waiting": await frameAfterSimmer(
      `Melt in the roux${", then the honey".repeat(20)}`,
    ),
  };
  for (const [frameName, frame] of Object.entries(framesByName)) {
    await context.test(frameName, () => assertMatchesGolden(frameName, frame));
  }
});

test("a step that import takes draws in a batch session after a wait, and one a word longer, which import refuses, would not", async (context) => {
  context.mock.method(console, "error", () => {});
  for (const [wordCount, fits] of [
    [234, true],
    [235, false],
  ] as const) {
    const terminal = freshTerminal();
    importRiceWith(terminal, riceId, { fluff: { text: "stir ".repeat(wordCount) } });
    const rice = terminal.store.recipe(riceId);
    assert.ok(rice);
    const unfit = await unfitSteps(rice, terminal.store.ingredient, renderer);
    assert.deepEqual(unfit, fits ? [] : ["fluff"]);
    await planFromPhone(terminal, [riceId, 1], [pickleId, 1]);
    const fluff = await pressNextUntil(
      terminal,
      await startBatchSession(terminal),
      () => stepOnScreen(terminal) === `${riceId} fluff`,
    );
    assert.equal(fluff.status, fits ? 200 : 500);
  }
});

test("three dishes waiting are all named", async () => {
  const terminal = freshTerminal();
  await planFromPhone(terminal, [riceId, 1], [curryId, 1], [pickleId, 1], [porkBowlId, 1]);
  let response = await startBatchSession(terminal);
  const waitingCount = async () =>
    (await textOnScreen(terminal)).match(/^Waiting.*$/m)?.[0].split(" · ").length ?? 0;
  while (answersInSession(response) && (await waitingCount()) < 3) {
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
  }
  assertMatchesGolden("batch-step-three-waiting", await frameOf(response));
});

test("no frame of a batch session changes between presses, however long after a wait has ended", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  await planFromPhone(terminal, [riceId, 1], [curryId, 1], [pickleId, 1]);
  let response = await startBatchSession(terminal);
  let framesWithWaits = 0;
  while (answersInSession(response)) {
    if (/^(After the wait|Waiting)/m.test(await textOnScreen(terminal, now))) framesWithWaits++;
    now = new Date(now.getTime() + 3 * hourMs);
    assert.equal(await frameHash(await terminal.post()), await frameHash(response));
    response = await terminal.post(
      nextPress(response.headers.get(terminalHeaders.frameId), "", now),
    );
  }
  assert.ok(framesWithWaits > 0);
});
