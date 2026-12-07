import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { backUp, dumpStore, lastBackup, setUpBackup } from "./backup.ts";
import { openLiveOrFixtureStore } from "./store.ts";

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
