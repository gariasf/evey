import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import { encodePng } from "./png.ts";
import { type Bitmap, createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore, type Store } from "./store.ts";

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

function freshTerminal(clock: Clock = fixedClock) {
  const storePath = join(temporaryDirectory, `fresh-${freshStores.length}.sqlite`);
  const freshStore = openLiveOrFixtureStore(undefined, storePath);
  freshStores.push(freshStore);
  const apps = createApp(renderer, freshStore, clock);
  const token = withToken(freshStore.mintToken());
  const post = (body?: string, headers: Record<string, string> = {}) =>
    apps.terminal.request("/terminal", { method: "POST", headers: { ...token, ...headers }, body });
  const postFromPhone = (path: string, fields: Record<string, string> = {}) =>
    apps.backoffice.request(path, {
      method: "POST",
      headers: { Origin: "http://localhost" },
      body: new URLSearchParams(fields),
    });
  return { store: freshStore, storePath, post, postFromPhone, backoffice: apps.backoffice };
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
  assert.equal(response.headers.get(terminalHeaders.refreshKind), "full");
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
  test(`after planning ${recipe.id}, Next walks from home through session start and each step screen to put away`, async (context: TestContext) => {
    const terminal = freshTerminal();
    assert.equal(terminal.store.planRecipe(recipe.id, fixedNow), true);
    const expectedFrames = [
      `home-${recipe.id}`,
      `session-start-${recipe.id}`,
      ...recipe.source.steps.map((_, index) => `step-${recipe.id}-${index + 1}`),
      `put-away-${recipe.id}`,
    ];
    let body: string | undefined;
    for (const frameName of expectedFrames) {
      const response = await terminal.post(body);
      assert.equal(response.status, 200);
      const frame = Buffer.from(await response.arrayBuffer());
      await context.test(frameName, () => {
        const refreshKind = frameName.startsWith("step-") ? "partial" : "full";
        assert.equal(response.headers.get(terminalHeaders.refreshKind), refreshKind);
        assertMatchesGolden(frameName, frame);
      });
      body = nextPress(response.headers.get(terminalHeaders.frameId));
    }
    assert.equal(terminal.store.leftovers("2026-12-06").length, 1);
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

test("a session ended after midnight in the server's time zone dates its leftover that day, though it is still the day before in UTC", async () => {
  const halfPastMidnightInTokyo = new Date("2026-12-06T15:30:00Z");
  const terminal = freshTerminal(() => halfPastMidnightInTokyo);
  const zoneBefore = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  try {
    await openFirstStep(terminal, "fixture-chicken-vegetable-curry", halfPastMidnightInTokyo);
    await terminal.backoffice.request("/session/end", {
      method: "POST",
      headers: { Origin: "http://localhost" },
    });
    assert.deepEqual(
      terminal.store.leftovers("2026-12-07").map(({ cookedOn }) => cookedOn),
      ["2026-12-07"],
    );
  } finally {
    if (zoneBefore === undefined) delete process.env.TZ;
    else process.env.TZ = zoneBefore;
  }
});

test("each reply names the next wake: home's next change at midnight, at most 1 h ahead", async () => {
  const nextWakeSecondsAt = async (localTime: string) => {
    const terminal = freshTerminal(() => new Date(localTime));
    return (await terminal.post()).headers.get(terminalHeaders.nextWakeSeconds);
  };
  assert.equal(await nextWakeSecondsAt("2026-12-06T12:00:00"), "3600");
  assert.equal(await nextWakeSecondsAt("2026-12-06T23:00:00"), "3600");
  assert.equal(await nextWakeSecondsAt("2026-12-06T23:40:00"), "1200");
  assert.equal(await nextWakeSecondsAt("2026-12-06T23:59:59.500"), "1");
  assert.equal(await nextWakeSecondsAt("2026-12-07T00:00:00"), "3600");
});

test("each reply says how long a press keeps the terminal awake: 30 s, and 10 min in a session", async () => {
  const terminal = freshTerminal();
  const home = await terminal.post();
  assert.equal(home.headers.get(terminalHeaders.stayAwakeSeconds), "30");
  const firstStep = await openFirstStep(terminal, "fixture-plain-rice");
  assert.equal(firstStep.headers.get(terminalHeaders.stayAwakeSeconds), "600");
});

test("put away gives way to home, which lists the leftover until the day after its eat-by date", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  assert.equal(terminal.store.planRecipe("fixture-chicken-vegetable-curry", fixedNow), true);
  const curry = terminal.store.recipe("fixture-chicken-vegetable-curry");
  let response = await terminal.post();
  for (let pressCount = 0; pressCount < (curry?.source.steps.length ?? 0) + 2; pressCount++) {
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
  }
  assertMatchesGolden("put-away-fixture-chicken-vegetable-curry", await frameOf(response));
  assertMatchesGolden("home-leftover", await frameOf(await terminal.post()));
  now = new Date("2026-12-10T18:30:00Z");
  assertMatchesGolden("home-eat-today", await frameOf(await terminal.post()));
  now = new Date("2026-12-11T18:30:00Z");
  assertMatchesGolden("home-empty", await frameOf(await terminal.post()));
  assert.equal(terminal.store.endedLeftovers()[0]?.ended?.reason, "aged out");
});

const hourMs = 60 * 60 * 1000;

test("a session with no press for 12 h ages out: the next frame is home, listing its leftover as cooked on the day of the last press", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  await openFirstStep(terminal, "fixture-chicken-vegetable-curry");
  now = new Date(fixedNow.getTime() + 12 * hourMs - 60_000);
  assertMatchesGolden(
    "step-fixture-chicken-vegetable-curry-1",
    await frameOf(await terminal.post()),
  );
  now = new Date(fixedNow.getTime() + 12 * hourMs);
  assertMatchesGolden("home-leftover", await frameOf(await terminal.post()));
});

test("a running walk-away timer keeps the session open past 12 h; it ages out 12 h after the timer ends", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const rice = terminal.store.recipe("fixture-plain-rice");
  assert.ok(rice);
  const overnight = {
    ...rice,
    id: "fixture-overnight-rice",
    source: {
      ...rice.source,
      steps: rice.source.steps.map((step) =>
        step.id === "cook"
          ? { ...step, timer: { minutes: 13 * 60, attention: "walk-away" as const } }
          : step,
      ),
    },
  };
  assert.deepEqual(terminal.store.importRecipe(overnight), []);
  assert.equal(terminal.store.planRecipe(overnight.id, fixedNow), true);
  let response = await terminal.post();
  for (let pressCount = 0; pressCount < 4; pressCount++) {
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
  }
  const cookStepShown = terminal.store.shownByFrame(
    response.headers.get(terminalHeaders.frameId) ?? "",
  );
  assert.equal(cookStepShown?.stepId, "cook");
  await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
  const refreshKindAfter = async (elapsedMs: number) => {
    now = new Date(fixedNow.getTime() + elapsedMs);
    return (await terminal.post()).headers.get(terminalHeaders.refreshKind);
  };
  assert.equal(await refreshKindAfter(12 * hourMs + 60_000), "partial", "timer still running");
  assert.equal(await refreshKindAfter(25 * hourMs - 60_000), "partial", "timer ended 11 h 59 ago");
  assert.equal(await refreshKindAfter(25 * hourMs), "full");
  assert.deepEqual(
    terminal.store.leftovers("2026-12-07").map(({ recipeId, cookedOn }) => [recipeId, cookedOn]),
    [[overnight.id, "2026-12-07"]],
  );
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

test("End session on the plan page makes the leftover and logs it; the terminal's next frame is home", async () => {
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
  assertMatchesGolden("home-leftover", await frameOf(await terminal.post()));
  await endSession("http://localhost");
  assert.equal(terminal.store.leftovers("2026-12-06").length, 1);
  assert.deepEqual(
    terminal.store.inputsSince(new Date(0)).map(({ kind }) => kind),
    ["recipe planned", "recipe planned", "session ended from the phone"],
  );
});

const planRice = { recipe: "fixture-plain-rice", multiplier: "1" };
const removeCurry = { recipe: "fixture-chicken-vegetable-curry" };

test("a recipe added mid-session leaves the session as it was; removing the recipe being cooked the morning after ends its session with a leftover cooked on the day of the last press", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const firstStep = await openFirstStep(terminal, "fixture-chicken-vegetable-curry");
  const secondStep = await terminal.post(nextPress(firstStep.headers.get(terminalHeaders.frameId)));
  const secondStepFrame = await frameOf(secondStep);
  assert.equal((await terminal.postFromPhone("/plan", planRice)).status, 303);
  assert.deepEqual(await frameOf(await terminal.post()), secondStepFrame);
  now = new Date(fixedNow.getTime() + 11 * hourMs);
  assert.equal((await terminal.postFromPhone("/plan/remove", removeCurry)).status, 303);
  assertMatchesGolden("home-fixture-plain-rice-leftover", await frameOf(await terminal.post()));
  assert.deepEqual(
    terminal.store
      .leftovers("2026-12-06")
      .map(({ recipeId, cookedOn, eatBy }) => ({ recipeId, cookedOn, eatBy })),
    [{ recipeId: "fixture-chicken-vegetable-curry", cookedOn: "2026-12-06", eatBy: "2026-12-10" }],
  );
  assert.deepEqual(
    terminal.store.inputsSince(new Date(0)).map(({ kind }) => kind),
    ["recipe planned", "recipe planned", "recipe removed"],
  );
  const sessionStart = await terminal.post(
    nextPress((await terminal.post()).headers.get(terminalHeaders.frameId)),
  );
  assertMatchesGolden("session-start-fixture-plain-rice", await frameOf(sessionStart));
});

test("removing the recipe being cooked with no step done drops the session and makes no leftover", async () => {
  const terminal = freshTerminal();
  await openFirstStep(terminal, "fixture-chicken-vegetable-curry");
  await terminal.postFromPhone("/plan", planRice);
  assert.equal((await terminal.postFromPhone("/plan/remove", removeCurry)).status, 303);
  assertMatchesGolden("home-fixture-plain-rice", await frameOf(await terminal.post()));
  assert.deepEqual(terminal.store.leftovers("2026-12-06"), []);
});

test("a session saved before sessions carried an idle time ages out 12 h after it is first read", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  await openFirstStep(terminal, "fixture-chicken-vegetable-curry");
  execFileSync("sqlite3", [terminal.storePath, "UPDATE session SET idle_from = NULL"]);
  const refreshKindAfter = async (elapsedMs: number) => {
    now = new Date(fixedNow.getTime() + elapsedMs);
    return (await terminal.post()).headers.get(terminalHeaders.refreshKind);
  };
  assert.equal(await refreshKindAfter(13 * hourMs), "partial", "first read");
  assert.equal(await refreshKindAfter(25 * hourMs - 60_000), "partial");
  assert.equal(await refreshKindAfter(25 * hourMs), "full");
  assert.deepEqual(
    terminal.store.leftovers("2026-12-07").map(({ cookedOn }) => cookedOn),
    ["2026-12-07"],
  );
});

