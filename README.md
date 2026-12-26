# evey

A kitchen terminal and its backoffice.

- **The terminal** is a dedicated screen on the fridge door. It shows the plan and its recipes, and runs cooking sessions step by step, saying how long each step takes.
- **The backoffice** is where recipes, the pantry and weekend plans are edited.

**Status:** [M4 Can cook now](https://github.com/gariasf/evey/milestone/4) is the live milestone, as of 2026-12-24. What works today: recipes are planned in the backoffice, on the phone, each with a batch multiplier, and cooked on the terminal step by step, with each step's minutes, Back and undo. The terminal's home shows the plan. The shopping list follows the plan by shop, and ticking a line puts its ingredient on hand. The server runs on the owner's Umbrel and backs the private store up every night. The list opens and keeps its ticks offline at the shop, Kitchen says what is on hand, and a recipe joins by pasting it and approving it in review. What can be cooked now from what is on hand comes next.

## Where things are

- How work moves: `docs/agents/workflow.md`
- Research so far: `docs/research/`
- Device UI prototype: branch `prototype/device-ui`, which is never merged

## Credit

The starting recipe set is Shota Horii's *Aisle to Tokyo* series (TikTok @aisletotokyo), transcribed for personal use in japanese-batch-kitchen. Each recipe links to its source video.
