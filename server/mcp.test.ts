import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createApp } from "./app.ts";
import { createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore, type Store } from "./store.ts";
import { usageReport } from "./usage.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-mcp-"));
const renderer = createRenderer();
const stores: Store[] = [];
after(async () => {
  await renderer.close();
  for (const store of stores) store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

function freshApps() {
  let now = new Date("2026-12-06T18:30:00Z");
  const storePath = join(temporaryDirectory, `fresh-${stores.length}.sqlite`);
  const store = openLiveOrFixtureStore(undefined, storePath);
  stores.push(store);
  const apps = createApp(renderer, store, () => now);
  const key = store.makeAssistantKey();
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    apps.mcp.request("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const passSeconds = (seconds: number) => {
    now = new Date(now.getTime() + seconds * 1000);
  };
  return { ...apps, store, key, post, passSeconds };
}

const request = (method: string, params?: object) => ({ jsonrpc: "2.0", id: 7, method, params });
const onHandCall = request("tools/call", { name: "what_is_on_hand", arguments: {} });

test("initialize, notifications/initialized, tools/list and tools/call each answer on their own, with no session", async () => {
  const { post } = freshApps();

  const call = await post(onHandCall);
  assert.equal(call.status, 200);
  const { result: called } = await call.json();
  assert.equal(called.content[0].type, "text");

  const list = await post(request("tools/list"));
  assert.equal(list.status, 200);
  const { result: listed } = await list.json();
  assert.deepEqual(
    listed.tools.map((tool: { name: string }) => tool.name),
    ["what_is_on_hand", "change_what_is_on_hand"],
  );
  assert.equal(listed.tools[0].inputSchema.type, "object");
  assert.equal(listed.tools[0].annotations.readOnlyHint, true);
  assert.equal(listed.tools[1].annotations.readOnlyHint, false);

  const initialized = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(initialized.status, 202);
  assert.equal(await initialized.text(), "");

  const initialize = await post(
    request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "assistant", version: "1" },
    }),
  );
  assert.equal(initialize.status, 200);
  assert.match(initialize.headers.get("content-type") ?? "", /^application\/json/);
  assert.equal(initialize.headers.get("mcp-session-id"), null);
  const { jsonrpc, id, result } = await initialize.json();
  assert.deepEqual([jsonrpc, id], ["2.0", 7]);
  assert.equal(result.protocolVersion, "2025-11-25");
  assert.deepEqual(result.capabilities, { tools: {} });
  assert.equal(result.serverInfo.name, "evey");
});

async function onHandAnswer(apps: ReturnType<typeof freshApps>) {
  const { result } = await (await apps.post(onHandCall)).json();
  return JSON.parse(result.content[0].text);
}

function tapOnKitchen({ backoffice }: ReturnType<typeof freshApps>, tap: string) {
  return backoffice.request("/kitchen/taps", {
    method: "POST",
    headers: { Origin: "http://localhost" },
    body: new URLSearchParams({ tap }),
  });
}

test("what is on hand names every ingredient Kitchen lists, follows a tap there, and says nothing else", async () => {
  const apps = freshApps();
  const answerBefore = await onHandAnswer(apps);
  assert.deepEqual(Object.keys(answerBefore), ["onHand", "notOnHand"]);
  assert.deepEqual(answerBefore.onHand, ["cooked rice", "water"]);
  assert.ok(answerBefore.notOnHand.includes("egg"));
  const kitchen = await (await apps.backoffice.request("/kitchen")).text();
  const kitchenNames = [
    ...kitchen.matchAll(/data-line="[^"]*">.*?<span class="name">(.*?)<\/span>/g),
  ]
    .map(([, name]) => name)
    .sort();
  assert.deepEqual([...answerBefore.onHand, ...answerBefore.notOnHand].sort(), kitchenNames);

  await tapOnKitchen(apps, "put-on egg");
  const answerAfter = await onHandAnswer(apps);
  assert.deepEqual(answerAfter.onHand, ["cooked rice", "egg", "water"]);
  assert.ok(!answerAfter.notOnHand.includes("egg"));
});

async function appsWithLapsedSession() {
  const apps = freshApps();
  await tapOnKitchen(apps, "put-on cucumber");
  apps.store.planRecipe("fixture-cucumber-pickle", new Date("2026-12-06T18:30:00Z"));
  apps.store.saveSession({
    recipeId: "fixture-cucumber-pickle",
    stepsDone: [],
    roundsDone: 0,
    idleFrom: new Date("2026-12-06T18:30:00Z"),
  });
  assert.ok((await onHandAnswer(apps)).onHand.includes("cucumber"));
  apps.passSeconds(13 * 60 * 60);
  return apps;
}

