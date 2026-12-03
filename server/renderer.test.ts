import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { type Bitmap, createRenderer } from "./renderer.ts";

const blackBarTopLeft = `<body style="margin: 0"><div style="width: 8px; height: 1px; background: #000"></div></body>`;

function childProcessIds(parentId: number): number[] {
  return readdirSync("/proc")
    .filter((entry) => /^\d+$/.test(entry))
    .filter((entry) => {
      try {
        const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
        const [state, statParentId] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        return state !== "Z" && Number(statParentId) === parentId;
      } catch {
        return false;
      }
    })
    .map(Number);
}

function browserProcessIds(): number[] {
  return childProcessIds(process.pid);
}

function descendantProcessIds(parentId: number): number[] {
  return childProcessIds(parentId).flatMap((id) => [id, ...descendantProcessIds(id)]);
}

function assertBlackBarTopLeft(bitmap: Bitmap) {
  assert.deepEqual(
    [bitmap.width, bitmap.height, bitmap.bits[0], bitmap.bits[1]],
    [800, 480, 0x00, 0xff],
  );
}

test("a grey pixel fails the frame loudly", async () => {
  const renderer = createRenderer();
  try {
    await assert.rejects(
      renderer.render(`<div style="width: 8px; height: 8px; background: #808080"></div>`),
      /rgb\(128, 128, 128\), not black or white/,
    );
  } finally {
    await renderer.close();
  }
});

test("one browser stays up between frames and is replaced after the frame limit", async () => {
  const renderer = createRenderer({ framesPerBrowser: 2 });
  try {
    await renderer.render(blackBarTopLeft);
    const firstBrowserIds = browserProcessIds();
    assert.equal(firstBrowserIds.length, 1);
    await renderer.render(blackBarTopLeft);
    assert.deepEqual(browserProcessIds(), firstBrowserIds);
    await renderer.render(blackBarTopLeft);
    const replacementBrowserIds = browserProcessIds();
    assert.equal(replacementBrowserIds.length, 1);
    assert.notDeepEqual(replacementBrowserIds, firstBrowserIds);
  } finally {
    await renderer.close();
  }
});

test("a killed browser is replaced and the next frame still renders", async () => {
  const renderer = createRenderer();
  try {
    await renderer.render(blackBarTopLeft);
    for (const id of browserProcessIds()) process.kill(id, "SIGKILL");
    assertBlackBarTopLeft(await renderer.render(blackBarTopLeft));
  } finally {
    await renderer.close();
  }
});

test("a crashed page is replaced and the next frame renders within seconds", async () => {
  const renderer = createRenderer();
  try {
    await renderer.render(blackBarTopLeft);
    const pageProcessIds = browserProcessIds()
      .flatMap(descendantProcessIds)
      .filter((id) => readFileSync(`/proc/${id}/cmdline`, "utf8").includes("--type=renderer"));
    assert.ok(pageProcessIds.length > 0);
    for (const id of pageProcessIds) process.kill(id, "SIGKILL");
    const startedMs = performance.now();
    assertBlackBarTopLeft(await renderer.render(blackBarTopLeft));
    assert.ok(performance.now() - startedMs < 10_000);
  } finally {
    await renderer.close();
  }
});
