# evey

A kitchen terminal and its backoffice.

- **The terminal** is a dedicated screen on the fridge door. It shows recipes, runs cooking sessions step by step with timers, and knows what is in the pantry and the fridge ("can cook now").
- **The backoffice** is where recipes, the pantry and weekend plans are edited.

**Status:** [M2 Plan & Shop](https://github.com/gariasf/evey/milestone/3) is the live milestone, as of 2026-12-22. What works today: recipes are planned in the backoffice, on the phone, each with a batch multiplier, and cooked on the terminal step by step, with timers for its walk-away steps, the buzzer and undo. The terminal's home shows the plan. The shopping list follows the plan by shop, and ticking a line puts its ingredient on hand. The server runs on the owner's Umbrel and backs the private store up every night. The list offline at the shop and the pantry's own page are the rest of M2's work, and "can cook now" comes after them.

## Where things are

- How work moves: `docs/agents/workflow.md`
- Research so far: `docs/research/`
- Device UI prototype: branch `prototype/device-ui`, which is never merged

## Credit

The starting recipe set is Shota Horii's *Aisle to Tokyo* series (TikTok @aisletotokyo), transcribed for personal use in japanese-batch-kitchen. Each recipe links to its source video.