test("fresh food a lapsed session used is not on hand, though nobody opened the backoffice since", async () => {
  const apps = await appsWithLapsedSession();
  assert.ok((await onHandAnswer(apps)).notOnHand.includes("cucumber"));
});

test("fresh food a lapsed session used is already out when the assistant takes it out", async () => {
  const apps = await appsWithLapsedSession();
  assert.deepEqual(await changeAnswer(apps, { takeOut: ["cucumber"] }), {
    ...nothingChanged,
    alreadySo: ["cucumber"],
  });
});

test("no key, a wrong key and a replaced key each get 401, as does any key while none has been made", async () => {
  const { mcp, store, key, post } = freshApps();
  assert.equal((await post(onHandCall)).status, 200);
  const statusWith = async (headers: Record<string, string>, app = mcp) =>
    (await app.request("/mcp", { method: "POST", headers, body: JSON.stringify(onHandCall) }))
      .status;
  assert.equal(await statusWith({}), 401);
  assert.equal(await statusWith({ Authorization: "Basic abc" }), 401);
  assert.equal(await statusWith({ Authorization: `Bearer ${key}x` }), 401);
  assert.equal(await statusWith({ Authorization: `Bearer ${store.mintToken()}` }), 401);
  const newKey = store.makeAssistantKey();
  assert.equal(await statusWith({ Authorization: `Bearer ${key}` }), 401);
  assert.equal(await statusWith({ Authorization: `Bearer ${newKey}` }), 200);

  const keylessStore = openLiveOrFixtureStore(
    undefined,
    join(temporaryDirectory, "keyless.sqlite"),
  );
  stores.push(keylessStore);
  const keyless = createApp(renderer, keylessStore, () => new Date()).mcp;
  assert.equal(await statusWith({ Authorization: `Bearer ${newKey}` }, keyless), 401);
});

test("what the MCP transport refuses gets its status", async () => {
  const { mcp, key, post } = freshApps();
  const authorized = { Authorization: `Bearer ${key}` };
  for (const method of ["GET", "DELETE"]) {
    const response = await mcp.request("/mcp", { method, headers: authorized });
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.get("allow"), "POST", method);
  }
  for (const origin of ["https://example.com", "http://localhost", "null"]) {
    assert.equal((await post(onHandCall, { Origin: origin })).status, 403, origin);
  }
  const statusAtVersion = async (version: string) =>
    (await post(onHandCall, { "MCP-Protocol-Version": version })).status;
  assert.equal(await statusAtVersion("2025-11-25"), 200);
  assert.equal(await statusAtVersion("2025-06-18"), 200);
  assert.equal(await statusAtVersion("2026-07-28"), 400);
  for (const body of ["", "eggs", "null", "7", [onHandCall], {}, { ...onHandCall, id: null }]) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  }
});

test("initialize for a version evey doesn't have is answered with one it has, and unknown methods and tools with an error", async () => {
  const { post } = freshApps();
  const versionFor = async (protocolVersion: string) =>
    (await (await post(request("initialize", { protocolVersion }))).json()).result.protocolVersion;
  assert.equal(await versionFor("2025-06-18"), "2025-06-18");
  assert.equal(await versionFor("2024-11-05"), "2025-11-25");

  const errorFor = async (body: object) => (await (await post(body)).json()).error.code;
  assert.equal(await errorFor(request("resources/list")), -32601);
  assert.equal(await errorFor(request("tools/call", { name: "remove_a_recipe" })), -32602);
  assert.equal(await errorFor(request("tools/call")), -32602);
  assert.deepEqual((await (await post(request("ping"))).json()).result, {});
});

test("a tool called with arguments it doesn't take says so, and gives no answer", async () => {
  const { post } = freshApps();
  for (const given of [{ shop: "market" }, "market", ["market"]]) {
    const call = request("tools/call", { name: "what_is_on_hand", arguments: given });
    const { result } = await (await post(call)).json();
    assert.equal(result.isError, true, JSON.stringify(given));
    assert.equal(result.content[0].text, "what_is_on_hand takes no arguments");
  }
  const { result } = await (await post(request("tools/call", { name: "what_is_on_hand" }))).json();
  assert.equal(result.isError, undefined);
});

