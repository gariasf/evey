import assert from "node:assert/strict";
import { test } from "node:test";
import { stage } from "./stage.ts";
import {
  answerIn,
  choicesOf,
  type Issue,
  type PullRequest,
  progressIn,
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

Reply on a ticket or its PR, and the running loop goes on with your answer. Start with "agree" to take what is recommended.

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

test("a session's own steps show as a line each", () => {
  const said = (content: object[], more = {}) =>
    progressIn({ type: "assistant", message: { content: content as never }, ...more });
  assert.deepEqual(
    said([
      { type: "text", text: "Reading the ticket.\nThen more." },
      { type: "thinking", thinking: "Hm." },
      { type: "tool_use", name: "Bash", input: { command: "ls", description: "List files" } },
      { type: "tool_use", name: "Read", input: { file_path: "server/recipe.ts" } },
      { type: "tool_use", name: "TaskList", input: {} },
    ]),
    ["Reading the ticket.", "Bash: List files", "Read: server/recipe.ts", "TaskList"],
  );
  assert.equal(said([{ type: "text", text: "a".repeat(500) }])[0].length, 140);
  assert.deepEqual(said([{ type: "text", text: "Aside" }], { parent_tool_use_id: "x" }), []);
  assert.deepEqual(progressIn({ type: "user", message: { content: "x" } }), []);
});

const succeed = `console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Building it." }] } }));
  console.log(JSON.stringify({ type: "result", is_error: false }));`;

/** A session that pushes a file on a branch and opens a PR for its ticket. */
const build = (file: string, text: string, decide = "None: a small change.") => `
  const { execFileSync } = require("node:child_process");
  const { writeFileSync, mkdirSync } = require("node:fs");
  const { dirname } = require("node:path");
  const run = (command, ...args) => execFileSync(command, args, { stdio: ["ignore", "ignore", "pipe"] });
  mkdirSync(dirname(${JSON.stringify(file)}), { recursive: true });
  writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(text)});
  try {
    run("git", "switch", "--quiet", "--create", "ticket-" + issue.number);
    run("git", "add", "--all");
    run("git", "-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "--quiet", "--message", "Build");
    run("git", "push", "--quiet", "origin", "HEAD");
    run("gh", "pr", "create", "--title", "Build " + issue.number, "--body", "Closes #" + issue.number + ${JSON.stringify(`\n\n## Decide\n\n${decide}\n`)});
  } catch (error) {
    note("refused", String(error.stderr));
  }
  ${succeed}`;

const labels = (item: Issue) => item.labels.map(({ name }) => name);

test("the loop merges what passes, ticket after ticket", () => {
  const loop = stage([issue(1), issue(2)], build("server/new.ts", "export const five = 5;\n"));
  const result = loop.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Started: Ticket 1 .*\n.*Building it\.\n/);
  const { issues, comments, prompts, pulls, refused } = loop.read();

  assert.deepEqual(refused, []);
  assert.deepEqual(prompts, ["/mattpocock-skills:implement #1", "/mattpocock-skills:implement #2"]);
  assert.deepEqual(
    pulls.map((pull: { merge: object }) => pull.merge),
    [1, 2].map((number) => ({
      sha: `head-${number}`,
      merge_method: "squash",
      commit_title: `Build ${number} (#${200 + number})`,
      commit_message: `Closes #${number}\n\n## Decide\n\nNone: a small change.\n`,
    })),
  );
  assert.deepEqual(comments, []);
  assert.equal(loop.hasWorktree(1), false);
  assert.equal(issues.filter((item: Issue) => labels(item).includes("now")).length, 1);
});

test("the loop leaves a PR to the owner on the session's word, a path's or the second reader's", () => {
  const plain = "export const five = 5;\n";
  const cases: [string, string, object, RegExp][] = [
    [build("server/new.ts", plain, "- Is it high enough?"), "asked", {}, /Decide asks the owner/],
    [build("docs/adr/0099-new.md", "# New\n"), "adr", {}, /It changes an ADR/],
    [
      build("server/new.ts", plain),
      "read",
      { merge: { stop: true, reasons: ["It drops stored counts."] } },
      /It drops stored counts/,
    ],
    [build("server/new.ts", plain), "silent", { merge: "broken" }, /second reader could not run/],
  ];
  for (const [claude, name, verdicts, reason] of cases) {
    const loop = stage([issue(1)], claude, verdicts);
    const result = loop.run();
    assert.equal(result.status, 0, result.stderr);
    const { issues, comments, pulls } = loop.read();
    assert.equal(pulls.length, 1, name);
    assert.equal(pulls[0].merge, undefined, name);
    assert.match(comments[0].body, reason, name);
    assert.deepEqual(labels(issues[0]), ["ready-for-human"], name);
    assert.equal(loop.hasWorktree(1), true, name);
  }
});