test("Remove or End session arriving 12 h after the last press finds the session aged out, its leftover dated to that press", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const leftoversOn = (today: string) =>
    terminal.store.leftovers(today).map(({ recipeId, cookedOn }) => [recipeId, cookedOn]);
  await openFirstStep(terminal, "fixture-chicken-vegetable-curry");
  now = new Date(fixedNow.getTime() + 12 * hourMs);
  await terminal.postFromPhone("/plan/remove", removeCurry);
  assert.deepEqual(leftoversOn("2026-12-07"), [["fixture-chicken-vegetable-curry", "2026-12-06"]]);
  assert.deepEqual(terminal.store.plan(now), []);
  await openFirstStep(terminal, "fixture-plain-rice", now);
  now = new Date(fixedNow.getTime() + 36 * hourMs);
  await terminal.postFromPhone("/session/end");
  assert.deepEqual(leftoversOn("2026-12-08"), [
    ["fixture-plain-rice", "2026-12-07"],
    ["fixture-chicken-vegetable-curry", "2026-12-06"],
  ]);
});

test("a replayed Next on home or on the last step gets session start or put away back", async () => {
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
  assertMatchesGolden("put-away-fixture-plain-rice", await frameOf(await terminal.post(lastPress)));
  assert.equal(terminal.store.leftovers("2026-12-06").length, 1);
});

