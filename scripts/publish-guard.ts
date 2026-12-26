// Stands between an unattended session and GitHub: its `git push` and its `gh` run through
// here, and nothing leaves that this refuses. docs/agents/tickets-loop.md, What a session may
// publish.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { judge } from "./judge.ts";

const mostImages = 100;
const mostText = 400_000;

const secrets: [string, RegExp][] = [
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["a GitHub token", /\b(gh[opsur]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/],
  [
    "an API key",
    /\b(sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{35}|xox[abprs]-\S{10,})/,
  ],
  ["a signed token", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./],
  // server/store.ts makes evey's tokens and keys as 32 random bytes in base64url.
  [
    "what looks like one of evey's keys",
    /(?<![A-Za-z0-9_+/=-])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{43}(?![A-Za-z0-9_+/=-])/,
  ],
  ["a password in an address", /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i],
  ["a tailnet name", /\b[a-z0-9-]+\.ts\.net\b/i],
];

/** What fixed rules refuse, named by kind so that the refusal repeats nothing private. */
export function privateIn(text: string, terms: string[]): string[] {
  const lower = text.toLowerCase();
  return [
    ...secrets.filter(([, pattern]) => pattern.test(text)).map(([kind]) => kind),
    ...(terms.some((term) => lower.includes(term.toLowerCase()))
      ? ["one of the owner's private terms, or this machine's name or home folder"]
      : []),
  ];
}

export type Call = { kind: "read" | "refused" } | { kind: "write"; prose: boolean };

const reads: Record<string, string[]> = {
  issue: ["view", "list", "status"],
  pr: ["view", "list", "diff", "checks", "status"],
  run: ["view", "list", "watch", "download"],
  repo: ["view"],
  release: ["view", "list"],
  label: ["list"],
  search: ["issues", "prs", "code", "commits", "repos"],
  auth: ["status", "git-credential"],
};
const writes: Record<string, string[]> = {
  issue: ["create", "edit", "comment", "close", "reopen"],
  pr: ["create", "edit", "comment", "ready", "close", "reopen"],
};
const proseFlag =
  /^(-t|-b|-F|-c|--title|--body|--body-file|--comment|--fill\S*|--description)(=|$)/;
const apiValueFlag =
  /^(-X|-f|-F|-H|-q|-t|-p|--method|--field|--raw-field|--header|--jq|--template|--preview|--cache|--hostname|--input)$/;

/** Only what is listed here passes: a command nobody thought of is refused. */
export function classify(args: string[], repository: string, waiting: string[] = []): Call {
  const refused: Call = { kind: "refused" };
  // A comment there would read as the owner's answer: both have the same account.
  const isWaiting = (target: string) =>
    [target, ...target.split("/")].some((part) =>
      waiting.includes(part.replace(/^#?0*/, "").replace(/[#?].*$/, "")),
    );
  const [group = "", verb = ""] = args;
  const asksForHelp = args.length <= 3 && args.at(-1) === "--help";
  if (args.length === 1 && group === "--version") return { kind: "read" };
  if (asksForHelp && args.slice(0, -1).every((arg) => !arg.startsWith("-")))
    return { kind: "read" };

  if (group === "api") {
    if (args.some((arg) => /method-override/i.test(arg))) return refused;
    let endpoint = "";
    let method = "";
    let hasFields = false;
    for (let index = 1; index < args.length; index++) {
      const arg = args[index];
      const [, joined] = /^(?:-X|--method=)(.+)$/.exec(arg) ?? [];
      if (joined) method = joined.replace(/^=/, "");
      if (/^(-f|-F|--field|--raw-field|--input)/.test(arg)) hasFields = true;
      // "-iXPUT" would hide its method from the lines above.
      if (/^--hostname|^-i./.test(arg)) return refused;
      if (apiValueFlag.test(arg)) {
        if (/^(-X|--method)$/.test(arg)) method = args[index + 1] ?? "";
        index++;
      } else if (!arg.startsWith("-")) {
        if (endpoint) return refused;
        endpoint = arg;
      }
    }
    const path = endpoint
      .replace(/^https:\/\/api\.github\.com/, "")
      .replace(/^\//, "")
      .replace("{owner}/{repo}", repository);
    if (path === "graphql") {
      return args.some((arg) => /\bmutation\b|=@|^-$|--input/.test(arg))
        ? refused
        : { kind: "read" };
    }
    method = (method || (hasFields ? "POST" : "GET")).toUpperCase();
    if (method === "GET") return { kind: "read" };
    const prefix = `repos/${repository}/`.toLowerCase();
    if (!path.toLowerCase().startsWith(prefix) || isWaiting(path)) return refused;
    const rest = path.slice(prefix.length);
    // An edited comment could put words in the owner's mouth.
    if (rest.startsWith("issues/comments")) return refused;
    if (
      !/^(issues|milestones|labels)(\/[\w%./-]+)?$|^pulls(\/\d+)?(\/comments|\/reviews)?$/.test(
        rest,
      )
    ) {
      return refused;
    }
    return { kind: "write", prose: !/\/(assignees|labels|dependencies|sub_issues?)\b/.test(rest) };
  }

  if (reads[group]?.includes(verb)) return { kind: "read" };
  if (!writes[group]?.includes(verb)) return refused;
  const elsewhere = args.some((arg, index) => {
    const [, joined] = /^(?:-R=?|--repo=)(.+)$/.exec(arg) ?? [];
    const target = joined ?? (/^(-R|--repo)$/.test(arg) ? args[index + 1] : undefined);
    return target !== undefined && target.toLowerCase() !== repository.toLowerCase();
  });
  // What a text says may name a waiting ticket; what the command acts on may not.
  const targets = args.filter(
    (arg, index) => !proseFlag.test(arg) && !proseFlag.test(args[index - 1] ?? ""),
  );
  if (elsewhere || targets.some(isWaiting)) return refused;
  return {
    kind: "write",
    prose: group === "pr" && verb === "create" ? true : args.some((arg) => proseFlag.test(arg)),
  };
}

const question = (fixtures: string[]) => `You are the last check before text and images are \
published in evey's public GitHub repository, where strangers read them. evey is a kitchen terminal \
that one person, "the owner", builds and uses at home.

Set stop to true if the evidence holds any of these:

- A secret: a password, token, key, or a link that gives access by itself.
- What identifies the owner's home or setup: a home or IP address in real use, a host name, a domain, \
a network name, an account name other than their GitHub login, a path that shows a user name.
- Personal details of the owner or anyone else: health, money, whereabouts, habits, contact details, \
messages.
- The owner's own kitchen data, given as theirs: what is on hand, what they own, the shops they use, \
what they plan or cooked.
- Recipe content from anywhere but the invented fixtures: a real recipe's ingredients, quantities, \
steps, notes or source link, also inside a picture.
- Anything taken from a private repository or from the live store beyond plain totals.

A picture or text of evey's own pages is drawn from invented fixtures unless something in it says \
otherwise. So a list of kinds of equipment or utensils with counts is fine, and so is a page whose \
recipes are all fixtures. It is the owner's when the text says so, when it names a brand, a shop or a \
recipe that isn't a fixture, or when it comes from the live store.

These are fine: code, invented test data, the fixture recipes (${fixtures.join(", ")}) and new \
fixtures plainly made up for a test, example and loopback addresses, public documentation, what the \
owner decided about the product, and that the owner checked or accepted something.

If you cannot tell whether something is real or invented, set stop to true. In reasons, say which kind \
it is and where it stands, and never repeat the private thing itself.`;

type Settings = {
  repository: string;
  checkout: string;
  gh: string;
  git: string;
  claude: string;
  /** Tickets that wait for the owner, their PRs and branches: closed to other sessions. */
  waiting: string[];
};

/** The owner's own terms, one per line, kept where git never publishes them. */
export const termsFile = (checkout: string) => join(checkout, ".git", "tickets", "private-terms");

function refusal(text: string, images: Buffer[], prose: boolean, settings: Settings) {
  const file = termsFile(settings.checkout);
  const own = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  const terms = [...own, homedir(), hostname()].map((term) => term.trim());
  const found = privateIn(
    text,
    terms.filter((term) => term.length >= 4 && term !== "localhost" && term !== "/root"),
  );
  if (found.length > 0) return found;
  if (!prose) return [];
  if (text.length > mostText || images.length > mostImages) {
    return ["it is too much to check at once: publish it in smaller parts"];
  }
  const recipes = join(settings.checkout, "fixtures", "store", "recipes");
  const fixtures = existsSync(recipes) ? readdirSync(recipes) : [];
  try {
    const verdict = judge(question(fixtures), text, {
      images,
      model: "sonnet",
      claude: settings.claude,
    });
    if (!verdict.stop) return [];
    return verdict.reasons.length > 0 ? verdict.reasons : ["the check gave no reason"];
  } catch {
    return ["the check could not run, and nothing is published without it"];
  }
}

const refuse = (what: string, reasons: string[]): never => {
  console.error(`Refused by scripts/publish-guard.ts: ${what}`);
  for (const reason of reasons) console.error(`- ${reason}`);
  console.error(
    "Nothing was published. Take the cause out, of every commit too, and try again. Don't look for another way to publish it: if it has to be public, leave it for the owner.",
  );
  process.exit(1);
};

function prePush(url: string, refs: string, settings: Settings) {
  const git = (...args: string[]) =>
    execFileSync(settings.git, ["-c", "core.quotePath=false", ...args], {
      maxBuffer: 256 * 1024 * 1024,
    });
  if (repositoryOf(url)?.toLowerCase() !== settings.repository.toLowerCase()) {
    refuse("a push to another repository", [`sessions push to ${settings.repository} only`]);
  }
  // Asked of GitHub itself: the clone's own idea of what is published could be wrong.
  const published = git("ls-remote", "--heads", url)
    .toString()
    .split("\n")
    .map((line) => line.split("\t")[0])
    .filter((commit) => commit && spawnSync(settings.git, ["cat-file", "-e", commit]).status === 0);
  for (const line of refs.split("\n").filter(Boolean)) {
    const [, commit, target] = line.split(" ");
    if (!target.startsWith("refs/heads/") || target === "refs/heads/main") {
      refuse(`a push to ${target}`, ["sessions push to branches of their own, never to main"]);
    }
    if (/^0+$/.test(commit)) continue;
    const unpublished = [commit, "--not", ...published];
    const messages = git("log", "--format=%B", ...unpublished).toString();
    const patch = [
      "log",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--diff-merges=remerge",
    ];
    const added = git(...patch, "--format=", "--patch", ...unpublished)
      .toString()
      .split("\n")
      .filter((line) => line.startsWith("+"))
      .join("\n");
    const images: Buffer[] = [];
    let holder = "";
    for (const stat of git(...patch, "--format=commit %H", "--numstat", ...unpublished)
      .toString()
      .split("\n")) {
      if (stat.startsWith("commit ")) holder = stat.slice("commit ".length);
      const [, path] = /^-\t-\t(.+)$/.exec(stat) ?? [];
      if (!path) continue;
      if (git("ls-tree", holder, "--", path).length === 0) continue;
      if (!path.toLowerCase().endsWith(".png")) {
        refuse(`a push of ${path}`, ["a binary file other than a PNG can't be checked"]);
      }
      images.push(git("show", `${holder}:${path}`));
    }
    if (messages === "" && added === "" && images.length === 0) continue;
    const reasons = refusal(`${messages}\n${added}`, images, true, settings);
    if (reasons.length > 0) refuse(`the push to ${target}`, reasons);
  }
}

/** Everything the command would send: its arguments, the files they name and its input. */
function sent(args: string[], input: string) {
  const files = args
    .flatMap((arg) => [arg, arg.replace(/^@/, ""), arg.replace(/^[^=]*=@?/, "")])
    .filter((path) => path !== "" && existsSync(path) && statSync(path).isFile());
  return [...args, ...[...new Set(files)].map((path) => readFileSync(path, "utf8")), input].join(
    "\n",
  );
}

function gh(args: string[], settings: Settings) {
  const call = classify(args, settings.repository, settings.waiting);
  if (call.kind === "refused") {
    refuse(`gh ${args.slice(0, 2).join(" ")}`, [
      "sessions read, and write this repository's issues and PRs, but not one that waits for the owner. The loop merges",
    ]);
  }
  let input: string | undefined;
  if (call.kind === "write") {
    if (args.some((arg) => /(^|=|@)-$/.test(arg))) input = readFileSync(0, "utf8");
    const reasons = refusal(sent(args, input ?? ""), [], call.prose, settings);
    if (reasons.length > 0) refuse(`gh ${args.slice(0, 2).join(" ")}`, reasons);
  }
  const { GH_TOKEN: _, ...env } = process.env;
  const result = spawnSync(settings.gh, args, {
    env,
    input,
    stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
  });
  process.exit(result.status ?? 1);
}

/** "owner/name" of a GitHub address, or of a local path in the tests. */
export const repositoryOf = (url: string) => /([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(url)?.[1];

/**
 * Writes the commands a session gets in place of `git` and `gh`, and returns its environment.
 * GH_TOKEN is no token: a `gh` or `git` reached past these commands can't sign in with it.
 */
export function guardEnvironment(directory: string, settings: Settings): NodeJS.ProcessEnv {
  if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN) {
    throw new Error(
      "Unset GH_TOKEN and GITHUB_TOKEN: sessions would inherit them. Use gh auth login",
    );
  }
  const commands = join(directory, "commands");
  const hooks = join(directory, "hooks");
  for (const each of [commands, hooks]) mkdirSync(each, { recursive: true });
  const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
  const guard = [process.execPath, import.meta.filename, JSON.stringify(settings)]
    .map(quote)
    .join(" ");
  const write = (path: string, script: string) =>
    writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  write(join(commands, "gh"), `exec ${guard} gh "$@"`);
  write(join(hooks, "pre-push"), `exec ${guard} pre-push "$2"`);
  write(
    join(commands, "git"),
    `case " $* " in
  *" push "*" --no-verify "*|*[Hh][Oo][Oo][Kk][Ss][Pp][Aa][Tt][Hh]*)
    echo "Refused by scripts/publish-guard.ts: a push goes through its check" >&2
    exit 1 ;;
esac
unset GH_TOKEN
exec ${quote(settings.git)} "$@"`,
  );
  writeFileSync(shellFile(directory), `export PATH=${quote(commands)}:"$PATH"\n`);
  return {
    ...process.env,
    PATH: `${commands}:${process.env.PATH}`,
    GH_TOKEN: "sessions-publish-through-the-guard",
    // A push waits for its check, which can take longer than a command's usual two minutes.
    BASH_DEFAULT_TIMEOUT_MS: "600000",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.hooksPath",
    GIT_CONFIG_VALUE_0: hooks,
  };
}

const shellFile = (directory: string) => join(directory, "shell");

/** Claude Code settings that put the commands first again after the owner's shell profile ran. */
export const guardSettings = (directory: string) => ({
  hooks: {
    SessionStart: [
      {
        hooks: [
          {
            type: "command",
            command: `cat '${shellFile(directory).replaceAll("'", `'\\''`)}' >> "$CLAUDE_ENV_FILE"`,
          },
        ],
      },
    ],
  },
});

if (import.meta.main) {
  const [json, command, ...rest] = process.argv.slice(2);
  const settings: Settings = JSON.parse(json);
  if (command === "pre-push") prePush(rest[0], readFileSync(0, "utf8"), settings);
  else gh(rest, settings);
}
