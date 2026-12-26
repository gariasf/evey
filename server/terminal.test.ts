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
import { contentHash } from "./recipe.ts";
import { type Bitmap, createRenderer } from "./renderer.ts";
import { sessionStart } from "./screens.ts";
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
) {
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

const hourMs = 60 * 60 * 1000;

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
  const inSessionAfter = async (elapsedMs: number) => {
    now = new Date(fixedNow.getTime() + elapsedMs);
    return answersInSession(await terminal.post());
  };
  assert.equal(await inSessionAfter(12 * hourMs + 60_000), true, "timer still running");
  assert.equal(await inSessionAfter(25 * hourMs - 60_000), true, "timer ended 11 h 59 ago");
  assert.equal(await inSessionAfter(25 * hourMs), false);
  assert.deepEqual(terminal.store.plan(now), []);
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

test("home's Move stops are each planned recipe in the order planned; Next on a recipe's stop opens that recipe's session start, and Next there starts its session at its multiplier", async () => {
  const terminal = freshTerminal();
  assert.equal(terminal.store.planRecipe("fixture-ginger-pork-bowl", fixedNow), true);
  assert.equal(terminal.store.planRecipe("fixture-chicken-vegetable-curry", fixedNow, 2), true);
  const home = await terminal.post();
  assert.equal(home.headers.get(terminalHeaders.moveStops), "24,46,752,76 24,125,752,34");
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

test("home lists four planned recipes as the first large and three rows, and six as the same four and +2 more", async () => {
  const terminal = freshTerminal();
  const plan = (recipeId: string, multiplier = 1) =>
    assert.equal(terminal.store.planRecipe(recipeId, fixedNow, multiplier), true);
  plan("fixture-ginger-pork-bowl");
  plan("fixture-chicken-cabbage-pancake", 2);
  plan("fixture-plain-rice");
  plan("fixture-chicken-vegetable-curry", 3);
  const fourPlanned = await terminal.post();
  assert.equal(fourPlanned.headers.get(terminalHeaders.moveStops)?.split(" ").length, 4);
  assertMatchesGolden("home-four-planned", await frameOf(fourPlanned));
  plan("fixture-miso-soup");
  plan("fixture-cucumber-pickle", 2);
  const sixPlanned = await terminal.post();
  assert.equal(sixPlanned.headers.get(terminalHeaders.moveStops)?.split(" ").length, 4);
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
  assert.deepEqual(timerEnds(response), [1796584140, 1796584200]);
  assert.equal(response.headers.get(terminalHeaders.nextStartsTimerSeconds), null);
  const secondRound = await back(terminal, response);
  assert.deepEqual(timerEnds(secondRound), [1796584140, 1796584200]);
  const firstRound = await back(terminal, secondRound);
  const secondRoundAgain = await terminal.post(
    nextPress(firstRound.headers.get(terminalHeaders.frameId)),
  );
  assert.deepEqual(timerEnds(secondRoundAgain), [1796584140, 1796584200]);
  assert.equal(secondRoundAgain.headers.get(terminalHeaders.nextStartsTimerSeconds), null);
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

test("undo right after the last Next reopens the session on its last step; after a wake with no press, undo changes nothing", async () => {
  const terminal = freshTerminal();
  const lastStep = await openStep(terminal, "fixture-plain-rice", 4);
  const lastStepFrame = await frameOf(lastStep);
  const homeAfter = await terminal.post(nextPress(lastStep.headers.get(terminalHeaders.frameId)));
  assertMatchesGolden("home-empty", await frameOf(homeAfter));
  const reopened = await undo(terminal, homeAfter);
  assert.deepEqual(await frameOf(reopened), lastStepFrame);
  assert.equal(
    reopened.headers.get(terminalHeaders.timerSlots),
    lastStep.headers.get(terminalHeaders.timerSlots),
  );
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

const timerEnds = (response: Response) =>
  (response.headers.get(terminalHeaders.timerSlots) ?? "")
    .split(" ")
    .filter((slot) => slot !== "")
    .map((slot) => Number(slot.split(",")[4]));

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

test("Back over a step that started a timer leaves it running to the same end; Next there starts no second one, and a long Move then takes back the step and its timer", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const simmer = await openStep(terminal, "fixture-chicken-vegetable-curry", 4);
  const season = await terminal.post(nextPress(simmer.headers.get(terminalHeaders.frameId)));
  const ends = timerEnds(season);
  assert.equal(ends.length, 1);
  now = new Date(fixedNow.getTime() + 60_000);
  const simmerAgain = await terminal.post(
    backPress(season.headers.get(terminalHeaders.frameId), now),
  );
  assertMatchesGolden(
    "step-fixture-chicken-vegetable-curry-4-timer",
    await frameOf(simmerAgain.clone()),
  );
  assert.deepEqual(timerEnds(simmerAgain), ends);
  assert.equal(simmerAgain.headers.get(terminalHeaders.nextStartsTimerSeconds), null);
  const seasonAgain = await terminal.post(
    nextPress(simmerAgain.headers.get(terminalHeaders.frameId), "", now),
  );
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-5", await frameOf(seasonAgain.clone()));
  assert.deepEqual(timerEnds(seasonAgain), ends);
  const undone = await undo(terminal, seasonAgain);
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-4", await frameOf(undone.clone()));
  assert.deepEqual(timerEnds(undone), []);
  assert.equal(undone.headers.get(terminalHeaders.nextStartsTimerSeconds), "1200");
});

test("a long Move after Back leaves a later step's timer running", async () => {
  const terminal = freshTerminal();
  const season = await openStep(terminal, "fixture-chicken-vegetable-curry", 5);
  const brown = await back(terminal, await back(terminal, season));
  const grate = await undo(terminal, brown);
  const shown = terminal.store.shownByFrame(grate.headers.get(terminalHeaders.frameId) ?? "");
  assert.equal(shown?.stepId, "grate");
  assert.deepEqual(timerEnds(grate), timerEnds(season));
});

test("Back to a step that took a timer's result early brings that timer back while it still runs", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  const season = await openStep(terminal, "fixture-chicken-vegetable-curry", 5);
  const finish = await terminal.post(nextPress(season.headers.get(terminalHeaders.frameId)));
  assert.deepEqual(timerEnds(finish), []);
  const seasonAgain = await back(terminal, finish);
  assert.deepEqual(timerEnds(seasonAgain), timerEnds(season));
  const finishAgain = await terminal.post(
    nextPress(seasonAgain.headers.get(terminalHeaders.frameId)),
  );
  now = new Date(fixedNow.getTime() + 25 * 60_000);
  const seasonLater = await terminal.post(
    backPress(finishAgain.headers.get(terminalHeaders.frameId), now),
  );
  assertMatchesGolden(
    "step-fixture-chicken-vegetable-curry-5-no-timer",
    await frameOf(seasonLater),
  );
});

test("Back after a timer rang keeps its timer done banner, and Next on the step that started it starts no timer", async () => {
  let now = fixedNow;
  const terminal = freshTerminal(() => now);
  await openStep(terminal, "fixture-chicken-vegetable-curry", 5);
  now = new Date(fixedNow.getTime() + 20 * 60_000);
  const rung = await terminal.post();
  const simmer = await terminal.post(backPress(rung.headers.get(terminalHeaders.frameId), now));
  const shown = terminal.store.shownByFrame(simmer.headers.get(terminalHeaders.frameId) ?? "");
  assert.equal(shown?.stepId, "simmer");
  assert.equal(shown?.timersDoneEndUnixSeconds?.length, 1);
  assert.equal(simmer.headers.get(terminalHeaders.nextStartsTimerSeconds), null);
  const season = await terminal.post(
    nextPress(simmer.headers.get(terminalHeaders.frameId), "", now),
  );
  assert.deepEqual(timerEnds(season), []);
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
  assertMatchesGolden("step-fixture-chicken-vegetable-curry-1-timer", firstStepFrame);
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
  const shown = terminal.store.shownByFrame(timerDone.headers.get(terminalHeaders.frameId) ?? "");
  assert.equal(shown?.timersDoneEndUnixSeconds?.length, 1);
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

test("a session that ages out after 12 h, is ended from the phone, or has its recipe removed on its last step takes out the fresh ingredients its recipe used, leaves its staples, and does not count as cooked", async () => {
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
    timers: [],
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

async function tightStepFrame(textRepeats: number) {
  const terminal = freshTerminal();
  const recipe = terminal.store.recipe("fixture-chicken-vegetable-curry");
  assert.ok(recipe);
  const [cut, grate, ...laterSteps] = recipe.source.steps;
  const timer = { minutes: 5, attention: "walk-away" } as const;
  const steps = [
    { ...cut, text: "Marinate the carrot", timer },
    { ...grate, text: `Shave the ginger${", then the garlic".repeat(textRepeats)}` },
    ...laterSteps,
  ];
  const id = `fixture-tight-${textRepeats}`;
  const refusal = terminal.store.approveRecipe(
    { recipe: { ...recipe, id, source: { ...recipe.source, steps } }, newIngredients: [] },
    fixedNow,
  );
  assert.equal(refusal, undefined);
  terminal.store.planRecipe(id, fixedNow);
  const endsAtUnixSeconds = fixedNow.getTime() / 1000 - 1;
  terminal.store.saveSession({
    recipeId: id,
    stepsDone: ["cut"],
    roundsDone: 0,
    idleFrom: fixedNow,
    timers: [{ stepId: "cut", endsAtUnixSeconds }],
  });
  return frameOf(await terminal.post());
}

test("a step that doesn't fit gives up its Then line, then its Next line", async (context: TestContext) => {
  for (const [textRepeats, gone] of [
    [42, "then"],
    [50, "next"],
  ] as const) {
    const frameName = `step-tight-without-${gone}`;
    const frame = await tightStepFrame(textRepeats);
    await context.test(frameName, () => assertMatchesGolden(frameName, frame));
  }
});