test("each count of requests has its own allowance, and a minute later both answer again", async () => {
  const { mcp, post, passSeconds } = freshApps();
  const withoutKey = async () => (await mcp.request("/mcp", { method: "POST" })).status;
  const withWrongKey = async () =>
    (await post(onHandCall, { Authorization: "Bearer wrong" })).status;
  const withKey = async () => (await post(onHandCall)).status;
  const statuses = async (send: () => Promise<number>, count: number) => {
    const answered = [];
    for (let sent = 0; sent < count; sent++) answered.push(await send());
    return answered;
  };
  assert.deepEqual(await statuses(withoutKey, 15), Array(15).fill(401));
  assert.deepEqual(await statuses(withWrongKey, 16), [...Array(15).fill(401), 429]);
  assert.deepEqual(await statuses(withKey, 61), [...Array(60).fill(200), 429]);
  passSeconds(60);
  assert.equal(await withoutKey(), 401);
  assert.equal(await withKey(), 200);
});

test("a request over 16 KiB gets 413, and one of 16 KiB is answered", async () => {
  const { post } = freshApps();
  const call = JSON.stringify(onHandCall);
  const largest = call.padEnd(16 * 1024);
  assert.equal((await post(largest)).status, 200);
  assert.equal((await post(`${largest} `)).status, 413);
  assert.equal((await post(call, { "Content-Length": "16385" })).status, 413);
});

test("the backoffice's and the terminal's paths get 404 on /mcp's app, and /mcp gets 404 on theirs", async () => {
  const { mcp, terminal, backoffice, key, store } = freshApps();
  const pathsOf = (app: { routes: { method: string; path: string }[] }) =>
    app.routes
      .filter(({ path }) => !path.endsWith("*"))
      .map(({ method, path }) => ({ method, path: path.replace(/:\w+/g, "egg") }));
  const paths = [...pathsOf(terminal), ...pathsOf(backoffice)];
  for (const known of ["/terminal", "/week", "/shopping", "/kitchen", "/recipes"]) {
    assert.ok(
      paths.some(({ path }) => path === known),
      known,
    );
  }
  for (const authorization of [`Bearer ${key}`, `Bearer ${store.mintToken()}`]) {
    const headers = { Authorization: authorization, Origin: "http://localhost" };
    for (const { method, path } of paths) {
      assert.equal((await mcp.request(path, { method, headers })).status, 404, `${method} ${path}`);
    }
    for (const app of [terminal, backoffice]) {
      for (const method of ["GET", "POST"]) {
        assert.equal((await app.request("/mcp", { method, headers })).status, 404);
      }
    }
  }
});

test("the log has one line per call, with the time, the tool and whether it was refused, and nothing the caller sent", async (context) => {
  const { mcp, post, key } = freshApps();
  const lines: string[] = [];
  for (const stream of ["log", "error", "warn"] as const) {
    context.mock.method(console, stream, (...logged: unknown[]) => {
      lines.push(logged.join(" "));
    });
  }
  await post(onHandCall);
  await post(request("tools/list"));
  await post(request("tools/call", { name: "egg\nforged line" }));
  await post(request("egg"));
  await post(`{"egg": ${key}`);
  await mcp.request("/mcp", { method: "POST", body: JSON.stringify(onHandCall) });
  await mcp.request("/mcp", { headers: { Authorization: `Bearer ${key}` } });
  const cutOff = new ReadableStream({ pull: (upload) => upload.error(new Error("egg")) });
  const cutOffUpload = {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: cutOff,
    duplex: "half",
  };
  assert.equal((await mcp.request("/mcp", cutOffUpload)).status, 500);
  const time = "2026-12-06T18:30:00.000Z";
  assert.deepEqual(lines, [
    `mcp ${time} tool=what_is_on_hand answered status=200`,
    `mcp ${time} tool=none answered status=200`,
    `mcp ${time} tool=unknown refused status=200`,
    `mcp ${time} tool=none refused status=200`,
    `mcp ${time} tool=none refused status=400`,
    `mcp ${time} tool=none refused status=401`,
    `mcp ${time} tool=none refused status=405`,
    `mcp ${time} tool=none refused status=500`,
  ]);
});

const changeCall = (lists: object) =>
  request("tools/call", { name: "change_what_is_on_hand", arguments: lists });

