# The ticket loop and the Now note

Two commands, run on the owner's machine from the main checkout. They need Node 24, `gh` and `claude`, both signed in.

## `npm run tickets`

Starts one Claude Code session per startable ticket, one after another, each in a fresh context. It takes tickets as Session start in `workflow.md` does: the live milestone's, or the next charted one's while the live one waits only on the owner; unblocked, unassigned, lowest number first. A build ticket starts with `/implement`, a map ticket with "Resolve #<n>". Grilling tickets are never started: they need the owner.

- `npm run tickets -- --max 2` starts two tickets at most, one after the other.
- **Each session** works in its own worktree beside the checkout, `../evey-<n>`, on `origin/main` as it is then. Nobody answers questions, so it takes the option it would recommend and records it under Choices in its PR.
- **Permissions.** Sessions run in Claude Code's auto mode and can't merge. What they publish is checked first, and the loop merges, both as below.
- **A ticket that closes** has its worktree removed, and the next one starts.
- **A ticket that stays open** changes from `ready-for-agent` to `ready-for-human`, with a comment that says what it asks. After two in a row the loop starts nothing new until one is answered.
- **It stays running** while tickets wait for an answer, and starts what an answer or a merge makes startable. `--once` ends it instead when nothing is left to do. A Claude Code that fails, as at a usage limit, ends it too.
- **Stopping it.** Ctrl-C once: the ticket under way goes through to its end, merge included, and no other starts. Ctrl-C again: the session ends now. Its work stays in its worktree, nothing more is merged, and its ticket goes to the owner with the command that resumes it; a ticket nothing was done on can simply start again. Closing the pane does the same as the second Ctrl-C.
- **A session that runs for two hours** is stopped in the same way, and the loop goes on.
- **What a session does** shows as it happens, a line per step. All of it, its subagents' steps too, is in `.git/tickets/<n>.jsonl`.

## Answering

Reply on the ticket or its PR, on GitHub, from anywhere. Within a minute or two the loop resumes the same session with what was said, once the ticket under way is through. The PR then goes through the same checks again.

- **Start with "agree"** ("yes", "ok" and "merge" do too) to take what was recommended. Only an answer like that lets a PR through for a path the owner always sees first, and only for the paths the ticket's comment named. The second Claude reads the answer, and still stops a PR for anything new.
- **Anything else** is taken as what to change, or as a question.
- **The last word counts.** "agree", then "wait, make it bigger", is not an agreement.
- **Comments made while its session works** are not read as an answer. Reply once it asks.
- **By hand** still works: `claude --resume` with the id from the ticket's comment. The checks here are not in front of a session resumed like that, and the loop leaves its comments alone.
- **Whose word it is.** Sessions comment from the owner's account, so a session of the loop can't write on a ticket that waits. One started by hand can: its note would reach the waiting session, which is told to tell the two apart, and the checks still hold.

## What merges without the owner

A session judges for itself whether the owner should see its PR first, and says so under Decide. The loop doesn't take its word alone. It squash-merges a PR only when all of these hold (`scripts/merge-gate.ts`), and otherwise leaves it to the owner with the reasons on the ticket:

- It comes from a branch of this repository, is marked ready and goes into `main`.
- CI passed on the very commit that is merged.
- Decide says "None".
- It touches nothing the owner always sees first: ADRs, `CLAUDE.md`, `docs/agents/`, `scripts/`, CI, the Dockerfile, `package.json` and its lock file, the licence, `host/`, and the code that makes keys or checks the public address.
- A second Claude, which sees only the ticket, the PR and its diff, finds nothing important for the owner. If it can't answer, the PR waits.

## What a session may publish

The repo is public, so a push publishes at once, before any PR. In a session, `git push` and `gh` go through `scripts/publish-guard.ts`, which lets nothing out that it hasn't checked:

- **Fixed rules** refuse private keys, tokens, API keys, evey's own keys, tailnet names, this machine's name and home folder, and the owner's private terms: one per line in `.git/tickets/private-terms`, which git never publishes. Shop names, a domain and an address belong there.
- **A second Claude** reads the text of every new commit, message, issue, PR and comment, and opens every image, looking for secrets, personal details, the owner's kitchen data and recipes that aren't fixtures.
- **If a check can't run, nothing is published.** Binary files other than PNGs are refused, as nothing can read them.
- **Pushes** go to this repository's branches only, never to `main` or a tag. `gh` reads, and writes this repository's issues and PRs, and nothing else.

A refusal names the kind of thing found, never the thing. This stops mistakes. It isn't a sandbox: a program set on getting round it on the owner's own machine could.

## `npm run now`

Rewrites the issue labelled `now` from GitHub's own state: what waits on the owner, what is under way, what can start, the last ten PRs merged, and the choices agents made in them. The loop does the same after every ticket. `npm run now -- --print` only prints it.

Nobody edits the note by hand: to change what it says, change the ticket or the PR it comes from. To undo a choice it lists, open a ticket that says so.
