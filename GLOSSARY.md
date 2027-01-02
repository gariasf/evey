# evey

evey is a kitchen terminal on the fridge door and the backoffice behind it, for cooking in batches at the weekend and eating through the week.

## Language

### The product

**Terminal**:
The dedicated screen on the fridge door that shows the plan and its recipes, and runs sessions.
_Avoid_: device, screen, display, kiosk

**Firmware**:
The terminal's own program. evey carries it and the terminal installs it by itself; what a screen shows is the server's.
_Avoid_: update (that is evey's, which the owner presses on the Umbrel), app

**Backoffice**:
Where recipes, the pantry and plans are edited, from a phone or a computer.
_Avoid_: admin, dashboard, web app

**Kitchen**:
The backoffice section where the owner says what is in the kitchen: the ingredients on hand, and in its equipment group how many of each equipment kind and how many burners there are, and which utensils are owned. It also adds and edits ingredients, takes back a link between two, and edits diet rules, shops, defaults and which second name the terminal shows.
_Avoid_: pantry page, inventory

**Assistant**:
The AI assistant the owner already talks to, outside evey. It tells evey what is on hand, foods new to evey included, says when two ingredients are the same food, gives ingredients their local names, asks what can be cooked now, plans a recipe, and imports new ones.
_Avoid_: agent (that builds evey), bot, chatbot

**Server**:
What renders the terminal's frames, runs sessions and the conductor, and serves the backoffice.
_Avoid_: backend, hub

**Frame**:
One terminal screen as the server renders it: a 1-bit image at the panel's native resolution.
_Avoid_: screenshot, image, render

**Home**:
The terminal's screen outside a session: the plan.
_Avoid_: dashboard, idle screen, start screen

**Owner input**:
Something the owner does that evey asks for, such as planning a recipe or ticking an ingredient. The input log keeps each one's kind and time, nothing else, and the usage report counts them per week by kind. What the assistant changes is logged beside them, under kinds of its own.
_Avoid_: input (alone; a step's inputs are ingredients and earlier results), event, action

### Recipes

**Recipe**:
A dish's ingredients, quantities, steps and notes as its source gives them, plus this project's labelled additions.

**Source**:
The original a recipe is transcribed from, credited on the recipe and linked when it has a link.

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
A food evey knows, whether or not a recipe uses it, known by one English name everywhere: on the terminal and in recipes, the pantry and the shopping list. Its local names may stand under it on the phone, and one of them after it on the terminal. It joins with the first recipe that uses it, or when the owner or the assistant adds it as on hand, and stays when its recipes are deleted.

**Other name**:
What an ingredient becomes when the assistant links it to another as the same food: a name evey matches, in recipes and in what it is told, and shows on no screen and no page but that of the ingredient whose name stays. That one's kind, shop and shelf life count for both. **Separating** them, by the assistant or on Kitchen, takes the link back, and they are two ingredients again.
_Avoid_: alias, synonym, duplicate, merge (nothing is rewritten)

**Local name**:
What shops call an ingredient in Catalan or in Spanish. It may have one of each, which the phone shows in a quiet line under the English name on Shopping and on a recipe's page, its review included. evey matches and sorts nothing by it. The assistant fills it in, and the owner corrects it on the ingredient's page.
_Avoid_: other name (matched, and shown only on the ingredient's page), shelf name (what an older store holds, unread), translation

**Second name**:
The local name the terminal shows after an ingredient's English one, on session start and on a step. A screen without room for all of its ingredients' second names shows none. The owner chooses on Kitchen whether it is the Catalan or the Spanish one, or none, as it is at first.
_Avoid_: terminal language (everything else there stays in English)

**Optional ingredient**:
An ingredient a recipe can be cooked without, marked on the recipe's own ingredient line: the source says so, or the dish is whole without it. The same ingredient may be needed in another recipe.
_Avoid_: garnish (one kind of it), extra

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
Something this project adds to a recipe and labels as its own: a batch rating, keep time, servings estimate, air-fryer note, traditional version, tip, utensil, an ingredient's optional mark, or the equipment a step occupies, its heat and its round capacity. The owner changes most of those about the whole recipe on its page, and the rest by a correction.

**Adaptation**:
A labelled change to a recipe so that it keeps a diet rule.

**Diet rule**:
A food the owner's diet excludes, listed on Kitchen. A recipe that names one breaks the rule, and is dropped or adapted.

**Import**:
How a recipe joins the corpus or replaces one there: a recipe document is pasted on Recipes, checked, and approved in review. A new one can also come from the assistant: it is checked the same way, and joins with no review.
_Avoid_: upload, sync

**Correction**:
A recipe pasted again under its own id, which replaces the whole recipe once approved in review. A recipe is corrected; its additions are changed.
_Avoid_: edit, update

**Review**:
The page a pasted import stops at, showing the recipe as evey read it and what is still to settle. Nothing pasted joins the corpus until the owner approves it there.
_Avoid_: preview, draft

**Batch rating**:
How well a recipe suits batch cooking: batch hero, batch OK, or cook fresh.

**Keep time**:
How long a recipe's dish keeps once cooked.

### Cooking

**Session**:
Cooking one or more recipes on the terminal, from the first step until the last is done.
_Avoid_: cook mode, cooking run

**Batch session**:
A session that cooks two or more planned recipes together, for the fridge. Every planned recipe joins except those rated cook fresh and those with a long wait; each of these is cooked as a session of its own.
_Avoid_: weekend session, prep session

**Batch start**:
The terminal's screen before a batch session's first step: its dishes with their batch multipliers, how long it takes, everything to get out, and the planned recipes that stay out. Next starts the session.
_Avoid_: session start (that is one recipe's), overview

**Long wait**:
A walk-away step of 2 hours or more, a range by its low end, that is not a recipe's last, such as an overnight marinade. It keeps the recipe out of batch sessions.
_Avoid_: day-before step

**Conductor**:
What picks the next step across a batch session's recipes, as the session runs, within the limits of the equipment. A session of one recipe keeps the recipe's own order.
_Avoid_: scheduler

**Cooked before**:
A recipe that a session has taken to its last step, or, with a step done, to a walk-away step of 2 hours or more with no equipment needed after it, such as a chill before serving. Any other recipe still unfinished when its session is ended early or ages out does not count, nor does one removed from the plan.
_Avoid_: history, made

**Session start**:
The terminal's screen before a session's first step: the dish, its source credit, its process grid (or its ingredients when the grid doesn't fit) and the equipment and utensils to get out. Next starts the session.
_Avoid_: recipe screen, overview

**Step screen**:
The terminal's screen during a session: the current step in large type with its quantities, its minutes when it takes time, its done-cue when it has one, and the next steps. In a batch session it also names the dishes that are waiting, and a step that follows a wait starts with that wait's minutes and done-cue.
_Avoid_: cook screen, card

**Back**:
A tap on Move where there is nothing to pick: during a session the step done last becomes the current one again, whichever dish it was for; on session start and batch start it shows home.
_Avoid_: previous, undo

**Undo**:
A long Move, walking back one of the last few presses: a step done, or the last step's done, which reopens the session, as it does right after End session on the phone. Taking back a dish's last step, here or with Back, puts the dish back in the plan, uncooked, with its fresh food on hand.
_Avoid_: back, cancel

**Key label**:
The word at the top of a screen, under a key, for what that key does there. A key that does nothing has none.
_Avoid_: hint, button

**Hands-on step**:
A step that needs the cook throughout.
_Avoid_: active step, attended step, stay-with-it

**Walk-away step**:
A step that carries on by itself between its start and its end, such as a simmer or a marinade.
_Avoid_: passive step, unattended step

**Waiting**:
Said of a dish in a batch session whose walk-away step is under way. The step screen names each one with its minutes, never the time left.
_Avoid_: running, on the go, timer

**Equipment**:
A kitchen item that a step occupies while it runs, such as a frying pan, a pot, the oven or the air fryer.
_Avoid_: tool, cookware

**Burner**:
A place on the hob. A pan, pot or fryer on the heat takes one, and the owner says on Kitchen how many there are.
_Avoid_: ring, hob (that is all of them), plate

**Heat**:
How hot a step's equipment is while the step runs: a level from low to high, off for food resting in a pan off the heat, a temperature, or a microwave's power. A rice cooker sets its own.
_Avoid_: setting (that is a position on the owner's dial), flame, power (alone)

**Round**:
One pass of a step when the scaled food is more than its equipment holds at once. Each round repeats the step with its full minutes.
_Avoid_: batch (a batch is the session's multiplier)

**Utensil**:
One item a recipe can't be made without and that no step occupies, such as a grater or a mortar.
_Avoid_: tool, gadget

**Owned**:
Whether the owner has an equipment kind or a utensil, and for equipment how many. One of each is owned until the owner says otherwise on Kitchen, where none means not owned, and a recipe says what it needs that is not. A recipe whose steps use the fryer and that carries an air-fryer note needs the fryer or the air fryer.
_Avoid_: available, on hand (that is the pantry's)

### Stock

**Pantry**:
The ingredients on hand, wherever they are kept, each simply in or out, never counted. Cooked food is not part of it.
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

**Can cook now**:
A recipe whose ingredients, optional ones aside, are all in the pantry and that needs nothing the owner does not own. Food another planned recipe also uses still counts.
_Avoid_: crafting, cookable

**One item away**:
A recipe that would be can cook now with one more ingredient in the pantry.

### Planning and shopping

**Plan**:
The recipes the owner chose to cook, in the order planned, each with its batch multiplier. A recipe leaves when its last step is done, when a session that has started it ends, when the owner removes it, or 7 days after it was planned.
_Avoid_: menu, meal plan

**Planner**:
What proposes a plan and its shopping list.

**Batch multiplier**:
How many times over a plan cooks a recipe's quantities.

**Time to eating**:
An estimate of how long a recipe takes before it is on the table: its hands-on minutes plus every walk-away step's minutes at their upper end, at ×1, rounded up to the next 5. Week's chips filter the picker by it.
_Avoid_: total time, cook time, prep time

**Tick**:
The owner's tap on the shopping list that says an ingredient is on hand, bought or already at home. An **untick** says it is not: a fresh ingredient is taken out, a staple flagged out.
_Avoid_: check off, bought

**Shop routing**:
Which shop each ingredient is bought at.
