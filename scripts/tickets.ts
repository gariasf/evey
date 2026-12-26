// Starts one Claude Code session per startable ticket, one after another, and keeps
// the "Now" issue up to date. docs/agents/tickets-loop.md says how to use it.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";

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
};

export type PullRequest = {
  number: number;
  title: string;
  html_url: string;
  body: string | null;
  merged_at: string | null;
};

const nowLabel = "now";
const stopsInARow = 2;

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

const section = (body: string | null, heading: RegExp) => {
  const lines = (body ?? "").replaceAll("\r", "").split("\n");
  const start = lines.findIndex((line) => heading.test(line));
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  return (end < 0 ? rest : rest.slice(0, end)).filter((line) => line.trim() !== "");
};

/** The bullets of a PR's Choices, also as PRs wrote them before the template had the section. */
export const choicesOf = (body: string | null) =>
  section(body, /^(## Choices|Choices made on the way)/).filter((line) => line.startsWith("- "));

export function asksTheOwner(body: string | null) {
  const decide = section(body, /^## Decide/).filter((line) => !line.startsWith("<!--"));
  return decide.length > 0 && !/^none\b/i.test(decide[0]);
}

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

Stop only for what docs/agents/workflow.md says waits for the owner. Then leave the PR open with the \
question and your recommendation under Decide. If the ticket has no PR, say on the ticket what the \
owner has to judge, with your recommendation, and leave it open.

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
  const repository = /([^/:]+\/[^/]+?)(?:\.git)?$/.exec(origin)?.[1];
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
    issue: (number: number): Issue => JSON.parse(run("gh", ["api", path(`issues/${number}`)])),
    openIssues: () =>
      list<Issue>("issues?state=open&per_page=100").filter((issue) => !issue.pull_request),
    openMilestones: () =>
      list<{ title: string }>("milestones?state=open&per_page=100").map(({ title }) => title),
    openPullRequests: () => list<PullRequest>("pulls?state=open&per_page=100"),
    lastMerged: (): PullRequest[] =>
      (
        JSON.parse(
          run("gh", ["api", path("pulls?state=closed&sort=updated&direction=desc&per_page=50")]),
        ) as PullRequest[]
      )
        .filter((pullRequest) => pullRequest.merged_at)
        .sort((a, b) => (b.merged_at ?? "").localeCompare(a.merged_at ?? ""))
        .slice(0, 10),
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

/** Runs one session to its end. False when Claude Code itself failed, as at a usage limit. */
function session(ticket: Issue, sessionId: string, worktree: string, log: string) {
  return new Promise<boolean>((resolve) => {
    const claude = spawn(
      "claude",
      [
        "-p",
        promptFor(ticket),
        ...["--session-id", sessionId],
        ...["--output-format", "json"],
        ...["--permission-mode", "auto", "--permission-prompts", "none"],
        // Auto mode refuses to merge a PR no person approved. docs/agents/workflow.md, Review,
        // has agents merge their own.
        ...["--allowedTools", "Bash(gh pr merge *)"],
        ...["--append-system-prompt", unattended(ticket)],
      ],
      { cwd: worktree, stdio: ["ignore", "pipe", "inherit"] },
    );
    const chunks: Buffer[] = [];
    claude.stdout.on("data", (chunk) => chunks.push(chunk));
    claude.on("error", (error) => {
      say(`Claude Code did not start: ${error.message}`);
      resolve(false);
    });
    claude.on("close", (code) => {
      const output = Buffer.concat(chunks).toString("utf8");
      writeFileSync(log, output);
      try {
        resolve(code === 0 && JSON.parse(output).is_error !== true);
      } catch {
        resolve(false);
      }
    });
  });
}

async function work(github: GitHub, max: number) {
  const gitDirectory = run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const checkout = dirname(gitDirectory);
  const logs = join(gitDirectory, "tickets");
  mkdirSync(logs, { recursive: true });
  const login = github.login();

  let stops = 0;
  for (let started = 0; started < max; started++) {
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
    const ran = await session(ticket, sessionId, worktree, join(logs, `${ticket.number}.json`));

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
    if (!ran && untouched) {
      run("git", ["worktree", "remove", worktree], checkout);
      github.send("DELETE", `issues/${ticket.number}/assignees`, { assignees: [login] });
      say(`Claude Code failed before any work: ${join(logs, `${ticket.number}.json`)} says why.`);
      process.exitCode = 1;
      return;
    }

    const pullRequest = github.openPullRequests().find((candidate) => closes(candidate, ticket));
    github.send("POST", `issues/${ticket.number}/comments`, {
      body: [
        ran
          ? "The session ended with this ticket open, so it waits on the owner."
          : "The session was cut off before it finished.",
        pullRequest ? `Its PR: #${pullRequest.number}.` : "It has no open PR.",
        "",
        `- To go on where it stopped, on the machine that ran it: \`claude --resume ${sessionId}\`. Its worktree is \`../${basename(worktree)}\`.`,
        "- To hand it to a new session: remove that worktree and the assignee, and change `ready-for-human` back to `ready-for-agent`.",
      ].join("\n"),
    });
    github.send("POST", `issues/${ticket.number}/labels`, { labels: ["ready-for-human"] });
    github.send("DELETE", `issues/${ticket.number}/labels/ready-for-agent`, {});
    writeNow(github, false);
    say(`Waits on you: ${ticket.title}. claude --resume ${sessionId}`);
    stops += 1;
    if (!ran || stops === stopsInARow) {
      say(
        ran ? `${stops} tickets in a row wait on you: stopping.` : "Claude Code failed: stopping.",
      );
      return;
    }
  }
  say(`Started ${max}, as asked.`);
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { max: { type: "string" }, print: { type: "boolean", default: false } },
  });
  const github = connect();
  if (positionals[0] === "now") {
    console.log(writeNow(github, values.print));
  } else {
    const max = values.max === undefined ? Number.POSITIVE_INFINITY : Number(values.max);
    if (!(max >= 1)) throw new Error(`--max takes a number from 1, not ${values.max}`);
    await work(github, max);
  }
}
