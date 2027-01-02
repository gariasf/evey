# The pantry is on hand or not

evey's pantry records whether each ingredient is on hand, never how much, and learns it from what the owner already does: ticking the shopping list and cooking a session. evey does not track cooked food. Nothing has to be logged for the terminal to stay useful. The owner decided this on 2026-11-21 in [Pantry and leftovers: what evey knows without asking for discipline](https://github.com/gariasf/evey/issues/17), from [`pantry-leftover-tracking.md`](../research/pantry-leftover-tracking.md), whose load-bearing rows were source-checked that day.

Amended 2026-12-22 ([owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-7951863814)): this ADR also had evey track leftovers, and M1 built it. That is removed (Considered options).

People stop tracking food mainly because every entry costs effort, and a missed entry makes running totals wrong, which hastens the stop. So every input here is optional, and a session takes out what it used without being asked.

Amended 2027-01-02 ([owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-8309854305)): fresh food also left on its own after a shelf life. That is removed (Considered options).

## Considered options

- **Counted quantities, booked for every purchase and every use** (Grocy's model). Only this model knows how much is left, but it costs input every week, a skipped booking leaves the counts wrong, and getting back on track takes a full recount. In the household studies, entering and removing items is what lost participants.
- **Fresh food that leaves on its own after a shelf life** (removed 2027-01-02, [owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-8309854305)). It left 5 days after it came in, or after the days its ingredient said, so that food eaten outside a session didn't count for long. Food that was still there stopped showing too. The owner prefers the other error: can cook now may offer a dish whose fresh food is gone, until somebody says so.
- **Receipts, barcodes, a fridge camera.**
  - Receipts cost a photo per shop, plus fixing the lines evey cannot match.
  - Barcodes name a product and record nothing about its use.
  - The camera costs hardware money, and one that needed no input was often forgotten.
- **Leftovers tracked from a session's end** (removed 2026-12-22, [owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-7951863814)). Each session made one, with an eat-by date from the recipe's keep time, and it aged out unless pressed finished, frozen or thawed. The owner removed it to focus evey on ingredients and cooking.

## Decisions

### The pantry

- **On hand or not.** No quantities anywhere. Can cook now compares presence, with [ADR 0003](0003-the-backoffice-is-built-not-adopted.md)'s allowed-missing count unchanged.
- **Two kinds of ingredient.**
  - A **staple** is in stock from the day something puts it in until it is flagged out.
  - A **fresh** ingredient is in stock only once something puts it in, and leaves when a session uses it or it is taken off.

  A new ingredient starts as fresh: wrongly fresh hides a dish, while wrongly staple offers one that cannot be cooked. One that the owner's assistant adds or imports starts as the assistant chooses ([ADR 0011](0011-the-owners-assistant-reaches-evey-through-one-public-path.md), 2026-12-29 and 2026-12-31). The staple flag is owner data on the ingredient, in the private store, beside the ingredient identity that [Recipe data model](https://github.com/gariasf/evey/issues/16) defines.

  Amended 2026-12-12 ([M2 charting](https://github.com/gariasf/evey/issues/2#issuecomment-7649211984)): a staple was in stock from the start. Nothing starts on hand now, so evey never promises a staple the owner does not own, and one tick puts each in. The one exception is an ingredient with no shop: it is never bought and always counts as on hand.
- **What puts food in.** Ticking a fresh ingredient on the shopping list puts it in, dated that day; ticking a staple brings it back. An optional "have it" toggle on the phone covers food bought off the list, and so does telling the owner's assistant ([ADR 0011](0011-the-owners-assistant-reaches-evey-through-one-public-path.md)) (amended 2026-12-24, [M4 charting](https://github.com/gariasf/evey/issues/2#issuecomment-8037356070)). evey never assumes the list was bought.

  Any food can be put in, whether or not a recipe uses it, and one evey doesn't know is added as it is put in, on the phone or by the assistant, with its kind and shop (amended 2026-12-31, [owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-8251821934): until then only an ingredient that a recipe used could be marked). What is in the kitchen comes first, and recipes are matched against it: one that comes later finds the food on hand. The same rules take it out.

  Two ingredients linked as one food ([ADR 0006](0006-the-recipe-is-one-document-a-step-tree-with-stable-ids.md)) are on hand or not together: the food is in if either was. Taking the link back leaves both as the one was (added 2026-12-31, [owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-8251821934)).
- **What takes food out.**
  - When a session ends, however it ends, every fresh ingredient its recipes used leaves the pantry; staples stay. A session ends at its last Next, when the phone ends it, when its recipe is removed from the plan with a step done, or after 12 h with no press, counted from when a walk-away step's minutes are over ([M1 charting](https://github.com/gariasf/evey/issues/2#issuecomment-7455415773), 2026-12-06; [M2 charting](https://github.com/gariasf/evey/issues/2#issuecomment-7649211984), 2026-12-12; amended 2026-12-26, [owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-8090295676): a running timer held the session open). In a batch session each recipe's fresh ingredients leave at that recipe's own last step, and a session that ends sooner takes out those of the recipes it had started ([M5 charting](https://github.com/gariasf/evey/issues/2#issuecomment-8092753373), 2026-12-26). A recipe removed from the plan then takes out its own, if a step or one round of it was done, and the session goes on with the others (added 2026-12-29, [#305](https://github.com/gariasf/evey/issues/305)).
  - The phone and the owner's assistant can take off fresh food at any time. Nothing leaves with time alone (amended 2027-01-02, [owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-8309854305)).
  - The phone can flag out any staple at any time (amended 2026-12-22, [owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-7951863814): put away was also to list the staples the session used, and that screen is gone).
  - A flagged-out staple goes onto the shopping list, and can cook now counts it as missing, so a dish that lacks only that shows as one item away, unless the recipe has it only as optional (amended 2026-12-26, [#282](https://github.com/gariasf/evey/issues/282)). There is no third state for "short, but already on the list".

## Consequences

- **The test case.** Fresh food is ticked at the weekend, one recipe is cooked on Sunday, and nothing is pressed all week. On Thursday, can cook now counts every staple put in and not flagged out, and the fresh food that the session did not use.
- **Two errors are left.**
  - Fresh food that ran out without a session, and any staple that ran out, counts until somebody says that it is out.
  - A half cabbage left over from a session is hidden until it is toggled back.

  The cabbage's error hides a dish. The other offers something that is not there.
- **Grocy stays unused.** [ADR 0003](0003-the-backoffice-is-built-not-adopted.md) kept it as a fallback stock service in case counted quantities or barcode scanning were chosen. Neither was.
- **Not decided here.**
  - Grocy's `due_score`, which ranks recipes by the stock about to leave. M4 orders by fewest to buy, then cooked before, then fewest steps ([M4 charting](https://github.com/gariasf/evey/issues/2#issuecomment-8037356070), 2026-12-24).
  - Receipts, which come back if food bought off the list turns out to be the main gap in can cook now.
