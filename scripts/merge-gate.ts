// Decides whether the loop may merge an unattended session's PR. Any reason here leaves it for
// the owner. docs/agents/tickets-loop.md, What merges without the owner.
import { judge } from "./judge.ts";

export type Check = { name: string; status: string; conclusion: string | null };
export type Candidate = {
  draft: boolean;
  base: string;
  body: string | null;
  files: string[];
  checks: Check[];
};

/** What the owner always sees first, whatever an agent thinks of the change. */
const ownerPaths: [RegExp, string][] = [
  [/^docs\/adr\//, "an ADR"],
  [
    /^(CLAUDE\.md|docs\/agents\/|scripts\/|\.claude\/)/,
    "the rules agents work under, or this loop",
  ],
  [
    /^(\.github\/|Dockerfile$|\.dockerignore$|\.gitignore$)/,
    "what CI runs, or what the image holds",
  ],
  [/^package(-lock)?\.json$/, "the dependencies or the commands"],
  [/^LICENSE$/, "the licence"],
  [
    /^(host\/|server\/(token|assistant-key|check-public-address)\.ts$)/,
    "keys, or how evey is reached",
  ],
];

export function section(body: string | null, heading: RegExp): string[] {
  const lines = (body ?? "").replaceAll("\r", "").split("\n");
  const start = lines.findIndex((line) => heading.test(line));
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  return (end < 0 ? rest : rest.slice(0, end)).filter((line) => line.trim() !== "");
}

export const decide = (body: string | null) =>
  section(body, /^## Decide/).filter((line) => !line.startsWith("<!--"));

export function asksTheOwner(body: string | null) {
  const [first] = decide(body);
  return first !== undefined && !/^none\b/i.test(first);
}

export const checksRunning = (checks: Check[]) =>
  checks.length === 0 || checks.some((check) => check.status !== "completed");

/** Reasons found without asking a model. */
export function fixedReasons({ draft, base, body, files, checks }: Candidate): string[] {
  const verified = checks.some(
    (check) => check.name.startsWith("verify") && check.conclusion === "success",
  );
  const failed = checks.some(
    (check) => !["success", "skipped", "neutral"].includes(check.conclusion ?? ""),
  );
  return [
    ...(draft ? ["The session left it as a draft."] : []),
    ...(base === "main" ? [] : ["It doesn't merge into main."]),
    ...(verified && !failed ? [] : ["CI has not passed."]),
    ...(decide(body).length === 0 ? ["Its Decide doesn't say whether the owner is needed."] : []),
    ...(asksTheOwner(body) ? ["Its Decide asks the owner something."] : []),
    ...ownerPaths
      .filter(([path]) => files.some((file) => path.test(file)))
      .map(([, what]) => `It changes ${what}.`),
  ];
}

const question = `An unattended agent built the ticket below for evey, a kitchen terminal and its \
backoffice that one owner uses at home. You have not seen its work before. Judge whether the owner \
should look at this PR before it merges. Merged code is offered to the owner's server as an update, \
and most mistakes can be amended later at little cost, so don't hold a PR for style, for taste in \
small things or to be safe.

Set stop to true if any of these holds:

- It needs the owner's eyes or hands: a new or clearly changed layout on the terminal, a check on the \
real panel, a check only the owner can do. Images in the PR don't stand in for that.
- It settles something the owner would want to settle: what evey does for them, a new input asked of \
them, something removed, a choice the ticket or an ADR left open and that is costly to change later.
- It can't be undone cheaply: stored data is dropped or rewritten, or a saved store no longer opens in \
the version before.
- It touches safety: keys, sign-in, what is reachable from outside the home, the diet rules, or how \
long food keeps.
- It doesn't do what the ticket asks, does clearly more, or claims a check that its evidence doesn't show.
- It weakens, skips or deletes a test or a check to pass.
- It publishes anything private: secrets, personal details, the owner's kitchen data, or recipe \
content that isn't an invented fixture.

In reasons, give one short sentence for each thing the owner should look at, and never repeat \
anything private.`;

/** What the owner said when asked about a PR, and what he had been shown as reasons. */
export type Answer = { text: string; accepts: boolean; shown: string };

/** An owner who accepts a PR has settled the paths it was held for, but no path it adds since. */
export const unsettled = (reasons: string[], answer?: Answer) =>
  reasons.filter(
    (reason) =>
      !(answer?.accepts && reason.startsWith("It changes ") && answer.shown.includes(reason)),
  );

const answered = `The owner has seen this PR as it stood when he was asked, and answered. His answer \
is in the evidence. Don't stop for anything it settles. Do stop if the PR doesn't do what he answered, \
or if something else that he hasn't seen meets the list above.`;

export function judgedReasons(
  ticket: string,
  body: string | null,
  diff: string,
  answer?: Answer,
): string[] {
  try {
    const { stop, reasons } = judge(
      answer ? `${question}\n\n${answered}` : question,
      `${answer ? `# The owner's answer\n\n${answer.text}\n\n` : ""}# The ticket\n\n${ticket}\n\n# The PR\n\n${body}\n\n# The diff\n\n${diff}`,
      { model: "opus" },
    );
    if (!stop) return [];
    return reasons.length > 0
      ? reasons
      : ["The second reader wants the owner to look, and didn't say why."];
  } catch {
    return ["The second reader could not run."];
  }
}
