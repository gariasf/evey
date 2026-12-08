import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { type Clock, systemClock } from "./clock.ts";
import { restoreStore, storeCounts } from "./store.ts";

const runCommand = promisify(execFile);
const backupHour = 3;
const dumpMaxBytes = 256 * 1024 * 1024;

function pathsIn(dataDirectory: string) {
  return {
    repository: join(dataDirectory, "backup"),
    key: join(dataDirectory, "backup-key"),
    knownHosts: join(dataDirectory, "backup-known-hosts"),
    lastSuccess: join(dataDirectory, "last-backup"),
  };
}

function git(dataDirectory: string, ...gitArguments: string[]) {
  const { repository, key, knownHosts } = pathsIn(dataDirectory);
  return runCommand("git", ["-C", repository, ...gitArguments], {
    env: {
      ...process.env,
      GIT_SSH_COMMAND: `ssh -i '${key}' -o IdentitiesOnly=yes -o 'UserKnownHostsFile=${knownHosts}' -o StrictHostKeyChecking=accept-new`,
    },
  });
}

export async function dumpStore(storePath: string): Promise<string> {
  const { stdout } = await runCommand(
    "sqlite3",
    ["-readonly", "-cmd", ".timeout 5000", storePath, ".dump"],
    { maxBuffer: dumpMaxBytes },
  );
  return stdout
    .split("\n")
    .filter((line) => !/^(CREATE TABLE|INSERT INTO) frames /.test(line))
    .join("\n");
}

export async function setUpBackup(dataDirectory: string, repositoryUrl: string): Promise<string> {
  const { repository, key } = pathsIn(dataDirectory);
  mkdirSync(repository, { recursive: true });
  await git(dataDirectory, "init", "--quiet", "--initial-branch=main");
  await git(dataDirectory, "config", "remote.origin.url", repositoryUrl);
  if (!existsSync(key)) {
    await runCommand("ssh-keygen", [
      "-q",
      "-t",
      "ed25519",
      "-N",
      "",
      "-C",
      "evey backup",
      "-f",
      key,
    ]);
  }
  return readFileSync(`${key}.pub`, "utf8").trim();
}

export async function backUp(storePath: string, now: Date): Promise<"pushed" | "unchanged"> {
  const dataDirectory = dirname(storePath);
  const { repository, lastSuccess } = pathsIn(dataDirectory);
  if (!existsSync(join(repository, ".git"))) throw new Error("the backup is not set up");
  writeFileSync(join(repository, "store.sql"), await dumpStore(storePath));
  await git(dataDirectory, "add", "store.sql");
  const changed = await git(dataDirectory, "diff", "--cached", "--quiet").then(
    () => false,
    () => true,
  );
  if (changed) {
    await git(
      dataDirectory,
      "-c",
      "user.name=evey",
      "-c",
      "user.email=evey@localhost",
      "commit",
      "--quiet",
      "--message",
      `Store dump of ${now.toISOString()}`,
    );
  }
  await git(dataDirectory, "push", "--quiet", "origin", "HEAD:main");
  writeFileSync(lastSuccess, now.toISOString());
  return changed ? "pushed" : "unchanged";
}

export function lastBackup(dataDirectory: string): Date | undefined {
  const { lastSuccess } = pathsIn(dataDirectory);
  if (!existsSync(lastSuccess)) return undefined;
  const recorded = new Date(readFileSync(lastSuccess, "utf8"));
  return Number.isNaN(recorded.getTime()) ? undefined : recorded;
}

async function backUpAndLog(storePath: string, now: Date): Promise<boolean> {
  try {
    console.log(`backup ${await backUp(storePath, now)}`);
    return true;
  } catch (error) {
    console.error(`backup failed: ${error instanceof Error ? error.message : error}`);
    return false;
  }
}

export function startNightlyBackup(storePath: string, clock: Clock) {
  const now = clock();
  const next = new Date(now);
  next.setHours(backupHour, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  setTimeout(async () => {
    await backUpAndLog(storePath, clock());
    startNightlyBackup(storePath, clock);
  }, next.getTime() - now.getTime());
}

if (import.meta.main) {
  const storePath = process.env.EVEY_LIVE_STORE_PATH;
  const [command, operand] = process.argv.slice(2);
  const countsText = (path: string) =>
    Object.entries(storeCounts(path))
      .map(([table, count]) => `${table}=${count}`)
      .join(" ");
  if (!storePath) {
    console.error("EVEY_LIVE_STORE_PATH names no live store");
    process.exitCode = 1;
  } else if (command === "setup" && operand) {
    console.log(await setUpBackup(dirname(storePath), operand));
  } else if (command === "restore" && operand) {
    restoreStore(readFileSync(operand, "utf8"), storePath);
    console.log(`restored ${countsText(storePath)}`);
  } else if (command === "counts") {
    console.log(`store ${countsText(storePath)}`);
  } else if (command === undefined) {
    if (!(await backUpAndLog(storePath, systemClock()))) process.exitCode = 1;
  } else {
    console.error(
      "usage: node server/backup.ts [setup <repository url> | restore <dump file> | counts]",
    );
    process.exitCode = 1;
  }
}
