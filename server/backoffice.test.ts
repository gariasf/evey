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
const fixedNow = new Date("2026-12-06T18:30:00Z");
const dayMs = 24 * 60 * 60 * 1000;
let lastBackup: Date | undefined;
const { backoffice } = createApp(
  renderer,
  store,
  () => fixedNow,
  () => lastBackup,
);
after(async () => {
  await renderer.close();
  store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

function postPlan(fields: Record<string, string>) {
  return backoffice.request("/plan", {
    method: "POST",
    headers: { Origin: "http://localhost" },
    body: new URLSearchParams(fields),
  });
}

function planned() {
  const plan = store.plan();
  return plan && { recipeId: plan.recipe.id, multiplier: plan.multiplier };
}

test("the backoffice app answers its home page at /", async () => {
  const response = await backoffice.request("/");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
});

test("GET / lists every recipe by name, with its batch rating and source link", async () => {
  const page = await (await backoffice.request("/")).text();
  const recipes = store
    .recipes()
    .sort((first, second) => first.source.name.english.localeCompare(second.source.name.english));
  const positions = recipes.map((recipe) => page.indexOf(recipe.source.name.english));
  assert.ok(
    positions.every((position, index) => position > (positions[index - 1] ?? 0)),
    "sorted by name",
  );
  for (const { source, additions } of recipes) {
    assert.ok(page.includes(source.name.romaji), source.name.romaji);
    assert.ok(page.includes(`href="${source.reference.video}"`), source.reference.video);
    assert.ok(additions.batchRating && page.includes(additions.batchRating), source.name.english);
  }
});

test("GET /?filter= lists only the recipes whose name contains it, case ignored", async () => {
  const page = await (await backoffice.request("/?filter=PLAIN")).text();
  assert.ok(page.includes("Plain rice"));
  assert.ok(!page.includes("Ginger pork rice bowl"));
});

test("posting a plan at ×2 replaces the plan, logs one plan set and goes back to the list", async () => {
  assert.equal(store.setPlan("fixture-plain-rice", fixedNow), true);
  const inputsBefore = store.inputsSince(new Date(0)).length;
  const response = await postPlan({ recipe: "fixture-ginger-pork-bowl", multiplier: "2" });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/");
  assert.deepEqual(planned(), { recipeId: "fixture-ginger-pork-bowl", multiplier: 2 });
  assert.equal(store.inputsSince(new Date(0)).length, inputsBefore + 1);
});

test("a multiplier outside 1–6, a fractional one or an unknown recipe is refused and leaves the plan as it was", async () => {
  assert.equal(store.setPlan("fixture-plain-rice", fixedNow, 3), true);
  const refused: Record<string, string>[] = [
    { recipe: "fixture-ginger-pork-bowl", multiplier: "0" },
    { recipe: "fixture-ginger-pork-bowl", multiplier: "7" },
    { recipe: "fixture-ginger-pork-bowl", multiplier: "1.5" },
    { recipe: "fixture-ginger-pork-bowl", multiplier: "two" },
    { recipe: "fixture-ginger-pork-bowl" },
    { recipe: "no-such-recipe", multiplier: "2" },
  ];
  for (const fields of refused) {
    assert.equal((await postPlan(fields)).status, 400, JSON.stringify(fields));
    assert.deepEqual(planned(), { recipeId: "fixture-plain-rice", multiplier: 3 });
  }
});

test("a plan posted from another site is refused", async () => {
  assert.equal(store.setPlan("fixture-plain-rice", fixedNow), true);
  const response = await backoffice.request("/plan", {
    method: "POST",
    headers: { Origin: "https://elsewhere.example" },
    body: new URLSearchParams({ recipe: "fixture-ginger-pork-bowl", multiplier: "2" }),
  });
  assert.equal(response.status, 403);
  assert.deepEqual(planned(), { recipeId: "fixture-plain-rice", multiplier: 1 });
});

test("a plan posted from the same host over the Umbrel's HTTPS is saved", async () => {
  assert.equal(store.setPlan("fixture-plain-rice", fixedNow), true);
  const response = await backoffice.request("http://umbrel.local:8023/plan", {
    method: "POST",
    headers: { Origin: "https://umbrel.local:8023" },
    body: new URLSearchParams({ recipe: "fixture-ginger-pork-bowl", multiplier: "2" }),
  });
  assert.equal(response.status, 303);
  assert.deepEqual(planned(), { recipeId: "fixture-ginger-pork-bowl", multiplier: 2 });
});

test("the backoffice app answers 404 for /terminal", async () => {
  assert.equal((await backoffice.request("/terminal", { method: "POST" })).status, 404);
  assert.equal((await backoffice.request("/terminal")).status, 404);
});

test("GET / warns once the last backup is 3 days old", async () => {
  const warned = async (ageMs: number | undefined) => {
    lastBackup = ageMs === undefined ? undefined : new Date(fixedNow.getTime() - ageMs);
    return (await (await backoffice.request("/")).text()).includes('role="alert"');
  };
  assert.equal(await warned(2 * dayMs), false);
  assert.equal(await warned(3 * dayMs), true);
  assert.equal(await warned(undefined), true);
});
