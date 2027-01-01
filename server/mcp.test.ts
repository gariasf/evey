import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createApp } from "./app.ts";
import { contentHash } from "./recipe.ts";
import { readPastedRecipe } from "./recipe-import.ts";
import { createRenderer } from "./renderer.ts";
import { openLiveOrFixtureStore, openStore, type Store } from "./store.ts";
import { usageReport } from "./usage.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-mcp-"));
const renderer = createRenderer();
const stores: Store[] = [];
after(async () => {
  await renderer.close();
  for (const store of stores) store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

const fixtureStore = () =>
  openLiveOrFixtureStore(undefined, join(temporaryDirectory, `fresh-${stores.length}.sqlite`));

function freshApps(store = fixtureStore()) {
  let now = new Date("2026-12-06T18:30:00Z");
  stores.push(store);
  // A test sets it to have something happen before each screen a request has drawn.
  const drawing = { before: (_screen: string) => {} };
  const observedRenderer = {
    ...renderer,
    render(screen: string) {
      drawing.before(screen);
      return renderer.render(screen);
    },
  };
  const apps = createApp(observedRenderer, store, () => now);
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
  return { ...apps, store, key, post, passSeconds, drawing };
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
    [
      "what_is_on_hand",
      "change_what_is_on_hand",
      "link_two_names",
      "separate_two_names",
      "set_local_names",
      "what_can_be_cooked",
      "plan_a_recipe",
      "how_to_write_a_recipe",
      "import_recipes",
    ],
  );
  assert.equal(listed.tools[0].inputSchema.type, "object");
  assert.deepEqual(
    listed.tools.map((tool: { annotations: object }) => tool.annotations),
    [true, false, false, false, false, true, false, true, false].map((readOnlyHint) => ({
      readOnlyHint,
    })),
  );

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

test("an ingredient on hand stays so on Kitchen and for the assistant once the only recipe that used it is deleted, and the assistant can still change it", async () => {
  const apps = freshApps();
  await tapOnKitchen(apps, "put-on cucumber");
  const deletedAt = new Date("2026-12-06T18:30:00Z");
  assert.ok(apps.store.deleteRecipes(["fixture-cucumber-pickle"], deletedAt));
  const usesCucumber = apps.store
    .recipes()
    .some(({ source }) => source.ingredients.some((line) => line.ingredientKey === "cucumber"));
  assert.equal(usesCucumber, false);
  assert.deepEqual(await keysOnHand(apps), ["cucumber"]);
  assert.ok((await onHandAnswer(apps)).onHand.includes("cucumber"));

  assert.deepEqual((await changeAnswer(apps, { takeOut: ["cucumber"] })).takenOut, ["cucumber"]);
  assert.deepEqual(await keysOnHand(apps), []);
  assert.ok((await onHandAnswer(apps)).notOnHand.includes("cucumber"));
});

async function appsWithLapsedSession() {
  const apps = freshApps();
  await tapOnKitchen(apps, "put-on cucumber");
  await tapOnKitchen(apps, "put-on salt");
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
  for (const [name, given, takes] of [
    ["link_two_names", { nameThatStays: "egg" }, "two names of ingredients"],
    ["link_two_names", { nameThatStays: "egg", otherName: 7 }, "two names of ingredients"],
    ["separate_two_names", {}, "another name of an ingredient"],
    ["separate_two_names", { otherName: "egg", shop: "market" }, "another name of an ingredient"],
  ] as const) {
    const call = request("tools/call", { name, arguments: given });
    const { result } = await (await post(call)).json();
    assert.equal(result.isError, true, JSON.stringify(given));
    assert.ok(result.content[0].text.startsWith(`${name} takes ${takes}, `));
  }
  for (const name of ["what_is_on_hand", "how_to_write_a_recipe"]) {
    for (const given of [{ shop: "market" }, "market", ["market"]]) {
      const call = request("tools/call", { name, arguments: given });
      const { result } = await (await post(call)).json();
      assert.equal(result.isError, true, JSON.stringify(given));
      assert.equal(result.content[0].text, `${name} takes no arguments`);
    }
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

test("a request over 64 KiB gets 413, and one of 64 KiB is answered", async () => {
  const { post } = freshApps();
  const call = JSON.stringify(onHandCall);
  const largest = call.padEnd(64 * 1024);
  assert.equal((await post(largest)).status, 200);
  assert.equal((await post(`${largest} `)).status, 413);
  assert.equal((await post(call, { "Content-Length": "65537" })).status, 413);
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

const toAddFrom = (shopNames: string) =>
  `for a food evey doesn't have, name it in English and give its kind and shop in newIngredients, the shop one of ${shopNames}`;

async function toolAnswer(apps: ReturnType<typeof freshApps>, name: string, given: object = {}) {
  const call = request("tools/call", { name, arguments: given });
  const { result } = await (await apps.post(call)).json();
  assert.equal(result.isError, undefined, result.content[0].text);
  return JSON.parse(result.content[0].text);
}

const changeAnswer = (apps: ReturnType<typeof freshApps>, lists: object) =>
  toolAnswer(apps, "change_what_is_on_hand", lists);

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

test("a name and a key each work in any letter case, and part of a name does not", async () => {
  const apps = freshApps();
  const lists = {
    putOnHand: ["PORK Shoulder", "EGG", "Chicken-Thigh"],
    takeOut: ["Short-Grain RICE", "short-grain", " SALT ", "neutral  OIL"],
  };
  assert.deepEqual(await changeAnswer(apps, lists), {
    ...nothingChanged,
    putOnHand: ["pork shoulder", "egg", "chicken thigh"],
    flaggedOut: ["short-grain rice", "salt", "neutral oil"],
    notApplied: { ...nothingChanged.notApplied, unknown: ["short-grain"] },
  });
  assert.deepEqual(await keysOnHand(apps), ["chicken-thigh", "egg", "pork-shoulder"]);
});

test("a shelf name an older store holds is a name evey doesn't have", async () => {
  const apps = freshApps();
  const egg = apps.store.ingredient("egg");
  assert.ok(egg?.owner);
  const owner = { ...egg.owner, shelfName: "Large ones" };
  apps.store.putIngredient({ ...egg, owner });
  assert.deepEqual(await changeAnswer(apps, { putOnHand: ["Large ones"], takeOut: [] }), {
    ...nothingChanged,
    notApplied: {
      ...nothingChanged.notApplied,
      unknown: ["Large ones"],
      toAdd: toAddFrom("supermarket, market, asian-grocer"),
    },
  });
  assert.deepEqual(await keysOnHand(apps), []);
});

test("an unknown name, one that fits two ingredients and one in both lists change nothing and are named, and the rest apply", async () => {
  const apps = freshApps();
  const carrot = apps.store.ingredient("carrot");
  assert.ok(carrot);
  apps.store.putIngredient({ ...carrot, name: "root ginger" });
  const ginger = apps.store.ingredient("ginger");
  assert.ok(ginger);
  apps.store.putIngredient({ ...ginger, name: "Root ginger" });
  await tapOnKitchen(apps, "put-on cucumber");

  const lists = {
    putOnHand: ["dragon fruit", "ROOT ginger", "egg", "Cucumber", "dragon fruit"],
    takeOut: ["cucumber", "salt", "eggz"],
  };
  assert.deepEqual(await changeAnswer(apps, lists), {
    ...nothingChanged,
    putOnHand: ["egg"],
    flaggedOut: ["salt"],
    notApplied: {
      unknown: ["dragon fruit", "eggz"],
      toAdd: toAddFrom("supermarket, market, asian-grocer"),
      fitsSeveral: [{ name: "ROOT ginger", ingredients: ["root ginger", "Root ginger"] }],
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

const olives = { name: "black olives", kind: "fresh", shop: "The MARKET" };

function appsWithNamedShops() {
  const apps = freshApps();
  apps.store.saveShops(apps.store.shops().map(({ id }) => ({ id, name: `The ${id}` })));
  return apps;
}

test("one call puts a food evey has and a new one on hand, and the answer says what the new one joined as", async () => {
  const apps = appsWithNamedShops();
  const answer = await changeAnswer(apps, {
    putOnHand: ["egg", "Black olives", "sesame oil"],
    takeOut: ["salt"],
    newIngredients: [olives, { name: "sesame oil", kind: "staple", shop: "The asian-grocer" }],
  });
  assert.deepEqual(answer, {
    ...nothingChanged,
    putOnHand: ["egg", "black olives", "sesame oil"],
    flaggedOut: ["salt"],
    newIngredients: [
      { name: "black olives", kind: "fresh", shop: "The market" },
      { name: "sesame oil", kind: "staple", shop: "The asian-grocer" },
    ],
  });
  assert.deepEqual(await keysOnHand(apps), ["black-olives", "egg", "sesame-oil"]);
  assert.ok((await onHandAnswer(apps)).onHand.includes("black olives"));
  assert.deepEqual(apps.store.ingredient("sesame-oil")?.owner, {
    staple: true,
    shop: "asian-grocer",
  });
  apps.passSeconds(6 * daySeconds);
  assert.deepEqual(await keysOnHand(apps), ["egg", "sesame-oil"]);
});

test("a new food with no kind, or a shop evey doesn't have, is not added, the answer says what to give, and the rest applies", async () => {
  const undecided = [
    [],
    [{ name: "black olives", shop: "The market" }],
    [{ name: "black olives", kind: "fresh" }],
    [{ ...olives, shop: "bakery" }],
    [{ ...olives, name: "green olives" }],
  ];
  for (const newIngredients of undecided) {
    const apps = appsWithNamedShops();
    const { putOnHand, notApplied } = await changeAnswer(apps, {
      putOnHand: ["black olives", "egg"],
      newIngredients,
    });
    assert.ok(putOnHand.includes("egg"));
    assert.deepEqual(notApplied, {
      ...nothingChanged.notApplied,
      unknown: ["black olives"],
      toAdd: toAddFrom("The supermarket, The market, The asian-grocer"),
    });
    assert.equal(apps.store.ingredient("black-olives"), undefined);
    assert.ok((await keysOnHand(apps)).includes("egg"));
  }
});

test("a new food is added when only newIngredients names it, and not when the call also takes it out or its name makes no key", async () => {
  const apps = appsWithNamedShops();
  const answer = await changeAnswer(apps, {
    takeOut: ["Sesame oil"],
    newIngredients: [
      olives,
      { ...olives, name: "Black-Olives", kind: "staple" },
      { ...olives, name: "sesame oil" },
      { ...olives, name: "?!" },
      { ...olives, name: "white miso (白)" },
    ],
  });
  assert.deepEqual(answer.putOnHand, ["black olives"]);
  assert.deepEqual(answer.newIngredients, [
    { name: "black olives", kind: "fresh", shop: "The market" },
  ]);
  assert.deepEqual(answer.notApplied.unknown, ["?!", "white miso (白)"]);
  assert.deepEqual(answer.notApplied.inBothLists, ["sesame oil"]);
  assert.equal(apps.store.ingredient("sesame-oil"), undefined);
});

test("a kind and shop given for a food evey has put it on hand and leave it as it is", async () => {
  const apps = freshApps();
  const heldBefore = apps.store.ingredients();
  const newIngredients = ["CABBAGE", "firm-tofu"].map((name) => ({
    name,
    kind: "staple",
    shop: "supermarket",
  }));
  assert.deepEqual(await changeAnswer(apps, { newIngredients }), {
    ...nothingChanged,
    putOnHand: ["cabbage", "firm tofu"],
  });
  assert.deepEqual(apps.store.ingredients(), heldBefore);
});

test("with no shops on Kitchen, a new food needs only its kind and is always on hand", async () => {
  const apps = freshApps(openStore(join(temporaryDirectory, "no-shops-to-buy-at.sqlite")));
  const undecided = await changeAnswer(apps, { putOnHand: ["olives"] });
  assert.equal(
    undecided.notApplied.toAdd,
    "for a food evey doesn't have, name it in English and give its kind in newIngredients",
  );
  assert.deepEqual(
    await changeAnswer(apps, { newIngredients: [{ name: "olives", kind: "fresh" }] }),
    {
      ...nothingChanged,
      alwaysOnHand: ["olives"],
      newIngredients: [{ name: "olives", kind: "fresh" }],
    },
  );
  assert.deepEqual((await onHandAnswer(apps)).onHand, ["olives"]);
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

function weekCounts({ store }: ReturnType<typeof freshApps>) {
  const [header, week] = usageReport(store, new Date("2026-12-06T18:31:00Z"), 1).split("\n");
  const kinds = header.trimEnd().split(/ {2,}/).slice(1);
  const counts = week.split(/ +/).slice(1).map(Number);
  return Object.fromEntries(
    kinds.map((kind, index) => [kind, counts[index]]).filter(([, count]) => count !== 0),
  );
}

test("the usage report counts the assistant's changes apart from the owner's taps, and not one that changes nothing", async () => {
  const apps = freshApps();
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
  assert.deepEqual(weekCounts(apps), countsOnce);
  assert.deepEqual(await changeAnswer(apps, lists), {
    ...nothingChanged,
    alreadySo: ["egg", "honey", "salt", "miso", "carrot"],
    alwaysOnHand: ["water"],
    notApplied: { ...nothingChanged.notApplied, unknown: ["eggz"] },
  });
  assert.deepEqual(weekCounts(apps), countsOnce);
});

test("the usage report counts foods added on Kitchen and foods the assistant added, each under a kind of its own", async () => {
  const apps = freshApps();
  const newIngredients = [
    { name: "black olives", kind: "fresh", shop: "market" },
    { name: "sesame oil", kind: "staple", shop: "asian-grocer" },
  ];
  await changeAnswer(apps, { newIngredients });
  await changeAnswer(apps, { newIngredients });
  for (const name of ["capers", "Capers"]) {
    await apps.backoffice.request("/kitchen/ingredients", {
      method: "POST",
      headers: { Origin: "http://localhost" },
      body: new URLSearchParams({ name, kind: "staple", shop: "market" }),
    });
  }
  assert.deepEqual(weekCounts(apps), { "ingredient added": 1, "assistant added": 2 });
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

test("a change with anything but two lists of names and one of new ingredients is refused, and changes nothing", async () => {
  const apps = freshApps();
  const refused = [
    "egg",
    ["egg"],
    { putOnHand: "egg" },
    { putOnHand: ["egg", 7] },
    { putOnHand: ["egg"], takeOut: null },
    { putOnHand: ["egg"], quantity: 2 },
    { putOnHand: ["egg"], newIngredients: olives },
    { putOnHand: ["egg"], newIngredients: [{ kind: "fresh", shop: "market" }] },
    { putOnHand: ["egg"], newIngredients: [{ ...olives, kind: "frozen" }] },
    { putOnHand: ["egg"], newIngredients: [{ ...olives, quantity: 2 }] },
  ];
  for (const given of refused) {
    const { result } = await (await apps.post(changeCall(given as object))).json();
    assert.equal(result.isError, true, JSON.stringify(given));
    assert.match(result.content[0].text, /^change_what_is_on_hand takes /);
  }
  assert.deepEqual(await keysOnHand(apps), []);
});

const weekGroupTitles = {
  canCookNow: "Can cook now",
  oneItemAway: "One item away",
  theRest: "The rest",
};
const groupsAnswered = Object.keys(weekGroupTitles) as (keyof typeof weekGroupTitles)[];

async function namesInWeeksGroups({ backoffice }: ReturnType<typeof freshApps>, query = "") {
  const text = await (await backoffice.request(`/week${query}`)).text();
  const [, picker] = text.split('id="picker"');
  return groupsAnswered.map((group) => {
    const [, lines = ""] = picker.split(`<h2>${weekGroupTitles[group]}</h2>`);
    const [section] = lines.split("</section>");
    return [...section.matchAll(/<span class="name">(.*?)<\/span>/g)].map(([, name]) => name);
  });
}

async function namesTheToolGives(apps: ReturnType<typeof freshApps>, given?: object) {
  const answer = await toolAnswer(apps, "what_can_be_cooked", given);
  assert.deepEqual(Object.keys(answer), groupsAnswered);
  return groupsAnswered.map((group) => answer[group].map(({ name }: { name: string }) => name));
}

test("Week and the assistant give the same recipes in the same groups and order, with no limit and within 30 minutes", async () => {
  const apps = freshApps();
  apps.store.setOwned("grater", false, new Date("2026-12-06T18:30:00Z"));
  const putOnHand = ["salt", "cucumber", "rice", "tofu"];
  await changeAnswer(apps, { putOnHand });

  const allGroups = [
    ["Quick cucumber pickle"],
    ["Tofu miso soup", "Plain rice"],
    ["Chicken and cabbage pancake", "Ginger pork rice bowl", "Chicken and vegetable curry"],
  ];
  assert.deepEqual(await namesTheToolGives(apps), allGroups);
  assert.deepEqual(await namesInWeeksGroups(apps), allGroups);

  const groupsWithin30Minutes = [
    ["Quick cucumber pickle"],
    ["Tofu miso soup"],
    ["Chicken and cabbage pancake", "Ginger pork rice bowl"],
  ];
  assert.deepEqual(await namesTheToolGives(apps, { withinMinutes: 30 }), groupsWithin30Minutes);
  assert.deepEqual(await namesInWeeksGroups(apps, "?within=30"), groupsWithin30Minutes);
});

test("a recipe needs an equipment kind whose count is 0, and no longer does once it is 1 or more", async () => {
  const { store, ...apps } = freshApps();
  const curryNeeds = async () => {
    const { theRest } = await toolAnswer({ store, ...apps }, "what_can_be_cooked");
    return theRest.find(({ name }: { name: string }) => name === "Chicken and vegetable curry")
      .notOwned;
  };
  const evening = new Date("2026-12-06T18:30:00Z");
  store.setCount("pot", 0, evening);
  assert.deepEqual(await curryNeeds(), ["pot"]);
  store.setCount("pot", 2, evening);
  assert.deepEqual(await curryNeeds(), []);
});

test("each recipe has its name, time to eating, missing ingredients and what it needs that is not owned, and any whole number of minutes limits them", async () => {
  const apps = freshApps();
  apps.store.setOwned("grater", false, new Date("2026-12-06T18:30:00Z"));
  await changeAnswer(apps, { putOnHand: ["salt", "ginger", "soy sauce", "mirin", "neutral oil"] });
  const pickle = {
    name: "Quick cucumber pickle",
    minutesToEating: 5,
    missing: ["cucumber"],
    notOwned: [],
  };
  const soup = {
    name: "Tofu miso soup",
    minutesToEating: 5,
    missing: ["firm tofu", "miso"],
    notOwned: [],
  };
  const porkBowl = {
    name: "Ginger pork rice bowl",
    minutesToEating: 15,
    missing: ["pork shoulder"],
    notOwned: ["grater"],
  };
  const within = (withinMinutes: number) =>
    toolAnswer(apps, "what_can_be_cooked", { withinMinutes });
  const upTo14Minutes = { canCookNow: [], oneItemAway: [pickle], theRest: [soup] };
  assert.deepEqual(await within(14), upTo14Minutes);
  assert.deepEqual(await within(15), { ...upTo14Minutes, theRest: [soup, porkBowl] });
  assert.deepEqual(await within(1), { canCookNow: [], oneItemAway: [], theRest: [] });
});

function markOptional({ store }: ReturnType<typeof freshApps>, recipeId: string, lineId: string) {
  const recipe = store.recipe(recipeId) ?? assert.fail(recipeId);
  const ingredients = recipe.source.ingredients.map((line) =>
    line.id === lineId ? { ...line, optional: true } : line,
  );
  const marked = { ...recipe, source: { ...recipe.source, ingredients } };
  assert.deepEqual(store.importRecipe(marked), []);
}

test("a recipe that lacks only an optional ingredient can be cooked now, and one that also lacks a needed one is one item away; both name what they go without", async () => {
  const apps = freshApps();
  markOptional(apps, "fixture-cucumber-pickle", "salt");
  markOptional(apps, "fixture-plain-rice", "kombu");
  await changeAnswer(apps, { putOnHand: ["cucumber", "tofu", "miso"] });
  const { canCookNow, oneItemAway } = await toolAnswer(apps, "what_can_be_cooked");
  const pickle = {
    name: "Quick cucumber pickle",
    minutesToEating: 5,
    missing: [],
    goesWithout: ["salt"],
    notOwned: [],
  };
  const soup = { name: "Tofu miso soup", minutesToEating: 5, missing: [], notOwned: [] };
  assert.deepEqual(canCookNow, [pickle, soup]);
  const rice = {
    name: "Plain rice",
    minutesToEating: 45,
    missing: ["short-grain rice"],
    goesWithout: ["kombu"],
    notOwned: [],
  };
  assert.deepEqual(oneItemAway, [rice]);
  assert.deepEqual(await namesInWeeksGroups(apps), await namesTheToolGives(apps));
});

test("fresh food a lapsed session used doesn't count for what can be cooked", async () => {
  const apps = await appsWithLapsedSession();
  const [canCookNow, oneItemAway] = await namesTheToolGives(apps);
  assert.deepEqual([canCookNow, oneItemAway], [[], ["Quick cucumber pickle"]]);
});

test("a limit that is no whole number of minutes is refused", async () => {
  const apps = freshApps();
  for (const given of [
    { withinMinutes: "30" },
    { withinMinutes: 7.5 },
    { withinMinutes: 0 },
    { withinMinutes: null },
    { within: 30 },
    [30],
  ]) {
    const refusal = await refusalText(apps, "what_can_be_cooked", given);
    assert.match(refusal, /^what_can_be_cooked takes /);
  }
});

async function refusalText(apps: ReturnType<typeof freshApps>, name: string, given: unknown) {
  const { result } = await (
    await apps.post(request("tools/call", { name, arguments: given }))
  ).json();
  assert.equal(result.isError, true, JSON.stringify(given));
  return result.content[0].text;
}

async function planOnWeek({ backoffice }: ReturnType<typeof freshApps>) {
  const text = await (await backoffice.request("/week")).text();
  const [, plan = ""] = text.match(/id="plan">(.*?)<\/ol>/s) ?? [];
  return [...plan.matchAll(/<span class="name">(.*?)<\/span>.*?×(\d)/gs)].map(
    ([, name, multiplier]) => `${name} ×${multiplier}`,
  );
}

const plan = (apps: ReturnType<typeof freshApps>, given: object) =>
  toolAnswer(apps, "plan_a_recipe", given);

test("a recipe planned by name or by id, in any letter case, is on Week with the multiplier asked for", async () => {
  const apps = freshApps();
  assert.deepEqual(await plan(apps, { recipe: "ginger PORK  rice bowl", multiplier: 2 }), {
    planned: { name: "Ginger pork rice bowl", multiplier: 2 },
  });
  assert.deepEqual(await plan(apps, { recipe: "Fixture-Plain-Rice", multiplier: 6 }), {
    planned: { name: "Plain rice", multiplier: 6 },
  });
  assert.deepEqual(await plan(apps, { recipe: "tōfu no misoshiru" }), {
    planned: { name: "Tofu miso soup", multiplier: 1 },
  });
  assert.deepEqual(await planOnWeek(apps), [
    "Ginger pork rice bowl ×2",
    "Plain rice ×6",
    "Tofu miso soup ×1",
  ]);
});

test("a dish already planned at ×3 stays at ×3 and leaves the plan on the day it would have, and the answer says it was planned", async () => {
  const apps = freshApps();
  apps.store.planRecipe("fixture-plain-rice", new Date("2026-12-06T18:30:00Z"), 3);
  apps.passSeconds(6 * daySeconds);
  assert.deepEqual(await plan(apps, { recipe: "plain rice", multiplier: 1 }), {
    alreadyPlanned: { name: "Plain rice", multiplier: 3 },
  });
  assert.deepEqual(await planOnWeek(apps), ["Plain rice ×3"]);
  apps.passSeconds(daySeconds);
  assert.deepEqual(await plan(apps, { recipe: "plain rice", multiplier: 2 }), {
    planned: { name: "Plain rice", multiplier: 2 },
  });
  assert.deepEqual(await planOnWeek(apps), ["Plain rice ×2"]);
});

test("a dish whose session has lapsed is planned again", async () => {
  const apps = await appsWithLapsedSession();
  assert.deepEqual(await plan(apps, { recipe: "quick cucumber pickle" }), {
    planned: { name: "Quick cucumber pickle", multiplier: 1 },
  });
  assert.deepEqual(await planOnWeek(apps), ["Quick cucumber pickle ×1"]);
});

test("an unknown recipe and a name two recipes share plan nothing, and the answer says why, with the ids to choose from", async () => {
  const apps = freshApps();
  const rice = apps.store.recipe("fixture-plain-rice") ?? assert.fail("no plain rice");
  apps.store.importRecipe({ ...rice, id: "fixture-plain-rice-again" });

  assert.deepEqual(await plan(apps, { recipe: "dragon stew" }), {
    notPlanned: "no recipe has this name or id",
  });
  assert.deepEqual(await plan(apps, { recipe: "Plain Rice" }), {
    notPlanned: "several recipes have this name: plan one by its id",
    ids: ["fixture-plain-rice", "fixture-plain-rice-again"],
  });
  assert.deepEqual(await planOnWeek(apps), []);
  assert.deepEqual((await plan(apps, { recipe: "fixture-plain-rice" })).planned, {
    name: "Plain rice",
    multiplier: 1,
  });
});

test("a multiplier outside 1 to 6, or no recipe, plans nothing, and the answer says what the tool takes", async () => {
  const apps = freshApps();
  for (const given of [
    ...[0, 7, -1, 1.5, "2", null].map((multiplier) => ({ recipe: "plain rice", multiplier })),
    {},
    { multiplier: 2 },
    { recipe: 7 },
    { recipe: "plain rice", remove: true },
  ]) {
    const refusal = await refusalText(apps, "plan_a_recipe", given);
    assert.match(refusal, /^plan_a_recipe takes .*multiplier from 1 to 6$/);
  }
  assert.deepEqual(await planOnWeek(apps), []);
});

test("the usage report counts dishes the assistant planned apart from the owner's, and not one already planned", async () => {
  const apps = freshApps();
  await apps.backoffice.request("/plan", {
    method: "POST",
    headers: { Origin: "http://localhost" },
    body: new URLSearchParams({ recipe: "fixture-plain-rice", multiplier: "1" }),
  });
  for (const recipe of ["plain rice", "tofu miso soup", "quick cucumber pickle", "dragon stew"]) {
    await plan(apps, { recipe });
  }
  assert.deepEqual(weekCounts(apps), { "recipe planned": 1, "assistant planned": 2 });
});

function saladDocument() {
  return {
    schemaVersion: 2,
    source: {
      name: { romaji: "Kyabetsu sarada", english: "Cabbage salad" },
      reference: { author: "Fixture Site" },
      ingredients: [
        { id: "cabbage", ingredientKey: "cabbage", quantity: 200, unit: "g" },
        { id: "dressing", ingredientKey: "sesame-dressing", quantity: 1, unit: "tbsp" },
      ],
      steps: [{ id: "toss", text: "Toss the cabbage in it", inputs: ["cabbage", "dressing"] }],
      displayOrder: ["toss"],
    },
    additions: { handsOnMinutes: 5 },
  };
}

const dressingChoice = { key: "sesame-dressing", kind: "staple", shop: "asian-grocer" };

async function importOutcomes(apps: ReturnType<typeof freshApps>, ...recipes: object[]) {
  const given = { recipes, newIngredients: [dressingChoice] };
  const { outcomes } = await toolAnswer(apps, "import_recipes", given);
  assert.equal(outcomes.length, recipes.length);
  return outcomes;
}

test("a recipe the assistant imports is held as sent, can be cooked and planned, and its new ingredient joins with the kind and shop given, not on hand", async () => {
  const apps = freshApps();
  apps.store.saveShops(apps.store.shops().map(({ id }) => ({ id, name: `The ${id}` })));
  const { outcomes } = await toolAnswer(apps, "import_recipes", {
    recipes: [saladDocument()],
    newIngredients: [{ ...dressingChoice, shop: "the ASIAN-grocer" }],
  });
  const { id, ...named } = outcomes[0].imported;
  assert.deepEqual(named, {
    name: "Cabbage salad",
    newIngredients: [{ name: "sesame dressing", kind: "staple", shop: "The asian-grocer" }],
  });
  assert.deepEqual(apps.store.recipe(id), { ...saladDocument(), id });
  assert.deepEqual(apps.store.ingredient("sesame-dressing")?.owner, {
    staple: true,
    shop: "asian-grocer",
  });
  const onKitchen = await apps.backoffice.request("/kitchen/ingredients/sesame-dressing");
  const form = await onKitchen.text();
  assert.match(form, /value="staple" selected/);
  assert.match(form, /value="asian-grocer" selected>The asian-grocer</);
  assert.ok((await onHandAnswer(apps)).notOnHand.includes("sesame dressing"));
  await changeAnswer(apps, { putOnHand: ["cabbage", "sesame dressing"] });
  const { canCookNow } = await toolAnswer(apps, "what_can_be_cooked");
  assert.deepEqual(canCookNow, [
    { name: "Cabbage salad", minutesToEating: 5, missing: [], notOwned: [] },
  ]);
  assert.deepEqual(await plan(apps, { recipe: id }), {
    planned: { name: "Cabbage salad", multiplier: 1 },
  });
});

test("a document imported twice, in one call or in two, joins once, and the answer says it was held", async () => {
  const apps = freshApps();
  const recipeCount = apps.store.recipes().length;
  const [{ imported }, again] = await importOutcomes(apps, saladDocument(), saladDocument());
  const alreadyHeld = { name: "Cabbage salad", id: imported.id };
  assert.deepEqual(again, { alreadyHeld });
  assert.deepEqual(await importOutcomes(apps, saladDocument()), [{ alreadyHeld }]);
  assert.deepEqual(await importOutcomes(apps, { ...saladDocument(), id: imported.id }), [
    { alreadyHeld },
  ]);
  assert.equal(apps.store.recipes().length, recipeCount + 1);
});

test("a changed document that names a held recipe's id changes nothing, and without the id it joins beside it", async () => {
  const apps = freshApps();
  const [{ imported }] = await importOutcomes(apps, saladDocument());
  const changed = saladDocument();
  changed.source.ingredients[0].quantity = 400;
  const [refused] = await importOutcomes(apps, { ...changed, id: imported.id });
  assert.deepEqual(refused, {
    notImported: [
      "evey holds a recipe with this id, and only the owner can correct it, on Recipes",
    ],
  });
  assert.deepEqual(apps.store.recipe(imported.id), { ...saladDocument(), id: imported.id });

  const [{ imported: beside }] = await importOutcomes(apps, changed);
  assert.notEqual(beside.id, imported.id);
  assert.deepEqual(await plan(apps, { recipe: "cabbage salad" }), {
    notPlanned: "several recipes have this name: plan one by its id",
    ids: [imported.id, beside.id],
  });
});

test("a document sent again after the owner corrected its recipe is held under its name now, and the correction stays", async () => {
  const apps = freshApps();
  const [{ imported }] = await importOutcomes(apps, saladDocument());
  const held = apps.store.recipe(imported.id) ?? assert.fail("not held");
  const corrected = structuredClone(held);
  corrected.source.name.english = "Sesame cabbage salad";
  const evening = new Date("2026-12-06T18:30:00Z");
  const correction = { recipe: corrected, newIngredients: [] };
  assert.equal(apps.store.approveRecipe(correction, evening, contentHash(held)), undefined);
  assert.deepEqual(await importOutcomes(apps, saladDocument()), [
    { alreadyHeld: { name: "Sesame cabbage salad", id: imported.id } },
  ]);
  assert.deepEqual(apps.store.recipe(imported.id), corrected);
});

function slawDocument() {
  const slaw = saladDocument();
  slaw.source.name.english = "Cabbage slaw";
  return slaw;
}

test("a recipe the owner approves while the assistant's import measures it joins once", async () => {
  const apps = freshApps();
  const { store, drawing } = apps;
  const recipeCount = store.recipes().length;
  drawing.before = () => {
    const read = readPastedRecipe(JSON.stringify(saladDocument()), store);
    if ("problems" in read) assert.fail(read.problems.join());
    store.approveRecipe(read, new Date("2026-12-06T18:30:00Z"));
  };
  const [{ alreadyHeld }] = await importOutcomes(apps, saladDocument());
  assert.equal(alreadyHeld.name, "Cabbage salad");
  assert.equal(store.recipes().length, recipeCount + 1);
  assert.deepEqual(weekCounts(apps), { "recipe imported": 1 });
});

test("an ingredient that joins while an import that brings it is measured stays as it is", async () => {
  const apps = freshApps();
  const { store, drawing } = apps;
  const owner = { staple: false, shop: "market" };
  const dressing = { key: "sesame-dressing", name: "goma dressing", owner };
  drawing.before = () => store.putIngredient(dressing);
  const [{ imported }] = await importOutcomes(apps, saladDocument());
  assert.deepEqual(imported.newIngredients, [
    { name: "goma dressing", kind: "fresh", shop: "market" },
  ]);
  assert.deepEqual(store.ingredient("sesame-dressing"), dressing);
});

const notFinished =
  "evey couldn't finish checking this one, and nothing of it joined: send it again on its own";

test("a recipe evey fails to check is told so, and the others of its call keep their outcomes", async () => {
  const apps = freshApps();
  const failing = saladDocument();
  failing.source.steps[0].text = "Shred it all";
  apps.drawing.before = (screen) => {
    if (screen.includes("Shred it all")) throw new Error("the browser is gone");
  };
  const documents = [saladDocument(), failing, slawDocument()];
  const [salad, failed, slaw] = await importOutcomes(apps, ...documents);
  assert.equal(salad.imported.name, "Cabbage salad");
  assert.deepEqual(failed, { notImported: [notFinished] });
  assert.equal(slaw.imported.name, "Cabbage slaw");
});

test("an import may start drawing for 45 seconds, and what it had no time for can be sent again", async () => {
  const apps = freshApps();
  const { drawing, passSeconds } = apps;
  drawing.before = () => passSeconds(16);
  assert.deepEqual(await importOutcomes(apps, saladDocument()), [{ notImported: [notFinished] }]);
  // Each of these recipes takes four drawings, the fourth of them 45 seconds in.
  drawing.before = () => passSeconds(15);
  const [salad, slaw] = await importOutcomes(apps, saladDocument(), slawDocument());
  assert.equal(salad.imported.name, "Cabbage salad");
  assert.deepEqual(slaw, { notImported: [notFinished] });
  drawing.before = () => {};
  const again = await importOutcomes(apps, saladDocument(), slawDocument());
  assert.deepEqual(again.flatMap(Object.keys), ["alreadyHeld", "imported"]);
});

test("a link whose check of the recipes runs out of time changes nothing, and the answer says so", async () => {
  const apps = freshApps();
  apps.drawing.before = () => apps.passSeconds(46);
  const names = { nameThatStays: "honey", otherName: "ketchup" };
  assert.deepEqual(await toolAnswer(apps, "link_two_names", names), {
    notLinked: "evey couldn't finish checking that its recipes still fit the terminal",
  });
  assert.equal(apps.store.shownKey("ketchup"), "ketchup");
});

test("a second import is refused while one is under way, and accepted after it", async () => {
  const apps = freshApps();
  const [[salad], [slaw]] = await Promise.all([
    importOutcomes(apps, saladDocument()),
    importOutcomes(apps, slawDocument()),
  ]);
  assert.equal(salad.imported.name, "Cabbage salad");
  assert.deepEqual(slaw, {
    notImported: ["evey is still checking the recipes sent before: send this one again after that"],
  });
  const [{ imported }] = await importOutcomes(apps, slawDocument());
  assert.equal(imported.name, "Cabbage slaw");
});

async function problemsInReview({ backoffice }: ReturnType<typeof freshApps>, document: object) {
  const response = await backoffice.request("/recipes/review", {
    method: "POST",
    headers: { Origin: "http://localhost" },
    body: new URLSearchParams({ pasted: JSON.stringify(document) }),
  });
  assert.equal(response.status, 400);
  const [, list = ""] =
    (await response.text()).match(/can't be approved yet:<\/p>\s*<ul>(.*?)<\/ul>/s) ?? [];
  return [...list.matchAll(/<li>(.*?)<\/li>/gs)].map(([, problem]) => problem);
}

test("a document review would stop changes nothing, and each of its problems is told as review tells it", async () => {
  const apps = freshApps();
  const lacking = saladDocument();
  lacking.source.steps[0].inputs.pop();
  Reflect.deleteProperty(lacking.additions, "handsOnMinutes");
  const excluded = saladDocument();
  excluded.source.ingredients[1].ingredientKey = "crab-paste";
  const tooLong = saladDocument();
  tooLong.source.steps[0].text = "toss it gently ".repeat(70).trim();
  const held = () => [apps.store.recipes(), apps.store.ingredients()];
  const heldBefore = held();
  const expected = [
    /^each ingredient line used once: dressing$/,
    /^no excluded food: crab in ingredient line dressing$/,
    /^too long for the terminal, split it in two: step toss$/,
    /^schemaVersion: should be 2$/,
  ];
  const documents = [lacking, excluded, tooLong, { ...saladDocument(), schemaVersion: 1 }];
  const outcomes = await importOutcomes(apps, ...documents);
  for (const [index, { notImported }] of outcomes.entries()) {
    assert.match(notImported[0], expected[index]);
    assert.deepEqual(notImported, await problemsInReview(apps, documents[index]));
  }
  assert.equal(outcomes[0].notImported.length, 2);
  assert.deepEqual(held(), heldBefore);
});

test("each recipe of a call has its own outcome, in the order sent, and a later one uses what an earlier one brought", async () => {
  const apps = freshApps();
  const broken = { ...saladDocument(), additions: {} };
  const outcomes = await importOutcomes(apps, saladDocument(), broken, slawDocument());
  assert.deepEqual(outcomes.flatMap(Object.keys), ["imported", "notImported", "imported"]);
  assert.deepEqual(outcomes[0].imported.newIngredients, [
    { name: "sesame dressing", kind: "staple", shop: "asian-grocer" },
  ]);
  assert.deepEqual(outcomes[1].notImported, ["additions.handsOnMinutes: missing"]);
  assert.equal(outcomes[2].imported.name, "Cabbage slaw");
  assert.deepEqual(outcomes[2].imported.newIngredients, []);
});

test("no recipe, more than five, or one that is no document imports nothing, and the answer says what the tool takes", async () => {
  const apps = freshApps();
  const recipesBefore = apps.store.recipes();
  for (const given of [
    {},
    { recipes: [] },
    { recipes: saladDocument() },
    { recipes: Array(6).fill(saladDocument()) },
    { recipes: [saladDocument(), JSON.stringify(saladDocument())] },
    { recipes: [saladDocument(), null] },
    { recipes: [[saladDocument()]] },
    { recipes: [saladDocument()], replace: true },
    { newIngredients: [dressingChoice] },
    ...[
      dressingChoice,
      ["sesame-dressing"],
      [{ kind: "staple", shop: "asian-grocer" }],
      [{ key: "sesame-dressing", shop: "asian-grocer" }],
      [{ ...dressingChoice, kind: "frozen" }],
      [{ ...dressingChoice, shop: 1 }],
      [{ ...dressingChoice, name: "goma dressing" }],
    ].map((newIngredients) => ({ recipes: [saladDocument()], newIngredients })),
  ]) {
    const refusal = await refusalText(apps, "import_recipes", given);
    assert.match(refusal, /^import_recipes takes .*1 to 5 recipe documents/);
  }
  assert.deepEqual(apps.store.recipes(), recipesBefore);
});

function eggDocument() {
  const egg = saladDocument();
  egg.source.name.english = "Egg salad";
  egg.source.ingredients[1].ingredientKey = "egg";
  return egg;
}

test("a new ingredient with no choice, or a shop evey doesn't have, stops its recipe only, and the answer says what to give", async () => {
  const apps = freshApps();
  const ingredientsBefore = apps.store.ingredients();
  const shopNames = apps.store.shops().map(({ name }) => name);
  assert.ok(shopNames.length > 1);
  const unsettled = [
    undefined,
    [],
    [{ ...dressingChoice, key: "dressing" }],
    [{ key: "sesame-dressing", kind: "staple" }],
    [{ ...dressingChoice, shop: "bakery" }],
  ];
  for (const newIngredients of unsettled) {
    const { outcomes } = await toolAnswer(apps, "import_recipes", {
      recipes: [saladDocument(), eggDocument()],
      ...(newIngredients && { newIngredients }),
    });
    assert.deepEqual(outcomes[0], {
      notImported: [
        `new ingredient sesame-dressing: give its kind and shop in newIngredients, the shop one of ${shopNames.join(", ")}`,
      ],
    });
    assert.ok(outcomes[1].imported ?? outcomes[1].alreadyHeld);
  }
  assert.deepEqual(apps.store.ingredients(), ingredientsBefore);
});

test("a choice for an ingredient evey holds changes nothing", async () => {
  const apps = freshApps();
  const eggBefore = apps.store.ingredient("egg");
  assert.equal(eggBefore?.owner?.staple, false);
  const { outcomes } = await toolAnswer(apps, "import_recipes", {
    recipes: [eggDocument()],
    newIngredients: [{ key: "egg", kind: "staple", shop: "asian-grocer" }],
  });
  assert.deepEqual(outcomes[0].imported.newIngredients, []);
  assert.deepEqual(apps.store.ingredient("egg"), eggBefore);
});

test("a recipe imported after its ingredient was put on hand counts it as on hand, on Week and for the assistant, and leaves its kind and shop as they were", async () => {
  const apps = freshApps();
  await changeAnswer(apps, {
    putOnHand: ["cabbage"],
    newIngredients: [{ name: "sesame dressing", kind: "fresh", shop: "market" }],
  });
  const addedBefore = apps.store.ingredient("sesame-dressing");
  assert.deepEqual(addedBefore?.owner, { staple: false, shop: "market" });
  const [{ imported }] = await importOutcomes(apps, saladDocument());
  assert.deepEqual(imported.newIngredients, []);
  assert.deepEqual(apps.store.ingredient("sesame-dressing"), addedBefore);
  const { canCookNow } = await toolAnswer(apps, "what_can_be_cooked");
  assert.deepEqual(
    canCookNow.map(({ name }: { name: string }) => name),
    ["Cabbage salad"],
  );
  assert.deepEqual((await namesInWeeksGroups(apps))[0], ["Cabbage salad"]);
});

test("with no shops on Kitchen, a new ingredient joins with none, and the rules name none", async () => {
  const apps = freshApps(openStore(join(temporaryDirectory, "no-shops.sqlite")));
  const keys = ["cabbage", "sesame-dressing"];
  const { outcomes: undecided } = await toolAnswer(apps, "import_recipes", {
    recipes: [saladDocument()],
  });
  assert.deepEqual(undecided, [
    { notImported: keys.map((key) => `new ingredient ${key}: give its kind in newIngredients`) },
  ]);
  const { outcomes } = await toolAnswer(apps, "import_recipes", {
    recipes: [saladDocument()],
    newIngredients: keys.map((key) => ({ key, kind: "fresh" })),
  });
  assert.deepEqual(outcomes[0].imported.newIngredients, [
    { name: "cabbage", kind: "fresh" },
    { name: "sesame dressing", kind: "fresh" },
  ]);
  assert.deepEqual(apps.store.ingredient("cabbage")?.owner, { staple: false });
  assert.doesNotMatch((await rulesTold(apps)).split("THE SOURCE'S PART")[0], /shop/);
});

test("the usage report counts recipes the assistant imported apart from the owner's, and only those that joined", async () => {
  const apps = freshApps();
  await importOutcomes(apps, saladDocument(), saladDocument(), { schemaVersion: 1 });
  assert.deepEqual(weekCounts(apps), { "assistant imported": 1 });
});

async function rulesTold(apps: ReturnType<typeof freshApps>): Promise<string> {
  return (await toolAnswer(apps, "how_to_write_a_recipe")).rules;
}

async function rulesInPrompt(apps: ReturnType<typeof freshApps>): Promise<string> {
  const page = await (await apps.backoffice.request("/recipes/add")).text();
  const [, shared = assert.fail("no rules in the prompt")] =
    page.match(/(THE SOURCE&#39;S PART[\s\S]*?)\n\nTHE RECIPE\n/) ?? [];
  return shared
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

test("the assistant is told the rules Add a recipe's prompt gives, and to send the documents instead of answering with one", async () => {
  const apps = freshApps();
  const sharedText = await rulesInPrompt(apps);
  const rules = await rulesTold(apps);
  assert.ok(rules.endsWith(sharedText));
  const opening = rules.slice(0, -sharedText.length);
  assert.match(opening, /import_recipes/);
  assert.match(opening, /never fill in a recipe from memory/);
  assert.doesNotMatch(opening, /nothing else/);
  assert.ok(rules.includes("\nsoy-sauce: soy sauce\n"));
  assert.ok(rules.includes(`${apps.store.excludedFoods().join(", ")}.`));
});

test("the prompt and the assistant's rules ask for one utensil per entry in the same words, and for no dish category or session ordering", async () => {
  const apps = freshApps();
  const page = await (await apps.backoffice.request("/recipes/add")).text();
  const rules = await rulesTold(apps);
  for (const dropped of ["category", "sessionOrdering"]) {
    assert.ok(!page.includes(dropped), `${dropped} in the prompt`);
    assert.ok(!rules.includes(dropped), `${dropped} in the rules`);
  }
  const utensilRule =
    /^- utensils .*one item per entry.*never two as alternatives.*only what the dish can't be made without\.$/m;
  const [inRules = assert.fail("no utensil rule")] = rules.match(utensilRule) ?? [];
  assert.equal((await rulesInPrompt(apps)).match(utensilRule)?.[0], inRules);
});

test("the rules follow a new ingredient and a food allowed again, and name the shops as Kitchen does", async () => {
  const apps = freshApps();
  assert.doesNotMatch(await rulesTold(apps), /sesame-dressing/);
  await importOutcomes(apps, saladDocument());
  assert.match(await rulesTold(apps), /^sesame-dressing: sesame dressing$/m);
  for (const food of apps.store.excludedFoods()) apps.store.allowFood(food);
  const rules = await rulesTold(apps);
  assert.doesNotMatch(rules, /FOODS I DON'T EAT/);
  const shopNames = apps.store.shops().map(({ name }) => name);
  assert.ok(rules.includes(`shop, always needed, is one of ${shopNames.join(", ")}`));
  const [first, ...others] = apps.store.shops();
  apps.store.saveShops([{ ...first, name: "Corner shop" }, ...others]);
  assert.match(await rulesTold(apps), /shop, always needed, is one of Corner shop, /);
});

test("the example in the rules can be imported", async () => {
  const apps = freshApps();
  const [, example = ""] = (await rulesTold(apps)).match(/AN EXAMPLE\n([\s\S]*)$/) ?? [];
  const [{ imported }] = await importOutcomes(apps, JSON.parse(example));
  assert.equal(imported.name, "Ginger pork rice bowl");
});

const allowedFields = [
  ...["onHand", "notOnHand"],
  ...["putOnHand", "takenOut", "flaggedOut", "alreadySo", "alwaysOnHand"],
  ...["notApplied", "unknown", "fitsSeveral", "ingredients", "inBothLists", "toAdd"],
  ...["canCookNow", "oneItemAway", "theRest", "minutesToEating", "missing", "notOwned"],
  "goesWithout",
  ...["planned", "alreadyPlanned", "multiplier", "notPlanned", "ids"],
  ...["rules", "outcomes", "imported", "newIngredients", "alreadyHeld", "notImported", "id"],
  ...["kind", "shop"],
  ...["linked", "otherNames", "notLinked", "separated", "notSeparated"],
  ...["set", "notSet", "withoutCatalanName", "withoutSpanishName", "catalanName", "spanishName"],
  "name",
];

function fieldsIn(answer: unknown): string[] {
  if (typeof answer !== "object" || answer === null) return [];
  const fields = Array.isArray(answer) ? [] : Object.keys(answer);
  return [...fields, ...Object.values(answer).flatMap(fieldsIn)];
}

const localNames = { catalanName: "nom", spanishName: "nombre" };

// Every tool, with each kind of answer it has.
async function everyAnswer(apps: ReturnType<typeof freshApps>) {
  const changedRice = { ...saladDocument(), id: "fixture-plain-rice" };
  const calls: [string, object][] = [
    ["change_what_is_on_hand", { putOnHand: ["egg", "salt", "water", "tofu"], takeOut: ["miso"] }],
    ["change_what_is_on_hand", { putOnHand: ["egg", "eggz", "rice"], takeOut: ["rice"] }],
    [
      "change_what_is_on_hand",
      {
        putOnHand: ["capers"],
        newIngredients: [{ name: "olives", kind: "fresh", shop: "market", ...localNames }],
      },
    ],
    ["set_local_names", { ingredients: ["miso", "eggz"].map((name) => ({ name, ...localNames })) }],
    ["link_two_names", { nameThatStays: "ketchup", otherName: "honey" }],
    ["link_two_names", { nameThatStays: "ketchup", otherName: "honey" }],
    ["separate_two_names", { otherName: "honey" }],
    ["separate_two_names", { otherName: "honey" }],
    ["link_two_names", { nameThatStays: "garlic", otherName: "ginger" }],
    ["what_is_on_hand", {}],
    ["what_can_be_cooked", {}],
    ["plan_a_recipe", { recipe: "tofu miso soup", multiplier: 2 }],
    ["plan_a_recipe", { recipe: "tofu miso soup" }],
    ["plan_a_recipe", { recipe: "plain rice" }],
    ["plan_a_recipe", { recipe: "dragon stew" }],
    ["how_to_write_a_recipe", {}],
    ["import_recipes", { recipes: [saladDocument()] }],
    [
      "import_recipes",
      {
        recipes: [saladDocument(), saladDocument(), {}, changedRice],
        newIngredients: [dressingChoice],
      },
    ],
  ];
  const { result } = await (await apps.post(request("tools/list"))).json();
  assert.deepEqual(
    [...new Set(calls.map(([name]) => name))].sort(),
    result.tools.map(({ name }: { name: string }) => name).sort(),
  );
  const answers = [];
  for (const [name, given] of calls) answers.push(await toolAnswer(apps, name, given));
  return answers;
}

function appsWithMarkedRecipes() {
  const apps = freshApps();
  const quantity = 7919;
  for (const { source, additions, ...recipe } of apps.store.recipes()) {
    const marked = {
      ...recipe,
      source: {
        ...source,
        ingredients: source.ingredients.map((line) => ({
          ...line,
          quantity,
          note: "secret",
          optional: line.id === "kombu",
        })),
        steps: source.steps.map((step) => ({ ...step, text: "secret", doneCue: "secret" })),
        notes: ["secret"],
      },
      additions: {
        ...additions,
        keepTime: { days: quantity, note: "secret" },
        servings: quantity,
        airFryerNote: "secret",
        traditionalVersion: "secret",
        tip: "secret",
        adaptation: "secret",
      },
    };
    assert.deepEqual(apps.store.importRecipe(marked), []);
    if (recipe.id === "fixture-plain-rice") {
      apps.store.importRecipe({ ...marked, id: "fixture-plain-rice-again" });
    }
  }
  return apps;
}

test("no tool answers with a field that is not allowed, a quantity, a step's text or a note", async () => {
  const answers = await everyAnswer(appsWithMarkedRecipes());
  const unexpected = answers.flatMap(fieldsIn).filter((field) => !allowedFields.includes(field));
  assert.deepEqual(unexpected, []);
  assert.doesNotMatch(JSON.stringify(answers), /secret|7919/);
});

test("no tool takes a dish off the plan, or changes a shop, a setting, or a recipe or ingredient evey holds, except for an ingredient's local names, and that a link shows one ingredient instead of two", async () => {
  const apps = appsWithMarkedRecipes();
  const { store } = apps;
  store.planRecipe("fixture-cucumber-pickle", new Date("2026-12-06T18:30:00Z"), 4);
  store.setOwned("grater", false, new Date("2026-12-06T18:30:00Z"));
  const recipeIds = store.recipes().map(({ id }) => id);
  const ingredientKeys = store.ingredients().map(({ key }) => key);
  const heldAsIs = () => ({
    recipes: recipeIds.map(store.recipe),
    ingredients: ingredientKeys.map(store.ingredientWithKey),
    shops: store.shops(),
    defaults: store.defaults(),
    excludedFoods: store.excludedFoods(),
    graterOwned: store.isOwned("grater"),
  });
  const heldBefore = heldAsIs();
  await everyAnswer(apps);
  const ingredients = heldBefore.ingredients.map((held) =>
    held?.key === "miso" ? { ...held, ...localNames } : held,
  );
  assert.deepEqual(heldAsIs(), { ...heldBefore, ingredients });
  const keysAfter = store.ingredients().map(({ key }) => key);
  assert.deepEqual(
    ingredientKeys.filter((key) => !keysAfter.includes(key)),
    ["ginger"],
  );
  assert.equal(store.recipes().length, recipeIds.length + 1);
  assert.deepEqual(await planOnWeek(apps), ["Quick cucumber pickle ×4", "Tofu miso soup ×2"]);
});
