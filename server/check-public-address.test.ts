import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore } from "./store.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-check-public-address-"));
const renderer = createRenderer();
const store = openLiveOrFixtureStore(undefined, join(temporaryDirectory, "fixture.sqlite"));
const replacedKey = store.makeAssistantKey();
const key = store.makeAssistantKey();
after(async () => {
  await renderer.close();
  store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

const freshApps = () => createApp(renderer, store, () => new Date("2026-12-06T18:30:00Z"));

const everyCheck = [
  "no key",
  "a wrong key",
  "a replaced key",
  "the tool list",
  "an oversized request",
  "the backoffice's and the terminal's paths",
  "too many requests",
];

type Fetch = (request: Request) => Response | Promise<Response>;

function runCheck(environment: Record<string, string>) {
  return new Promise<{ exitCode: number; output: string }>((resolve) => {
    const script = fileURLToPath(new URL("check-public-address.ts", import.meta.url));
    const options = { env: { PATH: process.env.PATH, ...environment } };
    const child = execFile(process.execPath, [script], options, (_error, stdout, stderr) => {
      resolve({ exitCode: child.exitCode ?? -1, output: stdout + stderr });
    });
  });
}

async function checkServer(fetch: Fetch, environment: Record<string, string> = {}) {
  const requests: Request[] = [];
  const recordingFetch: Fetch = (request) => {
    requests.push(request);
    return fetch(request);
  };
  const server = serve({ fetch: recordingFetch, hostname: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { exitCode, output } = await runCheck({
    EVEY_PUBLIC_ADDRESS: address,
    EVEY_ASSISTANT_KEY: key,
    EVEY_REPLACED_KEY: replacedKey,
    ...environment,
  });
  server.close();
  for (const secret of ["127.0.0.1", key, replacedKey]) {
    assert.ok(!output.includes(secret), output);
  }
  const lines = output.trim().split("\n");
  const failed = lines
    .filter((line) => line.startsWith("FAIL"))
    .map((line) => line.replace(/^FAIL {2}(.*?):.*$/, "$1"));
  return { exitCode, lines, failed, requests };
}

test("the assistant's app passes every check, one line each", async () => {
  const { exitCode, lines, requests } = await checkServer(freshApps().mcp.fetch);
  assert.deepEqual(
    lines.map((line) => line.replace(/:.*$/, "")),
    everyCheck.map((check) => `pass  ${check}`),
  );
  assert.equal(exitCode, 0);

  const { terminal, backoffice } = freshApps();
  const sectionOf = (path: string) => path.split("/")[1];
  const checkedSections = new Set(requests.map(({ url }) => sectionOf(new URL(url).pathname)));
  for (const { method, path } of [...terminal.routes, ...backoffice.routes]) {
    if (method === "GET") assert.ok(checkedSections.has(sectionOf(path)), path);
  }
});

test("an address that serves the backoffice or the terminal fails every check, and nothing is changed there", async () => {
  const { terminal, backoffice } = freshApps();
  for (const { fetch } of [backoffice, terminal]) {
    const { exitCode, failed, requests } = await checkServer(fetch);
    assert.equal(exitCode, 1);
    assert.deepEqual(failed, everyCheck);
    for (const { method, url } of requests) {
      if (method !== "GET") assert.equal(new URL(url).pathname, "/mcp");
    }
  }
});

test("a key that still works as the replaced one fails that check alone", async () => {
  const { exitCode, failed } = await checkServer(freshApps().mcp.fetch, {
    EVEY_REPLACED_KEY: key,
  });
  assert.equal(exitCode, 1);
  assert.deepEqual(failed, ["a replaced key"]);
});

test("a tool evey doesn't serve today fails the tool list", async () => {
  const { mcp } = freshApps();
  const { exitCode, failed } = await checkServer(async (request) => {
    const isToolList = (await request.clone().text()).includes("tools/list");
    const response = await mcp.fetch(request);
    if (!isToolList || response.status !== 200) return response;
    const { result } = await response.json();
    const tools = [...result.tools, { name: "remove_a_recipe" }];
    return Response.json({ jsonrpc: "2.0", id: 1, result: { tools } });
  });
  assert.equal(exitCode, 1);
  assert.deepEqual(failed, ["the tool list"]);
});

test("an address that doesn't answer fails every check, and one that is missing or malformed is asked for", async () => {
  const keys = { EVEY_ASSISTANT_KEY: key, EVEY_REPLACED_KEY: replacedKey };
  const silent = await runCheck({ EVEY_PUBLIC_ADDRESS: "http://nowhere.invalid", ...keys });
  assert.equal(silent.exitCode, 1);
  assert.equal(silent.output.match(/^FAIL/gm)?.length, everyCheck.length);
  assert.ok(!silent.output.includes("nowhere.invalid"), silent.output);
  for (const environment of [keys, { ...keys, EVEY_PUBLIC_ADDRESS: "nowhere.invalid" }]) {
    const { exitCode, output } = await runCheck(environment);
    assert.equal(exitCode, 1);
    assert.match(output, /^Set EVEY_PUBLIC_ADDRESS/);
    assert.ok(!output.includes("nowhere.invalid"), output);
  }
});
