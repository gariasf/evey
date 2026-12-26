// Starts one Claude Code session per startable ticket, one after another, and keeps
// the "Now" issue up to date. docs/agents/tickets-loop.md says how to use it.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import {
  asksTheOwner,
  type Check,
  checksRunning,
  fixedReasons,
  judgedReasons,
  section,
} from "./merge-gate.ts";
import { guardEnvironment, guardSettings, privateIn, repositoryOf } from "./publish-guard.ts";

export type Issue = {
  number: number;
  title: string;
  html_url: string;
  state: string;
  labels: { name: string }[];
  assignees: { login: string }[];
  milestone: { title: string } | null;
  issue_dependencies_summary?: { blocked_by: number };
  pull_request?: unknown;
  body?: string | null;
};

export type PullRequest = {
  number: number;
  title: string;
  html_url: string;
  body: string | null;
  merged_at: string | null;
  draft?: boolean;
  head?: { sha: string; repo: { full_name: string } | null };
  base?: { ref: string };
};

const nowLabel = "now";
const stopsInARow = 2;
const longestSessionHours = 2;

const hasLabel = (issue: Issue, name: string) => issue.labels.some((label) => label.name === name);
const isBlocked = (issue: Issue) => (issue.issue_dependencies_summary?.blocked_by ?? 0) > 0;
const isAgentTicket = (issue: Issue) => hasLabel(issue, "ready-for-agent");
const link = (item: { title: string; html_url: string }) => `[${item.title}](${item.html_url})`;

/** Open milestones in ladder order: "M10 …" comes after "M9 …". */
const ladder = (milestoneTitles: string[]) =>
  milestoneTitles
    .map((title) => ({ title, rung: Number(/^M(\d+(?:\.\d+)?)/.exec(title)?.[1]) }))
    .filter(({ rung }) => !Number.isNaN(rung))
    .sort((a, b) => a.rung - b.rung)
    .map(({ title }) => title);

/** The live milestone's tickets, or the next one's while the live one waits only on the owner. */
export function startable(issues: Issue[], milestoneTitles: string[]): Issue[] {
  for (const milestone of ladder(milestoneTitles).slice(0, 2)) {
    const tickets = issues.filter(
      (issue) => issue.milestone?.title === milestone && isAgentTicket(issue),
    );
    if (tickets.length > 0) {
      return tickets
        .filter((ticket) => !isBlocked(ticket) && ticket.assignees.length === 0)
        .filter((ticket) => !hasLabel(ticket, "wayfinder:grilling"))
        .sort((a, b) => a.number - b.number);
    }
  }
  return [];
}

export const promptFor = (ticket: Issue) =>
  ticket.labels.some((label) => label.name.startsWith("wayfinder:"))
    ? `Resolve #${ticket.number}`
    : `/mattpocock-skills:implement #${ticket.number}`;

