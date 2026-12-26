import assert from "node:assert/strict";
import { test } from "node:test";
import { asksTheOwner, type Candidate, checksRunning, fixedReasons } from "./merge-gate.ts";

const passing: Candidate = {
  draft: false,
  base: "main",
  body: "Closes #1\n\n## Decide\n\nNone: nothing a cook would notice.\n",
  files: ["server/recipe.ts", "server/recipe.test.ts"],
  checks: [
    { name: "verify (amd64)", status: "completed", conclusion: "success" },
    { name: "publish", status: "completed", conclusion: "skipped" },
  ],
};
const reasons = (change: Partial<Candidate>) => fixedReasons({ ...passing, ...change }).join(" ");

test("a PR with nothing against it has no reason to wait", () => {
  assert.equal(reasons({}), "");
});

test("a PR waits when its state, its CI or its Decide is anything but clear", () => {
  const check = (name: string, conclusion: string | null) => ({
    name,
    status: "completed",
    conclusion,
  });
  assert.match(reasons({ draft: true }), /draft/);
  assert.match(reasons({ base: "other" }), /main/);
  assert.match(reasons({ checks: [] }), /CI has not passed/);
  assert.match(reasons({ checks: [check("publish", "success")] }), /CI has not passed/);
  assert.match(
    reasons({ checks: [check("verify", "success"), check("verify 2", "cancelled")] }),
    /CI has not passed/,
  );
  assert.match(reasons({ body: "Closes #1" }), /doesn't say whether/);
  assert.match(reasons({ body: "## Decide\n\n<!-- Owner items. -->" }), /doesn't say whether/);
  assert.match(reasons({ body: "## Decide\n\n- High enough?" }), /asks the owner/);
});

test("a PR waits when it touches what the owner always sees first", () => {
  for (const file of [
    "docs/adr/0001-the-repo-is-public-recipe-content-stays-out.md",
    "CLAUDE.md",
    "docs/agents/workflow.md",
    "scripts/merge-gate.ts",
    ".github/workflows/ci.yml",
    "Dockerfile",
    ".gitignore",
    "package-lock.json",
    "server/assistant-key.ts",
    "host/wizard.sh",
  ]) {
    assert.match(reasons({ files: ["server/recipe.ts", file] }), /It changes/, file);
  }
});

test("a PR asks the owner when its Decide holds more than None", () => {
  assert.equal(asksTheOwner("## Decide\n\n- Is the row high enough? Yes, I think."), true);
  assert.equal(asksTheOwner("## Decide\n\nNone. The owner checked it."), false);
  assert.equal(asksTheOwner("Closes #1"), false);
});

test("checks are waited for until all have ended, and until there are any", () => {
  assert.equal(checksRunning([]), true);
  assert.equal(checksRunning([{ name: "verify", status: "in_progress", conclusion: null }]), true);
  assert.equal(checksRunning(passing.checks), false);
});
