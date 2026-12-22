# evey

evey is a kitchen terminal on the fridge door and the backoffice behind it, for cooking in batches at the weekend and eating through the week.

## Language

### The product

**Terminal**:
The dedicated screen on the fridge door that shows recipes, runs sessions and knows what can be cooked now.
_Avoid_: device, screen, display, kiosk

**Backoffice**:
Where recipes, the pantry, leftovers and plans are edited, from a phone or a computer.
_Avoid_: admin, dashboard, web app

**Server**:
What renders the terminal's frames, runs sessions and the conductor, and serves the backoffice.
_Avoid_: backend, hub

**Frame**:
One terminal screen as the server renders it: a 1-bit image at the panel's native resolution.
_Avoid_: screenshot, image, render

**Home**:
The terminal's screen outside a session: the plan, then the leftovers by eat-by date.
_Avoid_: dashboard, idle screen, start screen

**Owner input**:
Something the owner does that evey asks for, such as setting a plan or marking a leftover finished. The input log keeps each one's kind and time, nothing else, and the usage report counts them per week by kind.
_Avoid_: input (alone; a step's inputs are ingredients and earlier results), event, action

### Recipes

**Recipe**:
A dish's ingredients, quantities, steps and notes as its source published them, plus this project's labelled additions.

**Source**:
The published original a recipe is transcribed from, credited and linked from the recipe.

**Corpus**:
Every recipe evey knows. It lives in the private store, never in the public repo.
_Avoid_: library, catalogue, database

**Fixture recipe**:
An invented recipe that stands in for the corpus in tests, examples and screenshots.
_Avoid_: sample recipe, dummy recipe

**Private store**:
Where the corpus and the owner's data live, outside the public repo: the server's database and its off-machine backup.
_Avoid_: private corpus, private repo

**Ingredient**:
A food a recipe uses, known by the same name across recipes, the pantry and the shopping list.

**Step**:
One instruction in a recipe. Its inputs are ingredients and the results of earlier steps. Its result goes into exactly one later step, or is the finished dish.

**Step tree**:
The shape a recipe's steps form through their inputs, ending in the finished dish.

**Sub-recipe**:
A recipe whose dish is an ingredient of another recipe, cooked as a recipe of its own in the same session.

**Process grid**:
A recipe's step tree drawn as a table: ingredients down the left, each step a box spanning its inputs, merging rightward into the finished dish.
_Avoid_: flowchart, diagram

**Done-cue**:
What tells the cook a step is finished, such as "until translucent".
_Avoid_: doneness, until-condition

**Addition**:
Something this project adds to a recipe and labels as its own: a batch rating, keep time, servings estimate, air-fryer note, traditional version, tip, session ordering, or the equipment a step occupies and its round capacity.

**Adaptation**:
A labelled change to a recipe so that it keeps a diet rule.

**Diet rule**:
A food the owner's diet excludes. A recipe that breaks one is dropped or adapted.

**Batch rating**:
How well a recipe suits batch cooking: batch hero, batch OK, or cook fresh.

**Keep time**:
How long a recipe's dish keeps once cooked.

### Cooking

**Session**:
Cooking one or more recipes on the terminal, from the first step until the leftovers are put away.
_Avoid_: cook mode, cooking run

**Batch session**:
A session that cooks several recipes together.
_Avoid_: weekend session, prep session

**Conductor**:
What picks the next step across a session's recipes, as the session runs, within the limits of the equipment.
_Avoid_: scheduler

**Session start**:
The terminal's screen before a session's first step: the dish, its source credit, its process grid (or its ingredients when the grid doesn't fit) and the equipment and utensils to get out. Next starts the session.
_Avoid_: recipe screen, overview

**Step screen**:
The terminal's screen during a session: the current step in large type with its quantities, the conductor's next steps, and the timer strip.
_Avoid_: cook screen, card

**Timer strip**:
Every running walk-away step and its time left, visible throughout a session. While the terminal sleeps, each shows its end time instead.
_Avoid_: timer bar, timer list

**Timer done**:
A walk-away step's timer has rung: its done-cue shows above the current step until the next press.
_Avoid_: alarm, timer screen

**Put away**:
The terminal's screen after a session's last step: the leftover it made, its eat-by date, and its presses, froze all and froze some.
_Avoid_: session end screen, summary

**Undo**:
A long Move, walking back one of the last few presses: a step done with any timer it started, a word marked known, or a leftover press.
_Avoid_: back, cancel

**Hands-on step**:
A step that needs the cook throughout.
_Avoid_: active step, attended step, stay-with-it

**Walk-away step**:
A step that carries on by itself between its start and its end, such as a simmer or a marinade.
_Avoid_: passive step, unattended step

**Equipment**:
A kitchen item that a step occupies while it runs, such as a frying pan, a pot, the oven or the air fryer.
_Avoid_: tool, cookware

**Round**:
One pass of a step when the scaled food is more than its equipment holds at once. Each round repeats the step with its full timer.
_Avoid_: batch (a batch is the session's multiplier)

**Utensil**:
An item a recipe needs that no step occupies, such as a grater or a mortar.
_Avoid_: tool, gadget

### Words

**Vocabulary**:
The kitchen words evey can gloss, and the ingredients it can gloss when a line gives no amount, each with the owner's mark: known, needs a local word, or needs a how-to.
_Avoid_: dictionary, word list

**Gloss**:
Help set beside a word in a step or its ingredient lines, or with an ingredient line that gives no amount, where the owner marked it as needing help: its local word or its how-to. It belongs to the word in every recipe, so it is ours but not an addition.
_Avoid_: explanation, hint, tip, definition

**Local word**:
A kitchen word in the local language, shown in brackets after it.
_Avoid_: translation

**How-to**:
A line under a step telling how one of its words is done and what it looks like when it is right.
_Avoid_: instructions, definition

### Stock

**Pantry**:
The ingredients on hand, wherever they are kept, each simply in or out, never counted. Leftovers are not part of it.
_Avoid_: inventory, stock

**Staple**:
A pantry ingredient that, once put on hand, stays until it is flagged out. Flagging it out puts it on the shopping list.
_Avoid_: basic, essential

**Fresh ingredient**:
A pantry ingredient that is in stock only once bought, and leaves when a session uses it or its shelf life runs out.
_Avoid_: perishable

**Shelf life**:
How long a fresh ingredient stays in the pantry after it comes in.
_Avoid_: expiry

**Leftover**:
A cooked dish kept to eat later: in the fridge with an eat-by date, or in the freezer as a freezer leftover.
_Avoid_: stored dish, meal prep

**Freezer leftover**:
A leftover kept in the freezer, dated by the day it was frozen. It leaves when thawed, finished, or months later.
_Avoid_: frozen meal

**Eat-by date**:
The last day a leftover should be eaten.
_Avoid_: expiry, use-by

**Leftover detail**:
The terminal's screen for one leftover, with its dates and its presses: finished, froze all and froze some, or thawed and finished.

**Can cook now**:
A recipe whose ingredients are all in the pantry.
_Avoid_: crafting, cookable

**One item away**:
A recipe missing exactly one ingredient from the pantry.

### Planning and shopping

**Plan**:
The recipes the owner chose to cook, in the order planned, each with its batch multiplier. A recipe leaves when its session ends, when the owner removes it, or 7 days after it was planned.
_Avoid_: menu, meal plan

**Planner**:
What proposes a plan and its shopping list.

**Batch multiplier**:
How many times over a plan cooks a recipe's quantities.

**Time to eating**:
An estimate of how long a recipe takes before it is on the table: its hands-on minutes plus every walk-away step's timer at its upper end, at ×1, rounded up to the next 5. Week's chips filter the picker by it.
_Avoid_: total time, cook time, prep time

**Shop routing**:
Which shop each ingredient is bought at.

**Shelf name**:
An ingredient's name as the shop labels it, in the local language.
_Avoid_: local label