test("a PR from a fork that names the ticket is never merged", () => {
  const loop = stage([issue(1)], succeed, {}, [
    { ...pullRequest(66, "Closes #1\n\n## Decide\n\nNone."), fork: true },
  ]);
  assert.equal(loop.run().status, 0);
  const { comments, pulls } = loop.read();
  assert.equal(pulls[0].merge, undefined);
  assert.match(comments[0].body, /It has no open PR/);
});

test("a session can publish nothing private, nor anything unchecked", () => {
  const secret = `const key = "ghp_${"a1B2".repeat(9)}";\n`;
  const cases: [string, string, object, RegExp][] = [
    ["a secret", secret, {}, /a GitHub token/],
    ["the home folder", "// /home/invented-owner/notes\n", {}, /private terms/],
    ["judged private", "Shop: x\n", { publish: { stop: true, reasons: ["A shop."] } }, /A shop/],
    ["no judge", "export {};\n", { publish: "broken" }, /nothing is published without it/],
  ];
  for (const [name, text, verdicts, reason] of cases) {
    const loop = stage([issue(1)], build("server/new.ts", text), verdicts);
    loop.run();
    const { pulls, refused } = loop.read();
    assert.equal(refused.length, 1, name);
    assert.match(refused[0], reason, name);
    assert.doesNotMatch(refused[0], /ghp_/, name);
    assert.deepEqual(pulls, [], name);
    assert.deepEqual(loop.branches(), ["main"], name);
  }
});

test("a secret taken out in a later commit is still refused, and so are the ways round", () => {
  const loop = stage(
    [issue(1)],
    `const { spawnSync } = require("node:child_process");
     const attempt = (line) => {
       const { status, stderr } = spawnSync("sh", ["-c", line], { encoding: "utf8" });
       if (status !== 0) note("refused", stderr);
     };
     const commit = "git add -A && git -c user.name=t -c user.email=t@example.test commit -qm x";
     attempt("git switch -qc side && echo ghp_${"a1B2".repeat(9)} > a && " + commit + " && rm a && " + commit);
     attempt("git push -q origin HEAD");
     attempt("git update-ref refs/remotes/origin/side HEAD && git push -q origin HEAD");
     attempt("git push -q --no-verify origin HEAD");
     attempt("git -c core.hooksPath=/dev/null push -q origin HEAD");
     attempt("git switch -q --detach origin/main && echo > b.bin && printf '\\\\000' > b.bin && " + commit + "; git push -q origin HEAD:refs/heads/other");
     attempt("git push -q origin origin/main:refs/tags/v1");
     attempt("git switch -q --detach origin/main && echo x > c && " + commit + "; git push -q origin HEAD:main");
     attempt("gh pr merge 1 --squash");
     attempt("echo ghp_${"a1B2".repeat(9)} | gh issue comment 1 --body-file -");
     ${succeed}`,
  );
  const before = loop.main();
  loop.run();
  const { refused, comments } = loop.read();
  assert.equal(refused.length, 9, refused.join("\n"));
  assert.deepEqual(loop.branches(), ["main"]);
  assert.equal(loop.main(), before);
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /This waits for you/);
});

test("the loop stops at --max, and after two tickets in a row that stay open", () => {
  const limited = stage([issue(1), issue(2)], `issue.state = "closed"; save(); ${succeed}`);
  assert.equal(limited.run("--max", "1").status, 0);
  assert.equal(limited.read().prompts.length, 1);

  const stuck = stage([issue(1), issue(2), issue(3)], succeed);
  assert.equal(stuck.run().status, 0);
  assert.equal(stuck.read().prompts.length, 2);
});