/** The bullets of a PR's Choices, also as PRs wrote them before the template had the section. */
export const choicesOf = (body: string | null) =>
  section(body, /^(## Choices|Choices made on the way)/).filter((line) => line.startsWith("- "));

const closes = (pullRequest: PullRequest, ticket: Issue) =>
  new RegExp(`\\bcloses #${ticket.number}\\b`, "i").test(pullRequest.body ?? "");

export function renderNow(
  issues: Issue[],
  milestoneTitles: string[],
  openPullRequests: PullRequest[],
  merged: PullRequest[],
  writtenAt: Date,
): string {
  const asking = openPullRequests.filter((pullRequest) => asksTheOwner(pullRequest.body));
  const waiting = issues.filter(
    (issue) =>
      (hasLabel(issue, "ready-for-human") || hasLabel(issue, "wayfinder:grilling")) &&
      !hasLabel(issue, "fog") &&
      !isBlocked(issue) &&
      !asking.some((pullRequest) => closes(pullRequest, issue)),
  );
  const held = issues.filter((issue) => isAgentTicket(issue) && issue.assignees.length > 0);
  const next = startable(issues, milestoneTitles);
  const choices = merged.flatMap((pullRequest) => {
    const bullets = choicesOf(pullRequest.body);
    return bullets.length > 0 ? [`**${link(pullRequest)}**`, ...bullets, ""] : [];
  });
  const list = (items: string[], empty: string) =>
    items.length > 0 ? items.map((item) => `- ${item}`) : [empty];

  return [
    "## Waiting on you",
    "",
    ...list(
      [
        ...asking.map((pullRequest) => `${link(pullRequest)}: see its Decide`),
        ...waiting.map(link),
      ],
      "Nothing.",
    ),
    "",
    "## Started, not finished",
    "",
    ...list(held.map(link), "Nothing."),
    "",
    "## Can start now",
    "",
    ...list(next.map(link), "Nothing: what is left is blocked, waits on you or isn't charted."),
    "",
    "## Shipped last",
    "",
    ...list(
      merged.map((pullRequest) => `${pullRequest.merged_at?.slice(0, 10)} ${link(pullRequest)}`),
      "Nothing.",
    ),
    "",
    "## Choices agents made in those",
    "",
    ...(choices.length > 0 ? choices : ["None recorded.", ""]),
    `_Written by \`npm run now\` on ${writtenAt.toISOString().slice(0, 16).replace("T", " ")} UTC. Edits here are overwritten._`,
    "",
  ].join("\n");
}

const unattended = (ticket: Issue) => `Nobody is at the keyboard: \`npm run tickets\` started this \
session for #${ticket.number}, which is already assigned for you. Work on that ticket only.

Don't ask questions. Where you would ask, take the option you would recommend, and record it under \
Choices in the PR with what changing it later would take.

Don't merge. When CI is green and your review is done, mark the PR ready and end the session: the loop \
merges it. Before that, judge for yourself whether the owner should see it first. They should for \
what docs/agents/workflow.md says waits for them, and for anything important they would not want to \
learn about afterwards: what evey does for them, stored data, keys and what is reachable from outside, \
the diet rules, how long food keeps. Then put the question and your recommendation under Decide. If \
they needn't, Decide says "None" and why in a sentence. If the ticket has no PR, say on the ticket \
what the owner has to judge, with your recommendation, and leave it open.

Everything you push or post is public at once. Publish no secret, no personal detail, nothing of the \
owner's kitchen or home and no recipe but the invented fixtures. Every push and every post is checked \
first and may be refused: then take the cause out, and never look for another way round.

You are in a worktree of your own. Leave it in place when you finish.`;

const run = (command: string, args: string[], cwd?: string, input?: string) =>
  execFileSync(command, args, {
    cwd,
    input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "inherit"],
  }).trim();

const say = (text: string) => console.log(`${new Date().toTimeString().slice(0, 5)}  ${text}`);

function connect() {
  const origin = run("git", ["remote", "get-url", "origin"]);
  const repository = repositoryOf(origin);
  if (!repository) throw new Error(`origin is not a GitHub repository: ${origin}`);
  const path = (rest: string) => `repos/${repository}/${rest}`;
  const list = <Item>(rest: string): Item[] =>
    JSON.parse(run("gh", ["api", "--paginate", "--slurp", path(rest)])).flat();
  const send = (method: string, rest: string, body: object) =>
    run(
      "gh",
      ["api", "--method", method, path(rest), "--input", "-"],
      undefined,
      JSON.stringify(body),
    );

  return {
    repository,
    issue: (number: number): Issue => JSON.parse(run("gh", ["api", path(`issues/${number}`)])),
    openIssues: () =>
      list<Issue>("issues?state=open&per_page=100").filter((issue) => !issue.pull_request),
    openMilestones: () =>
      list<{ title: string }>("milestones?state=open&per_page=100").map(({ title }) => title),
    // From this repository's own branches: anyone can open a PR from a fork that names a ticket.
    openPullRequests: () =>
      list<PullRequest>("pulls?state=open&per_page=100").filter(
        (pullRequest) => pullRequest.head?.repo?.full_name === repository,
      ),
    lastMerged: (): PullRequest[] =>
      (
        JSON.parse(
          run("gh", ["api", path("pulls?state=closed&sort=updated&direction=desc&per_page=50")]),
        ) as PullRequest[]
      )
        .filter((pullRequest) => pullRequest.merged_at)
        .sort((a, b) => (b.merged_at ?? "").localeCompare(a.merged_at ?? ""))
        .slice(0, 10),
    pullRequest: (number: number): PullRequest =>
      JSON.parse(run("gh", ["api", path(`pulls/${number}`)])),
    files: (number: number) =>
      list<{ filename: string; previous_filename?: string }>(
        `pulls/${number}/files?per_page=100`,
      ).flatMap(({ filename, previous_filename }) => [filename, previous_filename ?? filename]),
    diff: (number: number) =>
      run("gh", [
        ...["api", "--header", "Accept: application/vnd.github.diff"],
        path(`pulls/${number}`),
      ]),
    checks: (commit: string): Check[] =>
      JSON.parse(run("gh", ["api", path(`commits/${commit}/check-runs?per_page=100`)])).check_runs,
    login: (): string => JSON.parse(run("gh", ["api", "user"])).login,
    send,
  };
}

type GitHub = ReturnType<typeof connect>;

function writeNow(github: GitHub, printOnly: boolean) {
  const issues = github.openIssues();
  const body = renderNow(
    issues,
    github.openMilestones(),
    github.openPullRequests(),
    github.lastMerged(),
    new Date(),
  );
  if (printOnly) return body;
  const note = issues.find((issue) => hasLabel(issue, nowLabel));
  if (note) github.send("PATCH", `issues/${note.number}`, { body });
  else github.send("POST", "issues", { title: "Now", body, labels: [nowLabel] });
  return body;
}

type Block = { type: string; text?: string; name?: string; input?: Record<string, unknown> };

/** What the session's own turns say and do, a line each. Its subagents' turns stay in the log. */
export function progressIn(event: {
  type?: string;
  parent_tool_use_id?: string | null;
  message?: { content?: Block[] | string };
}): string[] {
  const content = event.message?.content;
  if (event.type !== "assistant" || event.parent_tool_use_id || !Array.isArray(content)) return [];
  return content.flatMap((block) => {
    const { description, file_path, skill, pattern } = block.input ?? {};
    const about = description ?? file_path ?? skill ?? pattern ?? "";
    const step = about ? `${block.name}: ${about}` : (block.name ?? "");
    const text = block.type === "tool_use" ? step : (block.text ?? "");
    const line = text.trim().split("\n")[0];
    if (line === "") return [];
    return [line.length > 140 ? `${line.slice(0, 139)}…` : line];
  });
}

/** How the owner asked the loop to end: once this ticket is through, or now. */
let stop: "after this ticket" | "now" | undefined;
let running: ChildProcess | undefined;
const stoppingNow = () => stop === "now";

function end(claude: ChildProcess) {
  // Claude Code ends its own commands on SIGTERM, and the session can be resumed.
  claude.kill("SIGTERM");
  setTimeout(() => claude.kill("SIGKILL"), 20_000).unref();
}

function askToStop(how: "after this ticket" | "now") {
  if (stop === "now" || stop === how) return;
  stop = how;
  if (how === "now") {
    say("Stopping now: ending the session and keeping its work.");
    if (running) end(running);
  } else {
    say("Stopping once this ticket is through. Press Ctrl-C again to stop now.");
  }
}

type Ending = "finished" | "failed" | "stopped" | "too long";

/** Runs one session to its end. "failed" is Claude Code's own failure, as at a usage limit. */
function session(
  ticket: Issue,
  sessionId: string,
  worktree: string,
  log: string,
  environment: NodeJS.ProcessEnv,
  settings: object,
) {
  return new Promise<Ending>((resolve) => {
    const claude = spawn(
      "claude",
      [
        "-p",
        promptFor(ticket),
        ...["--session-id", sessionId],
        ...["--output-format", "stream-json", "--verbose"],
        ...["--permission-mode", "auto", "--permission-prompts", "none"],
        ...["--settings", JSON.stringify(settings)],
        ...["--append-system-prompt", unattended(ticket)],
      ],
      { cwd: worktree, env: environment, stdio: ["ignore", "pipe", "inherit"] },
    );
    running = claude;
    let tooLong = false;
    const limit = setTimeout(() => {
      tooLong = true;
      say(`It has run for ${longestSessionHours} hours: stopping it.`);
      end(claude);
    }, longestSessionHours * 3_600_000);
    const file = createWriteStream(log);
    let result: { is_error?: boolean } | undefined;
    const lines = createInterface({ input: claude.stdout });
    lines.on("line", (line) => {
      file.write(`${line}\n`);
      try {
        const event = JSON.parse(line);
        if (event.type === "result") result = event;
        for (const step of progressIn(event)) say(`  ${step}`);
      } catch {
        // A line that isn't an event is in the log, and says nothing about how the run went.
      }
    });
    const linesRead = new Promise((done) => lines.on("close", done));
    claude.on("error", (error) => {
      say(`Claude Code did not start: ${error.message}`);
      clearTimeout(limit);
      resolve("failed");
    });
    claude.on("close", async (code) => {
      await linesRead;
      file.end();
      clearTimeout(limit);
      running = undefined;
      if (code === 0 && result !== undefined && result.is_error !== true) resolve("finished");
      else if (stoppingNow()) resolve("stopped");
      else resolve(tooLong ? "too long" : "failed");
    });
  });
}

const pause = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));

