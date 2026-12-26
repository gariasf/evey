// The tests' stage for the ticket loop: a real git repository and clone, a `gh` that keeps
// GitHub's side in a file, and a `claude` whose sessions and verdicts are scripted.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fine = { stop: false, reasons: [] };

export function stage(
  issues: object[],
  session: string,
  verdicts: object = {},
  pulls: object[] = [],
) {
  const root = mkdtempSync(join(tmpdir(), "evey-tickets-"));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  for (const directory of ["bin", "example"]) mkdirSync(join(root, directory));
  const origin = join(root, "example", "origin.git");
  const checkout = join(root, "evey");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(root, "clone", "--quiet", origin, checkout);
  git(checkout, "commit", "--quiet", "--allow-empty", "--message", "Start");
  git(checkout, "push", "--quiet", "origin", "HEAD:main");

  const file = join(root, "state.json");
  writeFileSync(
    file,
    JSON.stringify({
      issues,
      pulls,
      comments: [],
      prompts: [],
      sessions: [],
      judged: [],
      refused: [],
      verdicts: { publish: fine, merge: fine, ...verdicts },
    }),
  );
  const command = (name: string, script: string) =>
    writeFileSync(
      join(root, "bin", name),
      `#!${process.execPath}
const fs = require("node:fs");
const read = () => JSON.parse(fs.readFileSync(${JSON.stringify(file)}, "utf8"));
const state = read();
const save = (value = state) => fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify(value));
const note = (list, entry) => { const now = read(); now[list].push(entry); save(now); };
const args = process.argv.slice(2);
const after = (flag) => args[args.indexOf(flag) + 1];
${script}`,
      { mode: 0o755 },
    );
  command(
    "gh",
    `const print = (value) => console.log(JSON.stringify(args.includes("--slurp") ? [value] : value));
    const comment = (number, body) => ({ number: Number(number), body, user: { login: "owner" }, created_at: new Date().toISOString() });
    const labelled = (names) => names.map((name) => ({ name }));
    if (args[0] === "pr") {
      const number = 200 + state.pulls.length + 1;
      state.pulls.push({ number, title: after("--title"), body: after("--body"), draft: false, merged_at: null });
      save();
      process.exit();
    }
    if (args[0] === "issue") { state.comments.push(comment(args[2], "from a session")); save(); process.exit(); }
    const method = args.includes("--method") ? after("--method") : "GET";
    const path = args.find((arg) => arg.startsWith("repos/") || arg === "user");
    const [, , , kind, number, part, name] = path.split("?")[0].split("/");
    const issue = state.issues.find((issue) => issue.number === Number(number));
    const pull = state.pulls.find((pull) => pull.number === Number(number));
    const shown = (pull) => ({ ...pull, html_url: "", base: { ref: "main" },
      head: { sha: "head-" + (pull.number - 200), ref: "ticket-" + (pull.number - 200), repo: { full_name: pull.fork ? "stranger/origin" : "example/origin" } } });
    const { execFileSync } = require("node:child_process");
    const changed = (...flags) => execFileSync("git", ["-C", ${JSON.stringify(origin)}, "diff", ...flags, "main", "ticket-" + (pull.number - 200)], { encoding: "utf8" });
    if (path === "user") print({ login: "owner" });
    else if (kind === "milestones") print([{ title: "M1 Live" }]);
    else if (kind === "commits") print({ check_runs: [{ name: "verify (x)", status: "completed", conclusion: "success" }] });
    else if (kind === "pulls" && part === "merge") {
      pull.merge = JSON.parse(fs.readFileSync(0, "utf8"));
      pull.merged_at = "2026-01-02T10:00:00Z";
      state.issues.find((issue) => pull.body.includes("Closes #" + issue.number)).state = "closed";
      save();
    }
    else if (part === "comments" && method === "GET") print(kind === "pulls" ? [] : state.comments.filter((each) => each.number === Number(number)));
    else if (part === "reviews") print([]);
    else if (kind === "pulls" && part === "files") print(changed("--name-only").trim().split("\\n").map((filename) => ({ filename })));
    else if (kind === "pulls" && args.includes("--header")) console.log(changed());
    else if (kind === "pulls" && pull) print(shown(pull));
    else if (kind === "pulls") print(state.pulls.filter((pull) => Boolean(pull.merged_at && !pull.fork) === path.includes("closed")).map(shown));
    else if (method === "GET") print(issue ?? state.issues.filter(({ state }) => state === "open"));
    else {
      const body = JSON.parse(fs.readFileSync(0, "utf8"));
      if (part === "assignees") issue.assignees = method === "POST" ? [{ login: "owner" }] : [];
      else if (part === "comments") state.comments.push(comment(number, body.body));
      else if (part === "labels" && method === "POST") issue.labels.push(...labelled(body.labels));
      else if (part === "labels") issue.labels = issue.labels.filter((label) => label.name !== name);
      else if (method === "PATCH") issue.body = body.body;
      else state.issues.push({ ...body, number: 100, state: "open", html_url: "", assignees: [], milestone: null, labels: labelled(body.labels) });
      save();
    }`,
  );
  command(
    "claude",
    `const prompt = after("-p");
    if (args.includes("--json-schema")) {
      const publishing = prompt.startsWith("You are the last check");
      if (!publishing) note("judged", fs.readFileSync(0, "utf8"));
      const verdict = state.verdicts[publishing ? "publish" : "merge"];
      console.log(verdict === "broken" ? "" : JSON.stringify({ structured_output: verdict }));
    } else {
      note("prompts", prompt);
      const issue = state.issues.find((issue) => issue.number === Number(process.cwd().split("-").at(-1)));
      const resumed = args.includes("--resume");
      const transcripts = process.env.CLAUDE_CONFIG_DIR + "/projects/evey";
      fs.mkdirSync(transcripts, { recursive: true });
      fs.writeFileSync(transcripts + "/" + after(resumed ? "--resume" : "--session-id") + ".jsonl", "");
      state.prompts.push(prompt);
      ${session}
    }`,
  );

  const { GH_TOKEN: _, GITHUB_TOKEN: __, ...env } = process.env;
  const loop = join(import.meta.dirname, "tickets.ts");
  const options = {
    cwd: checkout,
    env: {
      ...env,
      HOME: "/home/invented-owner",
      CLAUDE_CONFIG_DIR: join(root, "claude"),
      PATH: `${join(root, "bin")}:${env.PATH}`,
    },
  };
  const read = () => JSON.parse(readFileSync(file, "utf8"));
  const pause = (milliseconds: number) => new Promise((done) => setTimeout(done, milliseconds));
  return {
    run: (...args: string[]) =>
      spawnSync(process.execPath, [loop, "--once", ...args], { ...options, encoding: "utf8" }),
    /** Runs the loop, signals it once it says `when`, and waits until all of it ended. */
    async interrupt(when: string, ...signals: NodeJS.Signals[]) {
      const front = spawn(process.execPath, [loop], {
        ...options,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      // The loop holds these pipes too, so they close when it has ended as well.
      const ended = new Promise((done) => front.on("close", done));
      for (const stream of [front.stdout, front.stderr]) {
        stream.on("data", (chunk) => {
          output += chunk;
        });
      }
      while (!output.includes(when)) await pause(50);
      for (const signal of signals) {
        front.kill(signal);
        await pause(900);
      }
      await ended;
      return output;
    },
    read,
    /** A comment from the owner's account, some seconds after everything that has happened. */
    reply(number: number, body: string, seconds = 5) {
      const state = read();
      const created_at = new Date(Date.now() + seconds * 1000).toISOString();
      state.comments.push({ number, body, user: { login: "owner" }, created_at });
      writeFileSync(file, JSON.stringify(state));
    },
    /** As if the owner had gone on in every session by hand, this many seconds from now. */
    touchSessions(seconds: number) {
      const directory = join(root, "claude", "projects", "evey");
      const time = Date.now() / 1000 + seconds;
      for (const name of readdirSync(directory)) utimesSync(join(directory, name), time, time);
    },
    judge(verdict: object) {
      const state = read();
      state.verdicts.merge = verdict;
      writeFileSync(file, JSON.stringify(state));
    },
    hasWorktree: (number: number) => existsSync(join(root, `evey-${number}`)),
    branches: () => git(origin, "branch", "--format=%(refname:short)").split("\n"),
    main: () => git(origin, "rev-parse", "main"),
  };
}