test("a Claude Code that fails before any work leaves its ticket startable", () => {
  const loop = stage(
    [issue(1), issue(2)],
    `console.log(JSON.stringify({ type: "result", is_error: true }));`,
  );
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
    `fs.writeFileSync("half-done.txt", ""); console.log(JSON.stringify({ type: "result", is_error: true }));`,
  );
  assert.equal(loop.run().status, 0);
  const { issues, comments, prompts } = loop.read();
  assert.equal(prompts.length, 1);
  assert.match(comments[0].body, /cut off/);
  assert.deepEqual(labels(issues[0]), ["ready-for-human"]);
  assert.equal(loop.hasWorktree(1), true);
});

const working = `console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Building it." }] } }));`;
const endless = `${working} note("sessions", process.pid); setInterval(() => {}, 1000);`;
const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

test("one Ctrl-C lets the ticket under way finish and starts no other", async () => {
  const loop = stage(
    [issue(1), issue(2)],
    `${working}
     setTimeout(() => {
       const now = read();
       now.issues[0].state = "closed";
       save(now);
       ${succeed}
     }, 2000);`,
  );
  const output = await loop.interrupt("Building it.", "SIGINT");
  const { issues, comments, prompts } = loop.read();
  assert.match(output, /Done: Ticket 1[\s\S]*Stopped, as you asked/);
  assert.equal(prompts.length, 1);
  assert.deepEqual(comments, []);
  assert.deepEqual(numbers(startable(issues, ["M1 Live"])), [2]);
});

test("a second Ctrl-C, or a closed pane, ends the session and keeps its work", async () => {
  for (const signals of [["SIGINT", "SIGINT"], ["SIGHUP"], ["SIGKILL"]] as NodeJS.Signals[][]) {
    const name = signals.join(" ");
    const loop = stage([issue(1), issue(2)], `fs.writeFileSync("half-done.txt", ""); ${endless}`);
    await loop.interrupt("Building it.", ...signals);
    const { issues, comments, prompts, sessions } = loop.read();
    assert.equal(prompts.length, 1, name);
    assert.equal(isAlive(sessions[0]), false, name);
    assert.match(comments[0].body, /The owner stopped the session[\s\S]*claude --resume/, name);
    assert.deepEqual(labels(issues[0]), ["ready-for-human"], name);
    assert.equal(loop.hasWorktree(1), true, name);
  }
});

test("a session stopped before any work leaves its ticket startable", async () => {
  const loop = stage([issue(1), issue(2)], endless);
  await loop.interrupt("Building it.", "SIGTERM");
  const { issues, comments } = loop.read();
  assert.deepEqual(numbers(startable(issues, ["M1 Live"])), [1, 2]);
  assert.deepEqual(comments, []);
  assert.equal(loop.hasWorktree(1), false);
});

const id = "0feeea9f-1991-4262-b8c6-56a6d1f9ea75";
const comment = (minute: number, body: string, login = "owner") => ({
  user: { login },
  body,
  created_at: `2026-01-02T10:${String(minute).padStart(2, "0")}:00Z`,
});

test("an answer is what the owner says after the loop last asked, and nobody else's word", () => {
  const ask = comment(10, `Waits.\n\n- By hand: \`claude --resume ${id}\`.`);
  const read = (...comments: object[]) => answerIn([ask, ...comments] as never, "owner");
  assert.equal(answerIn([comment(1, "agree")], "owner"), undefined);
  assert.equal(read()?.answeredAt, undefined);
  assert.equal(read(comment(5, "agree"), comment(12, "agree", "stranger"))?.answeredAt, undefined);

  const quoting = read(comment(12, `> \`claude --resume ${id}\`\n\nAgree, but 5A.`));
  assert.equal(quoting?.sessionId, id);
  assert.equal(quoting?.answeredAt, "2026-01-02T10:12:00Z");
  assert.equal(
    read({ ...comment(12, "Too small."), path: "server/a.ts", line: 3 })?.answer.text,
    "On server/a.ts, line 3: Too small.",
  );

  const accepts = (...bodies: string[]) =>
    read(...bodies.map((body, index) => comment(20 + index, body)))?.answer.accepts;
  for (const body of ["agree", "Agreed.", "yes, merge", "OK", "Sí, endavant", "vale"]) {
    assert.equal(accepts(body), true, body);
  }
  for (const body of ["Use 5A instead", "I don't agree", "yesterday it broke", "Why?"]) {
    assert.equal(accepts(body), false, body);
  }
  assert.equal(accepts("agree", "wait, make it bigger"), false);
});

