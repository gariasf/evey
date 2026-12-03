import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { serve } from "@hono/node-server";
import { PNG } from "pngjs";
import { createApp } from "./app.ts";
import { encodePng } from "./png.ts";
import { type Bitmap, createRenderer } from "./renderer.ts";

const goldenDirectory = new URL("../fixtures/golden/", import.meta.url);
const diffDirectory = new URL("../fixtures/diffs/", import.meta.url);

const renderer = createRenderer();
const server = serve({ fetch: createApp(renderer).fetch, port: 0 });
await once(server, "listening");
const { port } = server.address() as AddressInfo;
after(async () => {
  server.close();
  await renderer.close();
});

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

test("POST /terminal answers session start's empty state as a 1-bit frame", async () => {
  const response = await fetch(`http://localhost:${port}/terminal`, { method: "POST" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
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