test("a wake keeps session start on screen, and put away gives way to home", async () => {
  const terminal = freshTerminal();
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  const home = await terminal.post();
  await terminal.post(nextPress(home.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("session-start-fixture-plain-rice", await frameOf(await terminal.post()));
  terminal.store.saveSession({
    recipeId: "fixture-plain-rice",
    stepsDone: [],
    roundsDone: 0,
    idleFrom: fixedNow,
  });
  terminal.store.saveOpened({
    screen: "put away",
    leftover: terminal.store.endSession(fixedNow) ?? assert.fail("no leftover"),
  });
  assertMatchesGolden("home-rice-leftover", await frameOf(await terminal.post()));
});

test("home lists the leftovers soonest eat-by first under the plan, and +N more past what fits", async () => {
  const terminal = freshTerminal();
  const recipeIds = [
    "fixture-chicken-cabbage-pancake",
    "fixture-chicken-vegetable-curry",
    "fixture-ginger-pork-bowl",
    "fixture-plain-rice",
  ];
  for (let count = 0; count < 12; count++) {
    const recipeId = recipeIds[count % recipeIds.length];
    assert.equal(terminal.store.planRecipe(recipeId, fixedNow), true);
    terminal.store.saveSession({ recipeId, stepsDone: [], roundsDone: 0, idleFrom: fixedNow });
    terminal.store.endSession(fixedNow);
  }
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow, 2), true);
  assertMatchesGolden("home-overflow", await frameOf(await terminal.post()));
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

async function walkToPutAway(terminal: ReturnType<typeof freshTerminal>, stepCount: number) {
  let response = await terminal.post();
  const frames: Response[] = [];
  for (let pressCount = 0; pressCount < stepCount + 2; pressCount++) {
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
    frames.push(response);
  }
  return { sessionStart: frames[0], lastStep: frames[stepCount], putAway: frames[stepCount + 1] };
}

const planOnPhone = async (terminal: ReturnType<typeof freshTerminal>) =>
  [
    ...(await (await terminal.backoffice.request("/week")).text()).matchAll(
      /<li class="planned">.*?<span class="name">(.*?)<\/span>[\s\S]*?<output>×(\d)</g,
    ),
  ].map(([, name, multiplier]) => `${name} ×${multiplier}`);

test("with three recipes planned, Next with nothing highlighted opens the first's session start; its last Next makes its leftover and removes that recipe only, and home then lists the two left", async () => {
  const terminal = freshTerminal();
  const curryId = "fixture-chicken-vegetable-curry";
  assert.equal(terminal.store.planRecipe(curryId, fixedNow), true);
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow, 2), true);
  const { sessionStart, putAway } = await walkToPutAway(terminal, 6);
  assertMatchesGolden(`session-start-${curryId}`, await frameOf(sessionStart));
  assertMatchesGolden(`put-away-${curryId}`, await frameOf(putAway));
  assert.deepEqual(await planOnPhone(terminal), ["Plain rice ×1", "Ginger pork rice bowl ×2"]);
  const nextHome = await terminal.post();
  assertMatchesGolden("home-two-planned", await frameOf(nextHome.clone()));
  const nextSessionStart = await terminal.post(
    nextPress(nextHome.headers.get(terminalHeaders.frameId)),
  );
  assertMatchesGolden("session-start-fixture-plain-rice", await frameOf(nextSessionStart));
});

test("a long Move on put away reopens the session and puts the recipe back in its place at its multiplier", async () => {
  const terminal = freshTerminal();
  const minuteBefore = new Date(fixedNow.getTime() - 60_000);
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", minuteBefore, 2), true);
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  const { lastStep, putAway } = await walkToPutAway(terminal, 4);
  const lastStepFrame = await frameOf(lastStep);
  assert.deepEqual(await planOnPhone(terminal), ["Plain rice ×1"]);
  const reopened = await terminal.post(undoPress(putAway.headers.get(terminalHeaders.frameId)));
  assert.deepEqual(await frameOf(reopened), lastStepFrame);
  assert.deepEqual(await planOnPhone(terminal), ["Ginger pork rice bowl ×2", "Plain rice ×1"]);
  assert.deepEqual(terminal.store.leftovers("2026-12-06"), []);
});

test("a long Move puts the cooked recipe back ahead of one planned after its last Next", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  const { putAway } = await walkToPutAway(terminal, 4);
  now = new Date(fixedNow.getTime() + 60_000);
  await terminal.postFromPhone("/plan", { recipe: "fixture-ginger-pork-bowl", multiplier: "1" });
  await terminal.post(undoPress(putAway.headers.get(terminalHeaders.frameId)));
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
  assert.equal(response.headers.get(terminalHeaders.refreshKind), "full");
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
  assert.equal(response.headers.get(terminalHeaders.refreshKind), "full");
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

function cookedOnSunday(terminal: ReturnType<typeof freshTerminal>, recipeId: string) {
  assert.equal(terminal.store.planRecipe(recipeId, fixedNow), true);
  terminal.store.saveSession({ recipeId, stepsDone: [], roundsDone: 0, idleFrom: fixedNow });
  return terminal.store.endSession(fixedNow) ?? assert.fail("no leftover");
}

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

test("home lists each leftover row as a Move stop rectangle; a step frame with no gloss sends no stops", async () => {
  const terminal = freshTerminal();
  cookedOnSunday(terminal, "fixture-chicken-vegetable-curry");
  cookedOnSunday(terminal, "fixture-plain-rice");
  const home = await terminal.post();
  assert.equal(home.headers.get(terminalHeaders.moveStops), "24,121,752,33 24,154,752,34");
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  const sessionStart = await terminal.post(
    nextPress((await terminal.post()).headers.get(terminalHeaders.frameId)),
  );
  assert.equal(sessionStart.headers.get(terminalHeaders.moveStops), null);
  const step = await terminal.post(nextPress(sessionStart.headers.get(terminalHeaders.frameId)));
  assert.equal(step.headers.get(terminalHeaders.refreshKind), "partial");
  assert.equal(step.headers.get(terminalHeaders.moveStops), null);
});

test("a picked leftover opens its detail; froze some, thawed and finished change home on a fixed clock", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  cookedOnSunday(terminal, "fixture-chicken-vegetable-curry");
  let response = await pressStop(terminal, await terminal.post(), 0);
  assertMatchesGolden("leftover-detail-fridge", await frameOf(response));
  assert.equal(response.headers.get(terminalHeaders.moveStops)?.split(" ").length, 3);
  response = await pressStop(terminal, response, 2);
  assertMatchesGolden("home-frozen", await frameOf(response));
  now = new Date("2026-12-14T18:30:00Z");
  response = await pressStop(terminal, await terminal.post(), 0, now);
  assertMatchesGolden("leftover-detail-freezer", await frameOf(response));
  response = await pressStop(terminal, response, 0, now);
  assertMatchesGolden("home-thawed", await frameOf(response));
  response = await pressStop(terminal, await pressStop(terminal, response, 0, now), 0, now);
  assertMatchesGolden("home-empty", await frameOf(response));
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned", "froze some", "thawed", "finished"],
  );
});