const nothingChanged = {
  putOnHand: [],
  takenOut: [],
  flaggedOut: [],
  alreadySo: [],
  alwaysOnHand: [],
  notApplied: { unknown: [], fitsSeveral: [], inBothLists: [] },
};

async function changeAnswer(apps: ReturnType<typeof freshApps>, lists: object) {
  const { result } = await (await apps.post(changeCall(lists))).json();
  assert.equal(result.isError, undefined, result.content[0].text);
  return JSON.parse(result.content[0].text);
}

async function keysListed(apps: ReturnType<typeof freshApps>, path: string, listId: string) {
  const text = await (await apps.backoffice.request(path)).text();
  const [, list = ""] = text.match(new RegExp(`id="${listId}">(.*?)</ul>`, "s")) ?? [];
  return [...list.matchAll(/data-line="([^"]*)"/g)].map(([, key]) => key);
}

const keysOnHand = (apps: ReturnType<typeof freshApps>) => keysListed(apps, "/kitchen", "on-hand");

test("one call puts on hand and takes out, on Kitchen too, and the answer names what changed", async () => {
  const apps = freshApps();
  await tapOnKitchen(apps, "put-on rice");
  await tapOnKitchen(apps, "put-on cucumber");
  assert.deepEqual(await keysOnHand(apps), ["cucumber", "rice"]);

  const lists = { putOnHand: ["egg", "carrot"], takeOut: ["cucumber", "short-grain rice"] };
  assert.deepEqual(await changeAnswer(apps, lists), {
    ...nothingChanged,
    putOnHand: ["egg", "carrot"],
    takenOut: ["cucumber"],
    flaggedOut: ["short-grain rice"],
  });
  assert.deepEqual(await keysOnHand(apps), ["carrot", "egg"]);
});

test("a name, a shelf name and a key each work in any letter case", async () => {
  const apps = freshApps();
  const lists = {
    putOnHand: ["PORK Shoulder", "eggs, FREE range", "Chicken-Thigh"],
    takeOut: ["Short-Grain RICE", "SEA salt", "fine SEA  salt ", "Neutral-Oil"],
  };
  assert.deepEqual(await changeAnswer(apps, lists), {
    ...nothingChanged,
    putOnHand: ["pork shoulder", "egg", "chicken thigh"],
    flaggedOut: ["short-grain rice", "salt", "neutral oil"],
    notApplied: { ...nothingChanged.notApplied, unknown: ["SEA salt"] },
  });
  assert.deepEqual(await keysOnHand(apps), ["chicken-thigh", "egg", "pork-shoulder"]);
});

test("an unknown name, one that fits two ingredients and one in both lists change nothing and are named, and the rest apply", async () => {
  const apps = freshApps();
  const carrot = apps.store.ingredient("carrot");
  assert.ok(carrot);
  apps.store.putIngredient({
    ...carrot,
    owner: { ...carrot.owner, staple: false, shelfName: "Roots" },
  });
  const ginger = apps.store.ingredient("ginger");
  assert.ok(ginger);
  apps.store.putIngredient({
    ...ginger,
    owner: { ...ginger.owner, staple: false, shelfName: "roots" },
  });
  await tapOnKitchen(apps, "put-on cucumber");

  const lists = {
    putOnHand: ["dragon fruit", "roots", "egg", "Mini cucumbers", "dragon fruit"],
    takeOut: ["cucumber", "salt", "eggz"],
  };
  assert.deepEqual(await changeAnswer(apps, lists), {
    ...nothingChanged,
    putOnHand: ["egg"],
    flaggedOut: ["salt"],
    notApplied: {
      unknown: ["dragon fruit", "eggz"],
      fitsSeveral: [{ name: "roots", ingredients: ["carrot", "ginger"] }],
      inBothLists: ["cucumber"],
    },
  });
  assert.deepEqual(await keysOnHand(apps), ["cucumber", "egg"]);
});

test("an ingredient with no shop stays on hand, and the answer says it always is", async () => {
  const apps = freshApps();
  const lists = { putOnHand: ["cooked rice"], takeOut: ["water"] };
  assert.deepEqual(await changeAnswer(apps, lists), {
    ...nothingChanged,
    alwaysOnHand: ["cooked rice", "water"],
  });
  assert.ok((await onHandAnswer(apps)).onHand.includes("water"));
});

const daySeconds = 24 * 60 * 60;

