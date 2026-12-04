import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, type TestContext, test } from "node:test";
import { serve } from "@hono/node-server";
import { PNG } from "pngjs";
import { createApp, pressFields, terminalHeaders, tokenScheme } from "./app.ts";
import { encodePng } from "./png.ts";
import { type Bitmap, createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore } from "./store.ts";

const goldenDirectory = new URL("../fixtures/golden/", import.meta.url);
const diffDirectory = new URL("../fixtures/diffs/", import.meta.url);

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-terminal-"));
const fixtureStorePath = join(temporaryDirectory, "fixture.sqlite");
const store = openLiveOrFixtureStore(undefined, fixtureStorePath);
const renderer = createRenderer();
const server = serve({ fetch: createApp(renderer, store).fetch, port: 0 });
await once(server, "listening");
const { port } = server.address() as AddressInfo;
after(async () => {
  server.close();
  await renderer.close();
  store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

function postTerminal(headers: Record<string, string> = {}, body?: string) {
  return fetch(`http://localhost:${port}/terminal`, { method: "POST", headers, body });
}

let lastSequence = 0;

function nextPress(frameId: string | null) {
  lastSequence++;
  return [
    `${pressFields.sequence}=${lastSequence}`,
    `${pressFields.frameId}=${frameId}`,
    `${pressFields.key}=next`,
    `${pressFields.moveStop}=`,
    `${pressFields.time}=${Math.floor(Date.now() / 1000)}`,
  ].join(" ");
}

function withToken(token: string) {
  return { [terminalHeaders.token]: `${tokenScheme} ${token}` };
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

test("POST /terminal with the token answers session start's empty state as a 1-bit frame", async () => {
  const response = await postTerminal(withToken(store.mintToken()));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.match(response.headers.get(terminalHeaders.frameId) ?? "", /^[0-9a-f]{16}$/);
  assert.equal(response.headers.get(terminalHeaders.refreshKind), "full");
  const sentMs = Date.parse(response.headers.get("date") ?? "");
  assert.ok(Math.abs(Date.now() - sentMs) < 5_000, "Date is the server's clock");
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
  assertMatchesGolden("session-start-empty", frame);
});

for (const recipe of store.recipes()) {
  test(`after planning ${recipe.id}, Next walks from session start through each step screen and back`, async (context: TestContext) => {
    assert.equal(store.setPlan(recipe.id), true);
    const token = withToken(store.mintToken());
    const walk = [
      `session-start-${recipe.id}`,
      ...recipe.source.steps.map((_, index) => `step-${recipe.id}-${index + 1}`),
      `session-start-${recipe.id}`,
    ];
    let body: string | undefined;
    for (const frameName of walk) {
      const response = await postTerminal(token, body);
      assert.equal(response.status, 200);
      const frame = Buffer.from(await response.arrayBuffer());
      await context.test(frameName, () => {
        const refreshKind = frameName.startsWith("step-") ? "partial" : "full";
        assert.equal(response.headers.get(terminalHeaders.refreshKind), refreshKind);
        assertMatchesGolden(frameName, frame);
      });
      body = nextPress(response.headers.get(terminalHeaders.frameId));
    }
  });
}

test("planning an unknown recipe fails and leaves the plan as it was", async () => {
  const token = store.mintToken();
  assert.equal(store.setPlan("fixture-plain-rice"), true);
  const frameBefore = await (await postTerminal(withToken(token))).arrayBuffer();
  assert.equal(store.setPlan("no-such-recipe"), false);
  const frameAfter = await (await postTerminal(withToken(token))).arrayBuffer();
  assert.deepEqual(Buffer.from(frameAfter), Buffer.from(frameBefore));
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
  assert.equal(store.setPlan("fixture-ginger-pork-bowl"), true);
  const token = withToken(store.mintToken());
  const sessionStart = await postTerminal(token);
  const stepOne = await postTerminal(
    token,
    nextPress(sessionStart.headers.get(terminalHeaders.frameId)),
  );
  const frameBeforeRestart = Buffer.from(await stepOne.arrayBuffer());

  const restartedStore = openLiveOrFixtureStore(undefined, fixtureStorePath);
  const restartedApp = createApp(renderer, restartedStore);
  const postRestarted = (body?: string) =>
    restartedApp.request("/terminal", { method: "POST", headers: token, body });
  let response = await postRestarted();
  assert.equal(response.headers.get(terminalHeaders.refreshKind), "partial");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), frameBeforeRestart);

  for (const _ of ["step 2", "step 3", "step 4", "session start"]) {
    response = await postRestarted(nextPress(response.headers.get(terminalHeaders.frameId)));
  }
  assert.equal(response.headers.get(terminalHeaders.refreshKind), "full");
  restartedStore.close();
});