test("froze all on a fridge leftover's detail moves it: home lists it frozen that day only, and the same press sent twice moves it once", async () => {
  const terminal = freshTerminal();
  cookedOnSunday(terminal, "fixture-chicken-vegetable-curry");
  const detail = await pressStop(terminal, await terminal.post(), 0);
  const frozeAllPress = nextPress(detail.headers.get(terminalHeaders.frameId), "1");
  await terminal.post(frozeAllPress);
  assertMatchesGolden("home-frozen-all", await frameOf(await terminal.post(frozeAllPress)));
  assert.deepEqual(
    terminal.store
      .leftovers("2026-12-06")
      .map(({ cookedOn, frozenOn }) => ({ cookedOn, frozenOn })),
    [{ cookedOn: "2026-12-06", frozenOn: "2026-12-06" }],
  );
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned", "froze all"],
  );
});

test("Next with nothing picked on a leftover's detail goes home and changes nothing", async () => {
  const terminal = freshTerminal();
  const leftover = cookedOnSunday(terminal, "fixture-plain-rice");
  const detail = await pressStop(terminal, await terminal.post(), 0);
  const home = await terminal.post(nextPress(detail.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("home-rice-leftover", await frameOf(home));
  assert.deepEqual(terminal.store.leftovers("2026-12-06"), [leftover]);
});

test("Next with nothing picked on a leftover's detail goes home with a plan set, and opens no session start", async () => {
  const terminal = freshTerminal();
  cookedOnSunday(terminal, "fixture-plain-rice");
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow), true);
  const home = await terminal.post();
  const detail = await pressStop(terminal, home, 1);
  const response = await terminal.post(nextPress(detail.headers.get(terminalHeaders.frameId)));
  assert.deepEqual(await frameOf(response), await frameOf(home));
});

test("froze some on put away adds a freezer leftover, and the same press sent twice adds one", async () => {
  const terminal = freshTerminal();
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  let response = await terminal.post();
  for (let pressCount = 0; pressCount < 6; pressCount++) {
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
  }
  assertMatchesGolden("put-away-fixture-plain-rice", await frameOf(response));
  assert.equal(response.headers.get(terminalHeaders.moveStops)?.split(" ").length, 2);
  const frozeSomePress = nextPress(response.headers.get(terminalHeaders.frameId), "1");
  await terminal.post(frozeSomePress);
  assertMatchesGolden("home-rice-frozen", await frameOf(await terminal.post(frozeSomePress)));
  assert.deepEqual(
    terminal.store.leftovers("2026-12-06").map((leftover) => leftover.frozenOn),
    [undefined, "2026-12-06"],
  );
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned", "froze some"],
  );
});

test("froze all on put away leaves the session's leftover in the freezer only", async () => {
  const terminal = freshTerminal();
  const lastStep = await openStep(terminal, "fixture-plain-rice", 4);
  const putAway = await terminal.post(nextPress(lastStep.headers.get(terminalHeaders.frameId)));
  await pressStop(terminal, putAway, 0);
  assert.deepEqual(
    terminal.store.leftovers("2026-12-06").map((leftover) => leftover.frozenOn),
    ["2026-12-06"],
  );
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned", "froze all"],
  );
});

test("a stop past the frame's last, or a leftover ended meanwhile, changes nothing", async () => {
  const terminal = freshTerminal();
  const leftover = cookedOnSunday(terminal, "fixture-plain-rice");
  const home = await terminal.post();
  assertMatchesGolden("home-rice-leftover", await frameOf(await pressStop(terminal, home, 1)));
  const detail = await pressStop(terminal, home, 0);
  terminal.store.pressLeftover(leftover.id, "finished", fixedNow);
  assertMatchesGolden("home-empty", await frameOf(await pressStop(terminal, detail, 1)));
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned", "finished"],
  );
});

test("home's Move stops are each planned recipe in the order planned, then each leftover; Next on a recipe's stop opens that recipe's session start, and Next there starts its session at its multiplier", async () => {
  const terminal = freshTerminal();
  cookedOnSunday(terminal, "fixture-plain-rice");
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow), true);
  assert.equal(terminal.store.planRecipe("fixture-chicken-vegetable-curry", fixedNow, 2), true);
  const home = await terminal.post();
  assert.equal(
    home.headers.get(terminalHeaders.moveStops),
    "24,46,752,76 24,125,752,34 24,215,752,33",
  );
  assertMatchesGolden(
    "session-start-fixture-ginger-pork-bowl",
    await frameOf(await pressStop(terminal, home, 0)),
  );
  const sessionStart = await pressStop(terminal, home, 1);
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
  const response = await pressStop(terminal, home, 1);
  assertMatchesGolden("home-fixture-plain-rice", await frameOf(response));
  assert.equal(terminal.store.session(fixedNow), undefined);
});

