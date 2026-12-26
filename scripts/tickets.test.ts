import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  asksTheOwner,
  choicesOf,
  type Issue,
  type PullRequest,
  promptFor,
  renderNow,
  startable,
} from "./tickets.ts";

const issue = (
  number: number,
  more: Partial<Issue> & { label?: string; blockers?: number } = {},
) => {
  const { label = "ready-for-agent", blockers = 0, ...rest } = more;
  return {
    number,
    title: `Ticket ${number}`,
    html_url: `https://example.test/issues/${number}`,
    state: "open",
    labels: label.split(" ").map((name) => ({ name })),
    assignees: [],
    milestone: { title: "M1 Live" },
    issue_dependencies_summary: { blocked_by: blockers },
    ...rest,
  } satisfies Issue;
};

const pullRequest = (number: number, body: string): PullRequest => ({
  number,
  title: `PR ${number}`,
  html_url: `https://example.test/pull/${number}`,
  body,
  merged_at: "2026-01-02T10:00:00Z",
});

const numbers = (issues: Issue[]) => issues.map(({ number }) => number);

test("startable takes unblocked, unassigned agent tickets, lowest number first", () => {
  const issues = [
    issue(5),
    issue(4, { blockers: 1 }),
    issue(3, { assignees: [{ login: "someone" }] }),
    issue(2, { label: "ready-for-human" }),
    issue(1, { label: "wayfinder:grilling ready-for-agent" }),
    issue(0, { label: "wayfinder:prototype ready-for-agent" }),
  ];
  assert.deepEqual(numbers(startable(issues, ["M1 Live"])), [0, 5]);
});

test("the next milestone starts only once the live one waits on the owner alone", () => {
  const next = issue(9, { milestone: { title: "M10 Next" } });
  const later = issue(8, { milestone: { title: "M11 Later" } });
  const milestones = ["M11 Later", "M10 Next", "M9 Live"];
  const live = (more: object) => issue(1, { milestone: { title: "M9 Live" }, ...more });

  assert.deepEqual(numbers(startable([next, live({ blockers: 1 })], milestones)), []);
  assert.deepEqual(numbers(startable([next, live({ label: "ready-for-human" })], milestones)), [9]);
  assert.deepEqual(numbers(startable([later], milestones)), []);
});

test("a build ticket starts with /implement, a map ticket with Resolve", () => {
  assert.equal(promptFor(issue(7)), "/mattpocock-skills:implement #7");
  assert.equal(promptFor(issue(7, { label: "wayfinder:prototype" })), "Resolve #7");
});

test("a PR's choices are read from its section, and from the older paragraph", () => {
  assert.deepEqual(
    choicesOf(
      "## Choices\r\n\r\n- **A.** One.\r\n  More.\r\n- **B.** Two.\r\n\r\n## Decide\r\n\r\n- C",
    ),
    ["- **A.** One.", "- **B.** Two."],
  );
  assert.deepEqual(choicesOf("Choices made on the way:\n\n- **A.** One.\n\n## Screens"), [
    "- **A.** One.",
  ]);
  assert.deepEqual(choicesOf("## Choices\n\nNone.\n\n## Decide"), []);
  assert.deepEqual(choicesOf(null), []);
});

test("a PR asks the owner when its Decide holds more than None", () => {
  assert.equal(asksTheOwner("## Decide\n\n- Is the row high enough? Yes, I think."), true);
  assert.equal(asksTheOwner("## Decide\n\nNone. The owner checked it."), false);
  assert.equal(asksTheOwner("## Decide\n\n<!-- Owner items only. -->\n"), false);
  assert.equal(asksTheOwner("Closes #1"), false);
});

test("the note says what waits, naming a ticket's PR in place of the ticket", () => {
  const note = renderNow(
    [
      issue(1, { label: "ready-for-human" }),
      issue(2, { label: "ready-for-human" }),
      issue(3, { label: "ready-for-human", blockers: 2 }),
      issue(4, { assignees: [{ login: "someone" }] }),
      issue(5),
    ],
    ["M1 Live"],
    [pullRequest(20, "Closes #2\n\n## Decide\n\n- Look at it.")],
    [pullRequest(10, "## Choices\n\n- **A.** One.\n")],
    new Date("2026-01-03T09:05:00Z"),
  );
  assert.equal(
    note,
    `## Waiting on you

- [PR 20](https://example.test/pull/20): see its Decide
- [Ticket 1](https://example.test/issues/1)

## Started, not finished

- [Ticket 4](https://example.test/issues/4)

## Can start now

- [Ticket 5](https://example.test/issues/5)

## Shipped last

- 2026-01-02 [PR 10](https://example.test/pull/10)

## Choices agents made in those

**[PR 10](https://example.test/pull/10)**
- **A.** One.

_Written by \`npm run now\` on 2026-01-03 09:05 UTC. Edits here are overwritten._
`,
  );
});

