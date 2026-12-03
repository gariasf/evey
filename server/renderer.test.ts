import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { createRenderer } from "./renderer.ts";

const blackBarTopLeft = `<body style="margin: 0"><div style="width: 8px; height: 1px; background: #000"></div></body>`;

function browserProcessIds(): number[] {
  return readdirSync("/proc")
    .filter((entry) => /^\d+$/.test(entry))
    .filter((entry) => {
      try {
        const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
        const [state, parentId] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        return state !== "Z" && Number(parentId) === process.pid;
      } catch {
        return false;
      }
    })
    .map(Number);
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
    const first = browserProcessIds();
    assert.equal(first.length, 1);
    await renderer.render(blackBarTopLeft);
    assert.deepEqual(browserProcessIds(), first);
    await renderer.render(blackBarTopLeft);
    const second = browserProcessIds();
    assert.equal(second.length, 1);
    assert.notDeepEqual(second, first);
  } finally {
    await renderer.close();
  }
});

test("a killed browser is replaced and the next frame still renders", async () => {
  const renderer = createRenderer();
  try {
    await renderer.render(blackBarTopLeft);
    for (const id of browserProcessIds()) process.kill(id, "SIGKILL");
    const frame = await renderer.render(blackBarTopLeft);
    assert.deepEqual(
      [frame.width, frame.height, frame.bits[0], frame.bits[1]],
      [800, 480, 0x00, 0xff],
    );
  } finally {
    await renderer.close();
  }
});
