# The ticket loop and the Now note

Two commands, run on the owner's machine from the main checkout. They need Node 24, `gh` and `claude`, both signed in.

## `npm run tickets`

Starts one Claude Code session per startable ticket, one after another, each in a fresh context. It takes tickets as Session start in `workflow.md` does: the live milestone's, or the next charted one's while the live one waits only on the owner; unblocked, unassigned, lowest number first. A build ticket starts with `/implement`, a map ticket with "Resolve #<n>". Grilling tickets are never started: they need the owner.

- `npm run tickets -- --max 2` starts two tickets at most.
- **Each session** works in its own worktree beside the checkout, `../evey-<n>`, on `origin/main` as it is then. Nobody answers questions, so it takes the option it would recommend and records it under Choices in its PR.
- **Permissions.** Sessions run in Claude Code's auto mode, which refuses to merge a PR that no person approved. The loop allows `gh pr merge`, because Review in `workflow.md` has agents merge their own PRs. Anything else auto mode refuses stays refused.
- **A ticket that closes** has its worktree removed, and the next one starts.
- **A ticket that stays open** changes from `ready-for-agent` to `ready-for-human`. A comment on it gives the command that resumes the session and says how to hand the ticket back to agents. Two in a row end the loop, and so does a Claude Code that fails, as at a usage limit.
- **Stopping it** with Ctrl-C stops the session too. Its ticket stays assigned and its worktree stays, so the note lists it under "Started, not finished". To start it again, remove both.
- **What a session printed last** is in `.git/tickets/<n>.json`.

## `npm run now`

Rewrites the issue labelled `now` from GitHub's own state: what waits on the owner, what is under way, what can start, the last ten PRs merged, and the choices agents made in them. The loop does the same after every ticket. `npm run now -- --print` only prints it.

Nobody edits the note by hand: to change what it says, change the ticket or the PR it comes from. To undo a choice it lists, open a ticket that says so.