/** A clone of a repository, with a `gh` that keeps issues in a file and a scripted `claude`. */
function stage(issues: Issue[], claude: string) {
  const root = mkdtempSync(join(tmpdir(), "evey-tickets-"));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd });
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "example"));
  const origin = join(root, "example", "origin.git");
  const checkout = join(root, "evey");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(root, "clone", "--quiet", origin, checkout);
  git(checkout, "commit", "--quiet", "--allow-empty", "--message", "Start");
  git(checkout, "push", "--quiet", "origin", "HEAD:main");

  const state = join(root, "state.json");
  writeFileSync(state, JSON.stringify({ issues, comments: [], prompts: [] }));
  const command = (name: string, script: string) =>
    writeFileSync(join(root, "bin", name), `#!${process.execPath}\n${script}`, { mode: 0o755 });
  const shared = `
    const fs = require("node:fs");
    const file = ${JSON.stringify(state)};
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    const save = () => fs.writeFileSync(file, JSON.stringify(state));
    const args = process.argv.slice(2);`;
  command(
    "gh",
    `${shared}
    const method = args.includes("--method") ? args[args.indexOf("--method") + 1] : "GET";
    const path = args.find((arg) => arg.startsWith("repos/") || arg === "user");
    const [, , , kind, number, part, name] = path.split("?")[0].split("/");
    const issue = state.issues.find((issue) => issue.number === Number(number));
    const print = (value) => console.log(JSON.stringify(args.includes("--slurp") ? [value] : value));
    if (path === "user") print({ login: "owner" });
    else if (path.includes("/milestones")) print([{ title: "M1 Live" }]);
    else if (path.includes("/pulls")) print([]);
    else if (method === "GET") print(issue ?? state.issues.filter(({ state }) => state === "open"));
    else {
      const body = JSON.parse(fs.readFileSync(0, "utf8"));
      if (part === "assignees") issue.assignees = method === "POST" ? [{ login: "owner" }] : [];
      else if (part === "comments") state.comments.push(body.body);
      else if (part === "labels" && method === "POST") issue.labels.push(...body.labels.map((name) => ({ name })));
      else if (part === "labels") issue.labels = issue.labels.filter((label) => label.name !== name);
      else if (method === "PATCH") issue.body = body.body;
      else state.issues.push({ ...body, number: 100, state: "open", html_url: "", assignees: [], milestone: null, labels: body.labels.map((name) => ({ name })) });
      save();
    }`,
  );
  command(
    "claude",
    `${shared}
    const prompt = args[args.indexOf("-p") + 1];
    const issue = state.issues.find((issue) => issue.number === Number(prompt.split("#")[1]));
    state.prompts.push(prompt);
    ${claude}
    save();`,
  );

  const run = (...args: string[]) =>
    spawnSync(process.execPath, [join(import.meta.dirname, "tickets.ts"), ...args], {
      cwd: checkout,
      encoding: "utf8",
      env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}` },
    });
  return {
    run,
    read: () => JSON.parse(readFileSync(state, "utf8")),
    hasWorktree: (number: number) => existsSync(join(root, `evey-${number}`)),
  };
}

test("the loop works through what can start, and hands over what stays open", () => {
  const loop = stage(
    [issue(1), issue(2), issue(3)],
    `if (issue.number !== 2) issue.state = "closed";
     console.log(JSON.stringify({ is_error: false }));`,
  );
  const result = loop.run();
  assert.equal(result.status, 0, result.stderr);
  const { issues, comments, prompts } = loop.read();

  assert.deepEqual(
    prompts,
    [1, 2, 3].map((number) => `/mattpocock-skills:implement #${number}`),
  );
  assert.deepEqual([1, 2, 3].map(loop.hasWorktree), [false, true, false]);
  assert.deepEqual(issues[1].labels, [{ name: "ready-for-human" }]);
  assert.equal(comments.length, 1);
  assert.match(comments[0], /waits on the owner[\s\S]*claude --resume [0-9a-f-]{36}/);
  const notes = issues.filter((item: Issue) => item.labels.some(({ name }) => name === "now"));
  assert.equal(notes.length, 1);
  assert.match(notes[0].body, /## Waiting on you\n\n- \[Ticket 2\]/);
});

test("the loop stops at --max, and after two tickets in a row that stay open", () => {
  const closes = `issue.state = "closed"; console.log("{}");`;
  const limited = stage([issue(1), issue(2)], closes);
  assert.equal(limited.run("--max", "1").status, 0);
  assert.equal(limited.read().prompts.length, 1);

  const stuck = stage([issue(1), issue(2), issue(3)], `console.log("{}");`);
  assert.equal(stuck.run().status, 0);
  assert.equal(stuck.read().prompts.length, 2);
});

test("a Claude Code that fails before any work leaves its ticket startable", () => {
  const loop = stage([issue(1), issue(2)], `console.log(JSON.stringify({ is_error: true }));`);
  assert.equal(loop.run().status, 1);
  const { issues, comments, prompts } = loop.read();
  assert.equal(prompts.length, 1);
  assert.deepEqual(numbers(startable(issues, ["M1 Live"])), [1, 2]);
  assert.deepEqual(comments, []);
  assert.equal(loop.hasWorktree(1), false);
});

test("a Claude Code cut off in the middle keeps its work and ends the loop", () => {
  const loop = stage(
    [issue(1), issue(2)],
    `fs.writeFileSync("half-done.txt", ""); console.log(JSON.stringify({ is_error: true }));`,
  );
  assert.equal(loop.run().status, 0);
  const { issues, comments, prompts } = loop.read();
  assert.equal(prompts.length, 1);
  assert.match(comments[0], /cut off/);
  assert.deepEqual(issues[0].labels, [{ name: "ready-for-human" }]);
  assert.equal(loop.hasWorktree(1), true);
});