test("a leftover's detail opens from its stop, after the planned recipes' stops", async () => {
  const terminal = freshTerminal();
  cookedOnSunday(terminal, "fixture-chicken-vegetable-curry");
  assert.equal(terminal.store.planRecipe("fixture-plain-rice", fixedNow), true);
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow), true);
  const detail = await pressStop(terminal, await terminal.post(), 2);
  assertMatchesGolden("leftover-detail-fridge", await frameOf(detail));
});

test("home lists four planned recipes as the first large and three rows, and six as the same four and +2 more, with the leftovers in the room left", async () => {
  const terminal = freshTerminal();
  cookedOnSunday(terminal, "fixture-chicken-vegetable-curry");
  cookedOnSunday(terminal, "fixture-plain-rice");
  cookedOnSunday(terminal, "fixture-chicken-cabbage-pancake");
  const plan = (recipeId: string, multiplier = 1) =>
    assert.equal(terminal.store.planRecipe(recipeId, fixedNow, multiplier), true);
  plan("fixture-ginger-pork-bowl");
  plan("fixture-chicken-cabbage-pancake", 2);
  plan("fixture-plain-rice");
  plan("fixture-chicken-vegetable-curry", 3);
  const fourPlanned = await terminal.post();
  assert.equal(fourPlanned.headers.get(terminalHeaders.moveStops)?.split(" ").length, 7);
  assertMatchesGolden("home-four-planned", await frameOf(fourPlanned));
  plan("fixture-miso-soup");
  plan("fixture-cucumber-pickle", 2);
  const sixPlanned = await terminal.post();
  assert.equal(sixPlanned.headers.get(terminalHeaders.moveStops)?.split(" ").length, 7);
  assertMatchesGolden("home-six-planned", await frameOf(sixPlanned));
});

