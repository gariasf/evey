import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { backUp, dumpStore, lastBackup, setUpBackup } from "./backup.ts";
import { openLiveOrFixtureStore, restoreStore, storeCounts } from "./store.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-backup-"));
const dataDirectory = join(temporaryDirectory, "data");
const storePath = join(dataDirectory, "live.sqlite");
const remote = join(temporaryDirectory, "remote.git");
const store = openLiveOrFixtureStore(undefined, storePath);
store.recordFrame("frame-1", { home: true });
after(() => {
  store.close();
  rmSync(temporaryDirectory, { recursive: true });
});

function commitsOnRemote() {
  return Number(
    execFileSync("git", ["-C", remote, "rev-list", "--count", "main"], { encoding: "utf8" }),
  );
}

function rowsOf(path: string, table: string) {
  return execFileSync("sqlite3", [path, `SELECT * FROM ${table} ORDER BY 1`], { encoding: "utf8" });
}

test("the dump holds every table but frames", async () => {
  const dump = await dumpStore(storePath);
  const tables = execFileSync(
    "sqlite3",
    [storePath, "SELECT name FROM sqlite_schema WHERE type = 'table'"],
    { encoding: "utf8" },
  )
    .split("\n")
    .filter((name) => name !== "");
  assert.ok(tables.includes("frames"));
  for (const table of tables.filter((name) => name !== "frames")) {
    assert.match(dump, new RegExp(`CREATE TABLE ${table} `), table);
  }
  assert.doesNotMatch(dump, /frames/);
});

test("two dumps of an unchanged store are byte-identical", async () => {
  assert.equal(await dumpStore(storePath), await dumpStore(storePath));
});

test("the push commits a changed dump once, and records each success", async () => {
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", remote]);
  await setUpBackup(dataDirectory, remote);
  assert.equal(lastBackup(dataDirectory), undefined);

  const firstNight = new Date("2026-12-07T03:00:00Z");
  assert.equal(await backUp(storePath, firstNight), "pushed");
  assert.equal(commitsOnRemote(), 1);
  assert.deepEqual(lastBackup(dataDirectory), firstNight);

  const secondNight = new Date("2026-12-08T03:00:00Z");
  store.recordFrame("frame-2", { home: true });
  assert.equal(await backUp(storePath, secondNight), "unchanged");
  assert.equal(commitsOnRemote(), 1);
  assert.deepEqual(lastBackup(dataDirectory), secondNight);

  store.logInput("plan set", secondNight);
  assert.equal(await backUp(storePath, new Date("2026-12-09T03:00:00Z")), "pushed");
  assert.equal(commitsOnRemote(), 2);
});

test("a garbled last-backup file reads as no backup", () => {
  writeFileSync(join(dataDirectory, "last-backup"), "garbled");
  assert.equal(lastBackup(dataDirectory), undefined);
});

test("a dump restored into a fresh store has the same rows in every dumped table, and an empty frames table", async () => {
  const evening = new Date("2026-12-07T19:00:00Z");
  store.mintToken();
  store.planRecipe("fixture-plain-rice", evening);
  const progress = { recipeId: "fixture-plain-rice", stepsDone: ["rinse"], roundsDone: 0 };
  store.saveSession({ ...progress, idleFrom: evening, timers: [] });
  store.pushTrail({ undoes: "step done", ...progress, timers: [] });
  store.saveOpened({ screen: "session start", recipeId: "fixture-plain-rice" });
  store.addLeftoverByHand({ dish: "Fixture soup" }, evening);
  store.putOnHand("cabbage", "2026-12-07");
  store.putOnHand("soy-sauce", "2026-12-07");
  store.takeOut("soy-sauce");
  const restoredPath = join(temporaryDirectory, "fresh", "live.sqlite");
  restoreStore(await dumpStore(storePath), restoredPath);
  const tables = execFileSync(
    "sqlite3",
    [storePath, "SELECT name FROM sqlite_schema WHERE type = 'table' AND name != 'frames'"],
    { encoding: "utf8" },
  )
    .split("\n")
    .filter((name) => name !== "");
  assert.ok(tables.includes("leftovers"));
  for (const table of tables) {
    assert.notEqual(rowsOf(storePath, table), "", `${table} holds rows to restore`);
    assert.equal(rowsOf(restoredPath, table), rowsOf(storePath, table), table);
  }
  assert.notEqual(rowsOf(storePath, "frames"), "");
  assert.equal(rowsOf(restoredPath, "frames"), "");
});

test("restore refuses a path that already holds a store, and leaves that store as it was", async () => {
  const before = readFileSync(storePath);
  assert.throws(() => restoreStore("", storePath), /already holds a store/);
  assert.deepEqual(readFileSync(storePath), before);
});

test("a dump that fails to load leaves no store behind, so the server can't open half of one", () => {
  const restoredPath = join(temporaryDirectory, "failed", "live.sqlite");
  const failing =
    "BEGIN TRANSACTION;\nCREATE TABLE recipes (id TEXT);\nINSERT INTO nowhere VALUES(1);\nCOMMIT;\n";
  assert.throws(() => restoreStore(failing, restoredPath), /nowhere/);
  assert.equal(existsSync(restoredPath), false);
});

test("the drill counts a store's recipes, leftovers and vocabulary entries", () => {
  const countedPath = join(temporaryDirectory, "counted", "live.sqlite");
  const counted = openLiveOrFixtureStore(undefined, countedPath);
  counted.addLeftoverByHand({ dish: "Fixture soup" }, new Date("2026-12-07T19:00:00Z"));
  counted.close();
  const fixtureDirectory = new URL("../fixtures/store/", import.meta.url);
  assert.deepEqual(storeCounts(countedPath), {
    recipes: readdirSync(new URL("recipes/", fixtureDirectory)).length,
    leftovers: 1,
    vocabulary: JSON.parse(readFileSync(new URL("vocabulary.json", fixtureDirectory), "utf8"))
      .length,
  });
});

test("a dump that stops before its COMMIT, rolls back or is empty restores nothing", () => {
  const restoredPath = join(temporaryDirectory, "incomplete", "live.sqlite");
  const begun = "PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nCREATE TABLE recipes (id TEXT);\n";
  for (const dump of [begun, `${begun}ROLLBACK; -- due to errors\n`, ""]) {
    assert.throws(() => restoreStore(dump, restoredPath), /COMMIT/, JSON.stringify(dump));
    assert.equal(existsSync(restoredPath), false, JSON.stringify(dump));
  }
});
