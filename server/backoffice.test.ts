import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createApp } from "./app.ts";
import { createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore } from "./store.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-backoffice-"));
const store = openLiveOrFixtureStore(undefined, join(temporaryDirectory, "fixture.sqlite"));
const renderer = createRenderer();
const { backoffice } = createApp(renderer, store, () => new Date("2026-12-06T18:30:00Z"));
after(async () => {
  await renderer.close();
  store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

test("the backoffice app answers its home page at /", async () => {
  const response = await backoffice.request("/");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
});

test("the backoffice app answers 404 for /terminal", async () => {
  assert.equal((await backoffice.request("/terminal", { method: "POST" })).status, 404);
  assert.equal((await backoffice.request("/terminal")).status, 404);
});