test("leftovers added by hand on the phone, from a recipe and as free text, show on home", async () => {
  const terminal = freshTerminal();
  const additions: Record<string, string>[] = [
    { recipe: "fixture-ginger-pork-bowl" },
    { dish: "Extra tare" },
  ];
  for (const fields of additions) {
    const response = await terminal.backoffice.request("/leftovers", {
      method: "POST",
      headers: { Origin: "http://localhost" },
      body: new URLSearchParams(fields),
    });
    assert.equal(response.status, 303);
  }
  assertMatchesGolden("home-added-by-hand", await frameOf(await terminal.post()));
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

test("Grid on a leftover's detail answers home and changes nothing", async () => {
  const terminal = freshTerminal();
  const leftover = cookedOnSunday(terminal, "fixture-plain-rice");
  const detail = await pressStop(terminal, await terminal.post(), 0);
  const home = await terminal.post(gridPress(detail.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("home-rice-leftover", await frameOf(home));
  assert.deepEqual(terminal.store.leftovers("2026-12-06"), [leftover]);
});

test("a Grid press counts as a press: the session ages out 12 h after it, not after the last Next", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const step = await openFirstStep(terminal, "fixture-chicken-vegetable-curry");
  now = new Date(fixedNow.getTime() + 11 * hourMs);
  await terminal.post(gridPress(step.headers.get(terminalHeaders.frameId), now));
  const refreshKindAfter = async (elapsedMs: number) => {
    now = new Date(fixedNow.getTime() + elapsedMs);
    return (await terminal.post()).headers.get(terminalHeaders.refreshKind);
  };
  assert.equal(await refreshKindAfter(23 * hourMs - 60_000), "partial");
  assert.equal(await refreshKindAfter(23 * hourMs), "full");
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

const stopCount = (response: Response) =>
  response.headers.get(terminalHeaders.moveStops)?.split(" ").length;

test("a step frame lists each gloss as a Move stop; Next on a highlighted how-to answers the same step without it, and Next with none highlighted still marks the step done", async () => {
  const terminal = freshTerminal();
  const step = await openStep(terminal, "fixture-chicken-cabbage-pancake", 5);
  assertMatchesGolden("step-fixture-chicken-cabbage-pancake-5", await frameOf(step));
  assert.equal(stopCount(step), 4);
  const marked = await pressStop(terminal, step, 2);
  assert.equal(marked.headers.get(terminalHeaders.refreshKind), "partial");
  assertMatchesGolden(
    "step-fixture-chicken-cabbage-pancake-5-mayonnaise-known",
    await frameOf(marked),
  );
  assert.equal(stopCount(marked), 3);
  const putAway = await terminal.post(nextPress(marked.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("put-away-fixture-chicken-cabbage-pancake", await frameOf(putAway));
});

test("a local word that would wrap moves to the next line whole, so its Move stop covers the word alone", async () => {
  const terminal = freshTerminal();
  const step = await openStep(terminal, "fixture-chicken-cabbage-pancake", 5);
  const localWordStop = step.headers.get(terminalHeaders.moveStops)?.split(" ")[3];
  assert.equal(localWordStop, "443,264,132,25", "the last ingredient line's local word");
});

test("a word marked known on one recipe's step shows no gloss in another recipe, and the mark logs one input", async () => {
  const terminal = freshTerminal();
  const step = await openFirstStep(terminal, "fixture-ginger-pork-bowl");
  assertMatchesGolden("step-fixture-ginger-pork-bowl-1", await frameOf(step));
  const marked = await pressStop(terminal, step, 0);
  assertMatchesGolden("step-fixture-ginger-pork-bowl-1-grate-known", await frameOf(marked));
  assert.equal(marked.headers.get(terminalHeaders.moveStops), null);
  await pressStop(terminal, step, 0);
  terminal.store.removeFromPlan("fixture-ginger-pork-bowl", fixedNow);
  const curryStep = await openStep(terminal, "fixture-chicken-vegetable-curry", 2);
  assertMatchesGolden(
    "step-fixture-chicken-vegetable-curry-2-grate-known",
    await frameOf(curryStep),
  );
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned", "word marked known", "recipe removed", "recipe planned"],
  );
});

test("marking a word known counts as a press: the session ages out 12 h after it", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const step = await openFirstStep(terminal, "fixture-ginger-pork-bowl");
  now = new Date(fixedNow.getTime() + 11 * hourMs);
  await pressStop(terminal, step, 0, now);
  const refreshKindAfter = async (elapsedMs: number) => {
    now = new Date(fixedNow.getTime() + elapsedMs);
    return (await terminal.post()).headers.get(terminalHeaders.refreshKind);
  };
  assert.equal(await refreshKindAfter(23 * hourMs - 60_000), "partial");
  assert.equal(await refreshKindAfter(23 * hourMs), "full");
});

const fixedUnixSeconds = 1796581800;

test("Next on a walk-away step answers the next step with the timer's slots, ending 20 min after the press's own time", async () => {
  const terminal = freshTerminal();
  const simmer = await openStep(terminal, "fixture-chicken-vegetable-curry", 4);
  assert.equal(simmer.headers.get(terminalHeaders.nextStartsTimerSeconds), "1200");
  assert.equal(simmer.headers.get(terminalHeaders.timerSlots), null);
  const pressedAt = new Date((fixedUnixSeconds - 90) * 1000);
  const season = await terminal.post(
    nextPress(simmer.headers.get(terminalHeaders.frameId), "", pressedAt),
  );
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-5", await frameOf(season));
  assert.equal(season.headers.get(terminalHeaders.nextStartsTimerSeconds), null);
  assert.equal(season.headers.get(terminalHeaders.timerSlots), "711,45,73,24,1796582910");
  const finish = await terminal.post(nextPress(season.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-6", await frameOf(finish));
  assert.equal(finish.headers.get(terminalHeaders.timerSlots), null, "its result was used early");
});

const colonGlyph = 10;
const unitGlyph = 19;

function withReading(
  frame: Buffer,
  slot: string,
  strip: Buffer,
  glyphs: string,
  reading: number[],
) {
  const panel = PNG.sync.read(frame);
  const stripImage = PNG.sync.read(strip);
  const [slotX, slotY, slotWidth, slotHeight] = slot.split(",").map(Number);
  const glyphRectangles = glyphs.split(" ").map((rectangle) => rectangle.split(",").map(Number));
  const paint = (x: number, y: number, black: boolean) => {
    const pixel = (y * panel.width + x) * 4;
    panel.data.fill(black ? 0 : 255, pixel, pixel + 3);
  };
  for (let y = slotY; y < slotY + slotHeight; y++) {
    for (let x = slotX; x < slotX + slotWidth; x++) paint(x, y, false);
  }
  let left = slotX + slotWidth;
  for (const glyphIndex of reading.toReversed()) {
    const [glyphX, glyphY, glyphWidth, glyphHeight] = glyphRectangles[glyphIndex];
    left -= glyphWidth;
    for (let row = 0; row < glyphHeight; row++) {
      for (let column = 0; column < glyphWidth; column++) {
        const stripPixel = ((glyphY + row) * stripImage.width + glyphX + column) * 4;
        paint(left + column, slotY + row, stripImage.data[stripPixel] === 0);
      }
    }
  }
  assert.ok(left >= slotX, `the reading is ${slotX - left} px wider than its slot`);
  const bits = new Uint8Array((panel.width * panel.height) / 8);
  for (let pixel = 0; pixel < panel.width * panel.height; pixel++) {
    if (panel.data[pixel * 4] === 255) bits[pixel >> 3] |= 0x80 >> (pixel & 7);
  }
  return encodePng({ width: panel.width, height: panel.height, bits });
}

test("a timer's slot holds both of the terminal's readings: minutes and their unit awake, the end time in the server's time zone asleep", async () => {
  const terminal = freshTerminal();
  const simmer = await openStep(terminal, "fixture-chicken-vegetable-curry", 4);
  const season = await terminal.post(
    nextPress(
      simmer.headers.get(terminalHeaders.frameId),
      "",
      new Date((fixedUnixSeconds - 90) * 1000),
    ),
  );
  const frame = await frameOf(season);
  const slot = season.headers.get(terminalHeaders.timerSlots) ?? "";
  const endsAtUnixSeconds = Number(slot.split(",")[4]);
  const strip = await fetch(
    `http://localhost:${port}/terminal/glyph-strip/${season.headers.get(terminalHeaders.glyphStrip)}`,
    { headers: withToken(store.mintToken()) },
  );
  const stripFrame = await frameOf(strip);
  const glyphs = strip.headers.get(terminalHeaders.glyphs) ?? "";
  const glyphOf = (character: string) => (character === ":" ? colonGlyph : Number(character));
  const minutesLeft = String(Math.ceil((endsAtUnixSeconds - fixedUnixSeconds) / 60));
  assert.equal(minutesLeft, "19");
  const awake = [...minutesLeft].map(glyphOf).concat(unitGlyph);
  assertMatchesGolden(
    "step-fixture-chicken-vegetable-curry-5-awake",
    withReading(frame, slot, stripFrame, glyphs, awake),
  );
  const offsetSeconds = Number(season.headers.get(terminalHeaders.utcOffsetMinutes)) * 60;
  const endTime = new Date((endsAtUnixSeconds + offsetSeconds) * 1000).toISOString().slice(11, 16);
  assertMatchesGolden(
    "step-fixture-chicken-vegetable-curry-5-asleep",
    withReading(frame, slot, stripFrame, glyphs, [...endTime].map(glyphOf)),
  );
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

test("the first frame after a timer's end shows timer done with the done-cue; a press on a frame drawn before it leaves the banner, and the next press on it clears it", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const simmer = await openStep(terminal, "fixture-chicken-vegetable-curry", 4);
  const season = await terminal.post(nextPress(simmer.headers.get(terminalHeaders.frameId)));
  const seasonFrame = await frameOf(season);
  now = new Date((fixedUnixSeconds + 1199) * 1000);
  assert.deepEqual(await frameOf(await terminal.post()), seasonFrame, "still running");
  now = new Date((fixedUnixSeconds + 1200) * 1000);
  const timerDone = await terminal.post();
  const timerDoneFrame = await frameOf(timerDone);
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-5-timer-done", timerDoneFrame);
  assert.equal(stopCount(timerDone), 1, "the done-cue's local word");
  assert.equal(timerDone.headers.get(terminalHeaders.timerSlots), null);
  const afterStalePress = await terminal.post(
    gridPress(season.headers.get(terminalHeaders.frameId), now),
  );
  assert.deepEqual(await frameOf(afterStalePress), timerDoneFrame);
  const finish = await terminal.post(
    nextPress(afterStalePress.headers.get(terminalHeaders.frameId), "", now),
  );
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-6", await frameOf(finish));
});

test("timer done for a step with no done-cue shows the step's own text", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const cook = await openStep(terminal, "fixture-plain-rice", 3);
  await terminal.post(nextPress(cook.headers.get(terminalHeaders.frameId)));
  now = new Date((fixedUnixSeconds + 2400) * 1000);
  assertMatchesGolden("step-fixture-plain-rice-4-timer-done", await frameOf(await terminal.post()));
});

test("the grid names the timer Next starts and shows the timer strip with its slot", async () => {
  const terminal = freshTerminal();
  const simmer = await openStep(terminal, "fixture-chicken-vegetable-curry", 4);
  const simmerGrid = await terminal.post(gridPress(simmer.headers.get(terminalHeaders.frameId)));
  assert.equal(simmerGrid.headers.get(terminalHeaders.nextStartsTimerSeconds), "1200");
  const season = await terminal.post(nextPress(simmerGrid.headers.get(terminalHeaders.frameId)));
  const seasonGrid = await terminal.post(gridPress(season.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("grid-fixture-chicken-vegetable-curry-5-timer", await frameOf(seasonGrid));
  assert.match(
    seasonGrid.headers.get(terminalHeaders.timerSlots) ?? "",
    /^\d+,\d+,\d+,\d+,1796583000$/,
  );
});

test("each round of a walk-away step starts its full timer, a press time ahead of the server's clock counts from arrival, and the last step names no timer", async () => {
  const terminal = freshTerminal();
  const rice = terminal.store.recipe("fixture-plain-rice");
  assert.ok(rice);
  const walkAway = { minutes: 5, attention: "walk-away" as const };
  const twoRounds = {
    ...rice,
    id: "fixture-two-round-rice",
    source: {
      ...rice.source,
      steps: rice.source.steps.map((step) => ({
        ...step,
        ...(step.id === "cook" && { roundCapacity: 1 }),
        ...(step.id === "fluff" && { timer: walkAway }),
      })),
    },
  };
  assert.deepEqual(terminal.store.importRecipe(twoRounds), []);
  assert.equal(terminal.store.planRecipe(twoRounds.id, fixedNow, 2), true);
  let response = await terminal.post();
  for (let pressCount = 0; pressCount < 4; pressCount++) {
    response = await terminal.post(nextPress(response.headers.get(terminalHeaders.frameId)));
  }
  assert.equal(response.headers.get(terminalHeaders.nextStartsTimerSeconds), "2400");
  response = await terminal.post(
    nextPress(
      response.headers.get(terminalHeaders.frameId),
      "",
      new Date((fixedUnixSeconds - 60) * 1000),
    ),
  );
  assertMatchesGolden("step-fixture-two-round-rice-3-round-2", await frameOf(response));
  response = await terminal.post(
    nextPress(
      response.headers.get(terminalHeaders.frameId),
      "",
      new Date((fixedUnixSeconds + 60) * 1000),
    ),
  );
  const slotEnds = response.headers
    .get(terminalHeaders.timerSlots)
    ?.split(" ")
    .map((slot) => slot.split(",")[4]);
  assert.deepEqual(slotEnds, ["1796584140", "1796584200"]);
  assert.equal(response.headers.get(terminalHeaders.nextStartsTimerSeconds), null);
});

const undo = (terminal: ReturnType<typeof freshTerminal>, response: Response) =>
  terminal.post(undoPress(response.headers.get(terminalHeaders.frameId)));

test("undo after a walk-away step's done answers the step again, with its timer gone from the headers", async () => {
  const terminal = freshTerminal();
  const simmer = await openStep(terminal, "fixture-chicken-vegetable-curry", 4);
  const season = await terminal.post(nextPress(simmer.headers.get(terminalHeaders.frameId)));
  assert.notEqual(season.headers.get(terminalHeaders.timerSlots), null);
  const undone = await undo(terminal, season);
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-4", await frameOf(undone));
  assert.equal(undone.headers.get(terminalHeaders.timerSlots), null);
  assert.equal(undone.headers.get(terminalHeaders.nextStartsTimerSeconds), "1200");
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned", "undo"],
  );
});

test("undo after a word marked known answers the step with its gloss again", async () => {
  const terminal = freshTerminal();
  const step = await openFirstStep(terminal, "fixture-ginger-pork-bowl");
  const marked = await pressStop(terminal, step, 0);
  assert.equal(marked.headers.get(terminalHeaders.moveStops), null);
  const undone = await undo(terminal, marked);
  assertMatchesGolden("step-fixture-ginger-pork-bowl-1", await frameOf(undone));
  assert.equal(stopCount(undone), 1);
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned", "word marked known", "undo"],
  );
});

test("undo reverses froze all, froze some, thawed and finished: each answers home as it was before the press", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  cookedOnSunday(terminal, "fixture-chicken-vegetable-curry");
  const fridgeHome = await terminal.post();
  const fridgeHomeFrame = await frameOf(fridgeHome);
  const frozenAll = await pressStop(terminal, await pressStop(terminal, fridgeHome, 0), 1);
  assertMatchesGolden("home-frozen-all", await frameOf(frozenAll));
  assert.deepEqual(await frameOf(await undo(terminal, frozenAll)), fridgeHomeFrame);
  const frozen = await pressStop(terminal, await pressStop(terminal, fridgeHome, 0), 2);
  assertMatchesGolden("home-frozen", await frameOf(frozen));
  assert.deepEqual(await frameOf(await undo(terminal, frozen)), fridgeHomeFrame);
  await pressStop(terminal, await pressStop(terminal, fridgeHome, 0), 2);
  now = new Date("2026-12-14T18:30:00Z");
  const freezerHome = await terminal.post();
  const freezerHomeFrame = await frameOf(freezerHome);
  const thaw = async () =>
    pressStop(terminal, await pressStop(terminal, freezerHome, 0, now), 0, now);
  const thawed = await thaw();
  assertMatchesGolden("home-thawed", await frameOf(thawed));
  assert.deepEqual(await frameOf(await undo(terminal, thawed)), freezerHomeFrame);
  const finished = await pressStop(
    terminal,
    await pressStop(terminal, await thaw(), 0, now),
    0,
    now,
  );
  assertMatchesGolden("home-empty", await frameOf(finished));
  assertMatchesGolden("home-thawed", await frameOf(await undo(terminal, finished)));
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    [
      "recipe planned",
      "froze all",
      "undo",
      "froze some",
      "undo",
      "froze some",
      "thawed",
      "undo",
      "thawed",
      "finished",
      "undo",
    ],
  );
});

test("undo on put away reopens the session on its last step and removes its leftover; once put away gives way, undo changes nothing", async () => {
  const terminal = freshTerminal();
  const lastStep = await openStep(terminal, "fixture-plain-rice", 4);
  const lastStepFrame = await frameOf(lastStep);
  const putAway = await terminal.post(nextPress(lastStep.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("put-away-fixture-plain-rice", await frameOf(putAway));
  const reopened = await undo(terminal, putAway);
  assert.deepEqual(await frameOf(reopened), lastStepFrame);
  assert.equal(
    reopened.headers.get(terminalHeaders.timerSlots),
    lastStep.headers.get(terminalHeaders.timerSlots),
  );
  assert.deepEqual(terminal.store.leftovers("2026-12-06"), []);
  const cook = await undo(terminal, reopened);
  assertMatchesGolden("step-fixture-plain-rice-3", await frameOf(cook));
  const fluff = await terminal.post(nextPress(cook.headers.get(terminalHeaders.frameId)));
  await terminal.post(nextPress(fluff.headers.get(terminalHeaders.frameId)));
  const home = await terminal.post();
  assertMatchesGolden("home-rice-leftover", await frameOf(home));
  assertMatchesGolden("home-rice-leftover", await frameOf(await undo(terminal, home)));
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned", "undo", "undo"],
  );
});

test("undo walks back five presses, and a sixth changes nothing", async () => {
  const terminal = freshTerminal();
  const lastStep = await openStep(terminal, "fixture-chicken-vegetable-curry", 6);
  let response = await terminal.post(nextPress(lastStep.headers.get(terminalHeaders.frameId)));
  for (const stepNumber of [6, 5, 4, 3, 2]) {
    response = await undo(terminal, response);
    assertMatchesGolden(
      `step-fixture-chicken-vegetable-curry-${stepNumber}`,
      await frameOf(response),
    );
  }
  response = await undo(terminal, response);
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-2", await frameOf(response));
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

test("undo leaves a timer done banner dismissed since the press it walks back", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const porkBowl = terminal.store.recipe("fixture-ginger-pork-bowl");
  assert.ok(porkBowl);
  const walkAway = { minutes: 5, attention: "walk-away" as const };
  const walkAwayGrate = {
    ...porkBowl,
    source: {
      ...porkBowl.source,
      steps: porkBowl.source.steps.map((step) =>
        step.id === "grate" ? { ...step, timer: walkAway } : step,
      ),
    },
  };
  assert.deepEqual(terminal.store.importRecipe(walkAwayGrate), []);
  await openStep(terminal, porkBowl.id, 3);
  now = new Date(fixedNow.getTime() + 5 * 60_000);
  const timerDone = await terminal.post();
  assert.equal(stopCount(timerDone), 1, "the banner's gloss");
  const dismissed = await terminal.post(
    gridPress(timerDone.headers.get(terminalHeaders.frameId), now),
  );
  const undone = await terminal.post(
    undoPress(dismissed.headers.get(terminalHeaders.frameId), now),
  );
  assertMatchesGolden("step-fixture-ginger-pork-bowl-2", await frameOf(undone));
  assert.equal(undone.headers.get(terminalHeaders.timerSlots), null);
});

test("undo after the session aged out changes nothing and logs no input", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const step = await openStep(terminal, "fixture-plain-rice", 2);
  now = new Date(fixedNow.getTime() + 13 * hourMs);
  const home = await terminal.post(undoPress(step.headers.get(terminalHeaders.frameId), now));
  assert.equal(home.headers.get(terminalHeaders.refreshKind), "full");
  assert.deepEqual(
    terminal.store.inputsSince(fixedNow).map((input) => input.kind),
    ["recipe planned"],
  );
});

const porkBowlId = "fixture-ginger-pork-bowl";
const pantryKeys = ["pork-shoulder", "ginger", "cabbage", "soy-sauce"];

function putPantryKeysOnHand(terminal: ReturnType<typeof freshTerminal>) {
  terminal.store.putOnHand("pork-shoulder", "2026-12-05");
  terminal.store.putOnHand("ginger", "2026-12-03");
  terminal.store.putOnHand("cabbage", "2026-12-05");
  terminal.store.putOnHand("soy-sauce", "2026-12-05");
}

const onHandOn = (terminal: ReturnType<typeof freshTerminal>, today = "2026-12-06") =>
  pantryKeys.filter((key) => terminal.store.onHand(key, today));

test("the last Next takes out the fresh ingredients its recipe used and leaves its staples and other fresh food; a long Move on put away puts them back with the days they had", async () => {
  const terminal = freshTerminal();
  putPantryKeysOnHand(terminal);
  assert.equal(terminal.store.planRecipe(porkBowlId, fixedNow), true);
  const { putAway } = await walkToPutAway(terminal, 4);
  assert.deepEqual(onHandOn(terminal), ["cabbage", "soy-sauce"]);
  await undo(terminal, putAway);
  assert.deepEqual(onHandOn(terminal, "2026-12-08"), pantryKeys);
  assert.deepEqual(
    onHandOn(terminal, "2026-12-09"),
    ["pork-shoulder", "cabbage", "soy-sauce"],
    "ginger was put on hand on the 3rd",
  );
});

test("a session that ages out after 12 h, is ended from the phone, or has its recipe removed with a step done takes out the fresh ingredients its recipe used and leaves its staples", async () => {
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
    await openStep(terminal, porkBowlId, 2);
    assert.deepEqual(onHandOn(terminal), pantryKeys, way);
    await endSession(terminal);
    assert.deepEqual(onHandOn(terminal), ["cabbage", "soy-sauce"], way);
  }
});
