import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { openLiveOrFixtureStore, openStore } from "./store.ts";
import { usageReport } from "./usage.ts";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "evey-usage-"));
after(() => rmSync(temporaryDirectory, { recursive: true }));

const fixedNow = new Date("2026-12-06T12:00:00Z");
const daysBefore = (days: number) => new Date(fixedNow.getTime() - days * 24 * 60 * 60 * 1000);

test("the usage report prints one row per week, oldest first, and one column per kind, plan set among them", () => {
  const store = openStore(join(temporaryDirectory, "seeded.sqlite"));
  store.logInput("plan set", daysBefore(29));
  store.logInput("plan set", daysBefore(27));
  store.logInput("plan set", daysBefore(13));
  store.logInput("plan set", daysBefore(14));
  store.logInput("plan set", daysBefore(1));
  store.logInput("recipe planned", daysBefore(1));
  store.logInput("recipe planned", daysBefore(2));
  store.logInput("recipe removed", daysBefore(1));
  store.logInput("froze it", daysBefore(1));
  store.logInput("froze all", daysBefore(1));
  store.logInput("froze some", daysBefore(1));
  store.logInput("froze some", daysBefore(3));
  store.logInput("finished", daysBefore(2));
  store.logInput("tick", daysBefore(1));
  store.logInput("tick", daysBefore(9));
  store.logInput("tick", daysBefore(10));
  store.logInput("untick", daysBefore(1));
  store.logInput("marked on hand", daysBefore(1));
  store.logInput("marked on hand", daysBefore(2));
  store.logInput("marked not on hand", daysBefore(1));
  store.logInput("flagged out", daysBefore(1));
  store.logInput("ingredient edited", daysBefore(1));
  store.logInput("ingredient edited", daysBefore(8));
  store.logInput("marked owned", daysBefore(1));
  store.logInput("marked not owned", daysBefore(1));
  store.logInput("marked not owned", daysBefore(2));
  store.logInput("marked not owned", daysBefore(8));
  store.logInput("count changed", daysBefore(1));
  store.logInput("count changed", daysBefore(2));
  store.logInput("batch session started", daysBefore(1));
  assert.equal(
    usageReport(store, fixedNow, 4),
    [
      "week from   plan set  recipe planned  recipe removed  finished  froze it  froze all  froze some  thawed  leftover added  word marked known  undo  default changed  session ended from the phone  tick  untick  marked on hand  marked not on hand  flagged out  ingredient edited  marked owned  marked not owned  recipe imported  recipe corrected  recipe deleted  assistant put on hand  assistant took out  assistant flagged out  assistant planned  assistant imported  count changed  batch session started  additions changed  ingredient added  assistant added  assistant linked  assistant separated  ingredient separated  assistant named  second name changed",
      "2026-11-08         1               0               0         0         0          0           0       0               0                  0     0                0                             0     0       0               0                   0            0                  0             0                 0                0                 0               0                      0                   0                      0                  0                   0              0                      0                  0                 0                0                 0                    0                     0                0                    0",
      "2026-11-15         0               0               0         0         0          0           0       0               0                  0     0                0                             0     0       0               0                   0            0                  0             0                 0                0                 0               0                      0                   0                      0                  0                   0              0                      0                  0                 0                0                 0                    0                     0                0                    0",
      "2026-11-22         2               0               0         0         0          0           0       0               0                  0     0                0                             0     2       0               0                   0            0                  1             0                 1                0                 0               0                      0                   0                      0                  0                   0              0                      0                  0                 0                0                 0                    0                     0                0                    0",
      "2026-11-29         1               2               1         1         1          1           2       0               0                  0     0                0                             0     1       1               2                   1            1                  1             1                 2                0                 0               0                      0                   0                      0                  0                   0              2                      1                  0                 0                0                 0                    0                     0                0                    0",
    ].join("\n"),
  );
  store.close();
});

test("with no inputs logged, the usage report prints zeros", () => {
  const store = openStore(join(temporaryDirectory, "empty.sqlite"));
  assert.equal(
    usageReport(store, fixedNow, 2),
    [
      "week from   plan set  recipe planned  recipe removed  finished  froze it  froze all  froze some  thawed  leftover added  word marked known  undo  default changed  session ended from the phone  tick  untick  marked on hand  marked not on hand  flagged out  ingredient edited  marked owned  marked not owned  recipe imported  recipe corrected  recipe deleted  assistant put on hand  assistant took out  assistant flagged out  assistant planned  assistant imported  count changed  batch session started  additions changed  ingredient added  assistant added  assistant linked  assistant separated  ingredient separated  assistant named  second name changed",
      "2026-11-22         0               0               0         0         0          0           0       0               0                  0     0                0                             0     0       0               0                   0            0                  0             0                 0                0                 0               0                      0                   0                      0                  0                   0              0                      0                  0                 0                0                 0                    0                     0                0                    0",
      "2026-11-29         0               0               0         0         0          0           0       0               0                  0     0                0                             0     0       0               0                   0            0                  0             0                 0                0                 0               0                      0                   0                      0                  0                   0              0                      0                  0                 0                0                 0                    0                     0                0                    0",
    ].join("\n"),
  );
  store.close();
});

test("the plan command logs one recipe planned, which the usage command counts in this week", () => {
  const storePath = join(temporaryDirectory, "commands.sqlite");
  const seeded = openLiveOrFixtureStore(undefined, storePath);
  const [recipe] = seeded.recipes();
  seeded.close();
  const environment = { ...process.env, EVEY_LIVE_STORE_PATH: storePath };
  const run = (script: string, ...commandArguments: string[]) =>
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL(script, import.meta.url)), ...commandArguments],
      {
        env: environment,
        encoding: "utf8",
      },
    );
  run("plan.ts", recipe.id);
  const lines = run("usage.ts", "--weeks", "2").trimEnd().split("\n");
  assert.deepEqual(
    lines.slice(1).map((line) => line.split(/ +/)[2]),
    ["0", "1"],
  );
});