test("fresh food put on hand on Saturday and again on Tuesday leaves on Tuesday's shelf life", async () => {
  const apps = freshApps();
  const buyCucumber = () => changeAnswer(apps, { putOnHand: ["cucumber"] });
  apps.passSeconds(6 * daySeconds);
  assert.deepEqual((await buyCucumber()).putOnHand, ["cucumber"]);
  assert.deepEqual(await buyCucumber(), { ...nothingChanged, alreadySo: ["cucumber"] });
  apps.passSeconds(3 * daySeconds);
  assert.deepEqual(await buyCucumber(), { ...nothingChanged, putOnHand: ["cucumber"] });
  apps.passSeconds(5 * daySeconds);
  assert.deepEqual(await keysOnHand(apps), ["cucumber"]);
  apps.passSeconds(daySeconds);
  assert.deepEqual(await keysOnHand(apps), []);
});

test("a staple taken out is on the shopping list, one never put on hand included, and fresh food is not", async () => {
  const apps = freshApps();
  await tapOnKitchen(apps, "put-on salt");
  await tapOnKitchen(apps, "put-on cucumber");
  await changeAnswer(apps, { takeOut: ["salt", "rice", "cucumber"] });
  assert.deepEqual(await keysListed(apps, "/shopping", "to-buy-supermarket"), ["salt"]);
  assert.deepEqual(await keysListed(apps, "/shopping", "to-buy-asian-grocer"), ["rice"]);
  assert.deepEqual(await keysListed(apps, "/shopping", "to-buy-market"), []);

  assert.deepEqual((await changeAnswer(apps, { putOnHand: ["rice"] })).putOnHand, [
    "short-grain rice",
  ]);
  assert.deepEqual(await keysListed(apps, "/shopping", "to-buy-asian-grocer"), []);
});

test("the usage report counts the assistant's changes apart from the owner's taps, and not one that changes nothing", async () => {
  const apps = freshApps();
  const weekCounts = () => {
    const [header, week] = usageReport(apps.store, new Date("2026-12-06T18:31:00Z"), 1).split("\n");
    const kinds = header.trimEnd().split(/ {2,}/).slice(1);
    const counts = week.split(/ +/).slice(1).map(Number);
    return Object.fromEntries(
      kinds.map((kind, index) => [kind, counts[index]]).filter(([, count]) => count !== 0),
    );
  };
  const lists = {
    putOnHand: ["egg", "honey", "water"],
    takeOut: ["salt", "miso", "carrot", "eggz"],
  };
  await tapOnKitchen(apps, "put-on carrot");
  await changeAnswer(apps, lists);
  const countsOnce = {
    "marked on hand": 1,
    "assistant put on hand": 2,
    "assistant took out": 1,
    "assistant flagged out": 2,
  };
  assert.deepEqual(weekCounts(), countsOnce);
  assert.deepEqual(await changeAnswer(apps, lists), {
    ...nothingChanged,
    alreadySo: ["egg", "honey", "salt", "miso", "carrot"],
    alwaysOnHand: ["water"],
    notApplied: { ...nothingChanged.notApplied, unknown: ["eggz"] },
  });
  assert.deepEqual(weekCounts(), countsOnce);
});

test("a tick made before the assistant's change, and sent after it, is ignored", async () => {
  const apps = freshApps();
  const tickedMs = new Date("2026-12-06T18:30:00Z").getTime();
  apps.passSeconds(60);
  assert.deepEqual((await changeAnswer(apps, { takeOut: ["cucumber"] })).alreadySo, ["cucumber"]);
  apps.passSeconds(60);
  await apps.backoffice.request("/shopping/taps", {
    method: "POST",
    headers: { Origin: "http://localhost" },
    body: new URLSearchParams({ tap: `tick cucumber ${tickedMs}` }),
  });
  assert.deepEqual(await keysOnHand(apps), []);
});

test("a change with anything but two lists of names is refused, and changes nothing", async () => {
  const apps = freshApps();
  const refused = [
    "egg",
    ["egg"],
    { putOnHand: "egg" },
    { putOnHand: ["egg", 7] },
    { putOnHand: ["egg"], takeOut: null },
    { putOnHand: ["egg"], quantity: 2 },
  ];
  for (const given of refused) {
    const { result } = await (await apps.post(changeCall(given as object))).json();
    assert.equal(result.isError, true, JSON.stringify(given));
    assert.match(result.content[0].text, /^change_what_is_on_hand takes /);
  }
  assert.deepEqual(await keysOnHand(apps), []);
});
