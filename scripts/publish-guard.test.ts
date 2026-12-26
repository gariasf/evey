import assert from "node:assert/strict";
import { test } from "node:test";
import { classify, privateIn, repositoryOf } from "./publish-guard.ts";

test("fixed rules find secrets and the owner's terms, and name only the kind", () => {
  const found: [string, RegExp][] = [
    [`token: github_pat_${"a1".repeat(20)}`, /GitHub token/],
    [`sk-ant-api03-${"aB3".repeat(12)}`, /API key/],
    ["-----BEGIN OPENSSH PRIVATE KEY-----", /private key/],
    ["https://someone:hunter2@example.test/x", /password/],
    [`EVEY_ASSISTANT_KEY=${"aB3".repeat(14)}x`.replace("=", " "), /evey's keys/],
    ["http://kettle.tail1234.ts.net:8022", /tailnet/],
    ["We went to Green Grocer", /private terms/],
  ];
  for (const [text, kind] of found) {
    const kinds = privateIn(text, ["green grocer"]);
    assert.equal(kinds.length, 1, text);
    assert.match(kinds[0], kind);
  }
  assert.deepEqual(
    privateIn("http://127.0.0.1:8021 7e711e66b6bad0c0f145129728be271f3c00b3ae a plain line", []),
    [],
  );
});

test("a session's gh reads, writes this repository's issues and PRs, and nothing else", () => {
  const kind = (line: string) => classify(line.split(" "), "gariasf/evey").kind;
  for (const line of [
    "issue view 1 --comments",
    "pr checks 2 --watch",
    "api repos/gariasf/evey/issues/1 --jq .title",
    "api graphql -f query={viewer{login}}",
    "auth git-credential get",
  ]) {
    assert.equal(kind(line), "read", line);
  }
  for (const line of [
    "issue comment 1 --body x",
    "pr create -R gariasf/evey --title x",
    "pr create --title x --body --help",
    "api --method POST repos/gariasf/evey/issues/1/sub_issues -F sub_issue_id=2",
    "api repos/{owner}/{repo}/issues -f title=x",
  ]) {
    assert.equal(kind(line), "write", line);
  }
  for (const line of [
    "pr merge 2 --squash",
    "api -X PUT repos/gariasf/evey/pulls/2/merge",
    "api -XPUT repos/gariasf/evey/pulls/2/merge",
    "api -iXPUT repos/gariasf/evey/pulls/2/merge",
    "api -H X-HTTP-Method-Override:PUT repos/gariasf/evey/pulls/2/merge",
    "api --method=PUT repos/gariasf/evey/contents/a",
    "api graphql -f query=mutation{x}",
    "api graphql -F query=@file",
    "issue comment 1 --repo=someone/else --body x",
    "api repos/someone/else/issues -f title=x",
    "gist create a",
    "auth token",
    "release create v1",
    "repo edit --visibility public",
    "secret set X",
    "extension exec x",
  ]) {
    assert.equal(kind(line), "refused", line);
  }
});

test("a ticket that waits for the owner is closed to other sessions", () => {
  const kind = (...args: string[]) =>
    classify(args, "gariasf/evey", ["296", "310", "297-equipment-counts"]).kind;
  assert.equal(kind("issue", "view", "296"), "read");
  assert.equal(kind("issue", "comment", "298", "--body", "See /issues/296/ first"), "write");
  assert.equal(kind("pr", "create", "--title", "x", "--body", "Not #296"), "write");
  for (const args of [
    ["issue", "comment", "296", "--body", "agree"],
    ["issue", "comment", "#0296", "--body", "agree"],
    ["issue", "comment", "--body", "agree", "https://github.com/gariasf/evey/issues/296#top"],
    ["pr", "comment", "310", "--body", "agree"],
    ["pr", "comment", "297-equipment-counts", "--body", "agree"],
    ["api", "repos/gariasf/evey/issues/296/comments", "-f", "body=agree"],
    ["api", "-X", "PATCH", "repos/gariasf/evey/issues/comments/1", "-f", "body=agree"],
  ]) {
    assert.equal(kind(...args), "refused", args.join(" "));
  }
});

test("a repository is read from both kinds of address", () => {
  assert.equal(repositoryOf("https://github.com/gariasf/evey"), "gariasf/evey");
  assert.equal(repositoryOf("git@github.com:gariasf/evey.git"), "gariasf/evey");
});
