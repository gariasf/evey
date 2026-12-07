import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { type Clock, systemClock } from "./clock.ts";

const run = promisify(execFile);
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
  return run("git", ["-C", repository, ...gitArguments], {
    env: {
      ...process.env,
      GIT_SSH_COMMAND: `ssh -i ${key} -o IdentitiesOnly=yes -o UserKnownHostsFile=${knownHosts} -o StrictHostKeyChecking=accept-new`,
    },
  });
}

export async function dumpStore(storePath: string): Promise<string> {
  const sqlite = (command: string) =>
    run("sqlite3", ["-readonly", "-cmd", ".timeout 5000", storePath, command], {
      maxBuffer: dumpMaxBytes,
    });
  const { stdout: tables } = await sqlite(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'frames' ORDER BY name",
  );
  const { stdout: dump } = await sqlite(`.dump ${tables.split("\n").join(" ")}`);
  return dump;
}

export async function setUpBackup(dataDirectory: string, repositoryUrl: string): Promise<string> {
  const { repository, key } = pathsIn(dataDirectory);
  mkdirSync(repository, { recursive: true });
  await git(dataDirectory, "init", "--quiet", "--initial-branch=main");
  await git(dataDirectory, "config", "remote.origin.url", repositoryUrl);
  if (!existsSync(key)) {
    await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "evey backup", "-f", key]);
  }
  return readFileSync(`${key}.pub`, "utf8").trim();
}

export async function backUp(
  dataDirectory: string,
  storePath: string,
  now: Date,
): Promise<"pushed" | "unchanged"> {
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
  return existsSync(lastSuccess) ? new Date(readFileSync(lastSuccess, "utf8")) : undefined;
}

async function backUpAndLog(storePath: string, now: Date): Promise<boolean> {
  try {
    console.log(`backup ${await backUp(dirname(storePath), storePath, now)}`);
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
  const [command, repositoryUrl] = process.argv.slice(2);
  if (!storePath) {
    console.error("EVEY_LIVE_STORE_PATH names no live store");
    process.exitCode = 1;
  } else if (command === "setup" && repositoryUrl) {
    console.log(await setUpBackup(dirname(storePath), repositoryUrl));
  } else if (command === undefined) {
    if (!(await backUpAndLog(storePath, systemClock()))) process.exitCode = 1;
  } else {
    console.error("usage: node server/backup.ts [setup <repository url>]");
    process.exitCode = 1;
  }
}