/** Merges the PR, or says why it is the owner's. */
async function mergeOrReasons(github: GitHub, ticket: Issue, number: number): Promise<string[]> {
  const pullRequest = github.pullRequest(number);
  const commit = pullRequest.head?.sha ?? "";
  let checks = github.checks(commit);
  for (let waited = 0; checksRunning(checks) && waited < 40 * 60 && !stoppingNow(); waited++) {
    await pause(1);
    if (waited % 20 === 19) checks = github.checks(commit);
  }
  const stopped = ["The owner stopped the loop before it merged."];
  if (stoppingNow()) return stopped;
  const fixed = fixedReasons({
    draft: pullRequest.draft !== false,
    base: pullRequest.base?.ref ?? "",
    body: pullRequest.body,
    files: github.files(number),
    checks,
  });
  if (fixed.length > 0) return fixed;
  try {
    const judged = judgedReasons(ticket.body ?? "", pullRequest.body, github.diff(number));
    if (judged.length > 0) return judged;
    // The judge held this process up, so a stop asked for meanwhile is only heard now.
    await pause(0.1);
    if (stoppingNow()) return stopped;
    // With its commit named, GitHub refuses the merge if anything was pushed since the checks.
    github.send("PUT", `pulls/${number}/merge`, {
      sha: commit,
      merge_method: "squash",
      commit_title: `${pullRequest.title} (#${number})`,
      commit_message: pullRequest.body ?? "",
    });
    return [];
  } catch {
    return ["GitHub didn't give its diff, or refused the merge."];
  }
}