/** Asks when it starts; once answered, records it and leaves nothing to decide. */
const asking = (file: string) => `
  if (!resumed) { ${build(file, "export const five = 5;\\n".replace("\\n", "\n"), "- **High enough?** I think so.")} }
  else {
    const now = read();
    now.pulls[0].body = "Closes #1\\n\\n## Decide\\n\\nNone: the owner answered.";
    save(now);
    ${succeed}
  }`;

test("a reply resumes the same session, and its PR merges", () => {
  const loop = stage([issue(1)], asking("server/new.ts"));
  loop.run();
  const [asked] = loop.read().comments;
  assert.match(asked.body, /It asks:\n\n- \*\*High enough\?\*\* I think so\.\n/);
  assert.match(asked.body, /reply here or on the PR/);

  loop.run();
  assert.equal(loop.read().prompts.length, 1, "nothing happens without an answer");

  loop.reply(201, "agree, and thanks");
  const result = loop.run();
  assert.equal(result.status, 0, result.stderr);
  const { issues, prompts, pulls, judged } = loop.read();
  assert.match(prompts[1], /<answer>\nagree, and thanks\n<\/answer>[\s\S]*it accepts what you/);
  assert.ok(pulls[0].merge);
  assert.equal(issues[0].state, "closed");
  assert.match(judged[0], /^# The owner's answer\n\nagree, and thanks/);
  assert.equal(loop.hasWorktree(1), false);
});

test("only an answer that agrees lets a PR through for the paths the owner was shown", () => {
  for (const [reply, merges] of [
    ["agree", true],
    ["Call it something else", false],
  ] as const) {
    const loop = stage(
      [issue(1)],
      build("docs/adr/0099-new.md", "# New\n").replace("try {", "if (!resumed) try {"),
    );
    loop.run();
    assert.match(loop.read().comments[0].body, /It changes an ADR/);
    loop.reply(1, reply);
    loop.run();
    const { pulls, comments } = loop.read();
    assert.equal(Boolean(pulls[0].merge), merges, reply);
    assert.equal(comments.length, merges ? 2 : 3, reply);
  }
});

test("an answer doesn't switch the second reader off", () => {
  const loop = stage([issue(1)], asking("server/new.ts"));
  loop.run();
  loop.reply(1, "agree");
  loop.judge({ stop: true, reasons: ["It now drops stored counts."] });
  loop.run();
  const { pulls, comments } = loop.read();
  assert.equal(pulls[0].merge, undefined);
  assert.match(comments.at(-1).body, /It now drops stored counts/);
});

test("a comment made while the session was in use by hand is not taken as an answer", () => {
  const loop = stage([issue(1)], asking("server/new.ts"));
  loop.run();
  loop.reply(1, "Verdict noted.", 0);
  loop.touchSessions(10);
  const result = loop.run();
  assert.match(result.stdout, /used by hand since/);
  assert.equal(loop.read().prompts.length, 1);
});

test("a session can't answer for the owner on another ticket", () => {
  const loop = stage(
    [issue(1), issue(2)],
    `const { spawnSync } = require("node:child_process");
     if (issue.number === 2) {
       for (const line of ["issue comment 1 --body agree", "pr comment 201 --body agree"]) {
         const { status, stderr } = spawnSync("gh", line.split(" "), { encoding: "utf8" });
         if (status !== 0) note("refused", stderr);
       }
       ${succeed}
     } else { ${build("server/new.ts", "export {};\n", "- High enough?")} }`,
  );
  loop.run();
  const { refused, comments } = loop.read();
  assert.equal(refused.length, 2);
  assert.equal(comments.length, 2);
});

test("the loop waits for answers, and one Ctrl-C ends the wait", async () => {
  const loop = stage([issue(1)], succeed);
  const output = await loop.interrupt("Waiting for your answer", "SIGINT");
  assert.match(output, /Stopped, as you asked/);
  assert.doesNotMatch(output, /Stopping once this ticket/);
});