async function work(github: GitHub, max: number) {
  const gitDirectory = run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const checkout = dirname(gitDirectory);
  const logs = join(gitDirectory, "tickets");
  mkdirSync(logs, { recursive: true });
  const login = github.login();
  const which = (command: string) => run("sh", ["-c", `command -v ${command}`]);
  const guard = join(logs, "guard");
  const environment = guardEnvironment(guard, {
    repository: github.repository,
    checkout,
    gh: which("gh"),
    git: which("git"),
    claude: which("claude"),
  });

  let stops = 0;
  for (let started = 0; started < max; started++) {
    if (stop) {
      say("Stopped, as you asked.");
      return;
    }
    const [ticket] = startable(github.openIssues(), github.openMilestones());
    if (!ticket) {
      say("Nothing left to start.");
      return;
    }
    const worktree = join(dirname(checkout), `${basename(checkout)}-${ticket.number}`);
    if (existsSync(worktree)) {
      throw new Error(`${worktree} is there already: finish or remove it, then run this again`);
    }
    run("git", ["fetch", "--quiet", "origin", "main"], checkout);
    run("git", ["worktree", "add", "--quiet", "--detach", worktree, "origin/main"], checkout);
    const base = run("git", ["rev-parse", "HEAD"], worktree);
    github.send("POST", `issues/${ticket.number}/assignees`, { assignees: [login] });

    const sessionId = randomUUID();
    say(`Started: ${ticket.title} (#${ticket.number})`);
    const ending = await session(
      ticket,
      sessionId,
      worktree,
      join(logs, `${ticket.number}.jsonl`),
      environment,
      guardSettings(guard),
    );

    let reasons: string[] = [];
    const pullRequest = github.openPullRequests().find((candidate) => closes(candidate, ticket));
    if (ending === "finished" && pullRequest) {
      say(`Checking its PR: ${pullRequest.html_url}`);
      reasons = await mergeOrReasons(github, ticket, pullRequest.number);
      // The merge closes the ticket a moment later.
      for (let tries = 0; reasons.length === 0 && tries < 15; tries++) {
        if (github.issue(ticket.number).state === "closed") break;
        await pause(2);
      }
    }
    if (github.issue(ticket.number).state === "closed") {
      stops = 0;
      say(`Done: ${ticket.title}`);
      try {
        run("git", ["worktree", "remove", worktree], checkout);
      } catch {
        say(`Kept ${worktree}: it holds files that are not committed`);
      }
      writeNow(github, false);
      continue;
    }

    const untouched =
      run("git", ["status", "--porcelain"], worktree) === "" &&
      run("git", ["rev-parse", "HEAD"], worktree) === base;
    if (ending !== "finished" && untouched) {
      run("git", ["worktree", "remove", worktree], checkout);
      github.send("DELETE", `issues/${ticket.number}/assignees`, { assignees: [login] });
      if (ending === "stopped") {
        say("Stopped before any work: the ticket can start again.");
        return;
      }
      say(`Claude Code failed before any work: ${join(logs, `${ticket.number}.jsonl`)} says why.`);
      process.exitCode = 1;
      return;
    }

    const publishable = reasons.filter((reason) => privateIn(reason, []).length === 0);
    github.send("POST", `issues/${ticket.number}/comments`, {
      body: [
        {
          finished: "The session ended with this ticket open, so it waits on the owner.",
          failed: "The session was cut off before it finished.",
          stopped: "The owner stopped the session before it finished.",
          "too long": `The session was stopped after ${longestSessionHours} hours.`,
        }[ending],
        pullRequest ? `Its PR: #${pullRequest.number}.` : "It has no open PR.",
        "",
        ...(publishable.length > 0
          ? ["Why the loop didn't merge it:", "", ...publishable.map((reason) => `- ${reason}`), ""]
          : []),
        `- To go on where it stopped, on the machine that ran it: \`claude --resume ${sessionId}\`. Its worktree is \`../${basename(worktree)}\`.`,
        "- To hand it to a new session: remove that worktree and the assignee, and change `ready-for-human` back to `ready-for-agent`.",
      ].join("\n"),
    });
    github.send("POST", `issues/${ticket.number}/labels`, { labels: ["ready-for-human"] });
    github.send("DELETE", `issues/${ticket.number}/labels/ready-for-agent`, {});
    writeNow(github, false);
    say(`Waits on you: ${ticket.title}. claude --resume ${sessionId}`);
    for (const reason of reasons) say(`  ${reason}`);
    stops += 1;
    if (stop) continue;
    if (ending === "failed" || stops === stopsInARow) {
      say(
        ending === "failed"
          ? "Claude Code failed: stopping."
          : `${stops} tickets in a row wait on you: stopping.`,
      );
      return;
    }
  }
  say(`Started ${max}, as asked.`);
}

/**
 * Runs the loop in a process of its own, out of the terminal's reach: Ctrl-C would otherwise hit
 * the session and every `git` and `gh` under way at once. This process passes on what the owner
 * asks, and if it dies, as when its pane closes, the loop stops too.
 */
function standInFront(args: string[]) {
  const loop = spawn(process.execPath, [import.meta.filename, ...args], {
    detached: true,
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const ask = (how: typeof stop) => loop.connected && loop.send(how as string);
  let presses = 0;
  let lastPress = 0;
  process.on("SIGINT", () => {
    // npm passes on the Ctrl-C that the terminal has sent already.
    if (Date.now() - lastPress < 700) return;
    lastPress = Date.now();
    presses++;
    ask(presses === 1 ? "after this ticket" : "now");
  });
  for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => ask("now"));
  loop.on("close", (code) => process.exit(code ?? 1));
}

async function main() {
  const args = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { max: { type: "string" }, print: { type: "boolean", default: false } },
  });
  if (positionals[0] === "now") {
    console.log(writeNow(connect(), values.print));
    return;
  }
  const max = values.max === undefined ? Number.POSITIVE_INFINITY : Number(values.max);
  if (!(max >= 1)) throw new Error(`--max takes a number from 1, not ${values.max}`);
  if (!process.send) {
    standInFront(args);
    return;
  }
  process.on("message", (how) => askToStop(how === "now" ? "now" : "after this ticket"));
  process.on("disconnect", () => askToStop("now"));
  // The pane may be gone while the loop still puts things in order.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  await work(connect(), max);
  process.exit();
}

if (import.meta.main) await main();
