# The owner's assistant reaches evey through one public path

The owner says what is on hand to an AI assistant they already talk to, and the assistant calls evey. It runs in its provider's cloud, so evey serves one path to the internet, `/mcp`, through a Cloudflare Tunnel and behind a key. The backoffice and the terminal's endpoint stay on the home network, which amends [ADR 0004](0004-the-server-runs-at-home-in-a-container.md). The owner decided this on 2026-12-24 in [M4's charting](https://github.com/gariasf/evey/issues/2#issuecomment-8037356070), from [#210](https://github.com/gariasf/evey/issues/210) and [`saying-what-is-on-hand.md`](../research/saying-what-is-on-hand.md).

One sentence costs the owner less than a tap per food, and evey only learns what the owner tells it. With the assistant doing the understanding, evey needs no model, no provider account and no bill. The price is a path open to the internet and a provider that reads what the assistant asks for.

## Considered options

- **The server calls an LLM** with a sentence typed or dictated on Kitchen, the route chosen on 2026-12-12. The backoffice stays closed to the internet, but it brings a provider, a key and a bill into evey, and only works at home.
- **A model on the host.** Nothing leaves the home, but it needs a second container and about 3.4 GiB of memory, against ADR 0004's host contract.
- **The whole backoffice behind a login.** The assistant needs one path, not the pages, and every page made public is one more to guard.
- **Tailscale,** as #210 first asked. The owner stopped using it on 2026-12-09, and an assistant in its provider's cloud is not on the owner's tailnet.
- **OAuth instead of a key.** In a trial on 2026-12-24 with a throwaway server, the owner's assistant connected with a bearer key, and failed with OAuth before it reached the sign-in page.
- **Changes that wait for the owner to accept them.** A wrong mark is one tap to undo, and a confirmation is one more input every time.
- **Recipes that wait on Recipes for the owner's approval** ([#293](https://github.com/gariasf/evey/issues/293#issuecomment-8197648496), 2026-12-29). It keeps the comparison with the source that review asks for, at the price of one more step for each recipe and a waiting list to build. A bad recipe can be deleted.

## Decisions

- **`/mcp` has a listener of its own,** and the tunnel points at that listener only. It answers no other path.
- **One key,** sent as a bearer token. A command on the host makes it and shows it once; the store keeps its hash. Making a new one cancels the old one. The backoffice cannot make one, because it has no login.
- **What the key can change:** put an ingredient on hand, whether or not a recipe uses it, adding it when evey doesn't hold it ([owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-8251821934), 2026-12-31), take one out, add a recipe to the plan, and import a new recipe with the ingredients it brings ([owner's decision](https://github.com/gariasf/evey/issues/293#issuecomment-8197648496), 2026-12-29). Each applies at once, and the answer says what changed. It cannot remove a recipe from the plan, which can end a session, and it cannot change or delete a recipe or an ingredient evey holds, or change shops, diet rules or defaults.
- **An imported recipe passes the checks review makes:** its form, the diet rules and the fit on the terminal. One that fails is not imported, and the answer says why. Measuring the fit uses the renderer that draws the terminal's frames, so a call takes at most five recipes and measures for at most 45 seconds, and only one import runs at a time. The answer says which recipes to send again.
- **The assistant chooses a new ingredient's shop, and staple or fresh** ([owner's decision](https://github.com/gariasf/evey/issues/322), 2026-12-29: until then each joined as fresh food from the first shop, and the owner corrected it). A recipe whose new ingredient has no choice is not imported, and a food put on hand without one is not added, so nothing joins under a guess.
- **What the key can read:** the name of each ingredient evey holds and whether it is on hand; each recipe's name, time to eating, missing ingredients, the optional ones it would go without ([#282](https://github.com/gariasf/evey/issues/282), 2026-12-26) and what it needs that is not owned; a recipe's id when it shares its name with another, or when the assistant imports it; and, for a recipe it asks to plan, whether that was planned already and its multiplier. To write a recipe, it can also read every ingredient's key and name, the foods the owner's diet excludes ([owner's decision](https://github.com/gariasf/evey/issues/293#issuecomment-8197648496), 2026-12-29) and the names of the owner's shops ([#322](https://github.com/gariasf/evey/issues/322)), which it is also told when it adds a food without one. The quantities, steps and notes of the recipes evey holds never leave through `/mcp`.
- **evey limits requests and their size itself,** and refuses every call without the key.
- **No new dependency.** The assistant accepted plain JSON answers from a server that keeps no session, so the messages are handled on Hono ([ADR 0009](0009-the-server-is-typescript-on-node-rendering-with-headless-chromium.md)).

## Consequences

- **Names, the shops' included, what is on hand and the excluded foods leave the home,** which ADR 0004 kept off third parties. Cloudflare can read what passes, the key included, and the assistant's provider reads every answer. What the provider keeps or trains on follows its terms, not evey's.
- **A stolen key** can read the names above, put wrong marks in the pantry, fill the plan, and add ingredients and recipes, until a new key is made. The owner can delete those recipes. The ingredients stay in the store: taken out, one that no recipe uses is out of the way in a fold on Kitchen. It cannot reach the corpus's text or the backoffice.
- **evey cannot make the assistant ask first.** In the trial it wrote without a question once its owner had trusted the address. The answer to each change, Kitchen and Recipes are where a mistake shows.
- **Nobody compares an imported recipe with its source,** so a wrong amount shows only when someone reads the recipe or cooks it. A new ingredient's shop and kind are the assistant's choice, and the owner corrects a wrong one on Kitchen.
- **Whoever controls the Cloudflare account controls the way in,** so that account needs two-factor login.
- **When the internet, Cloudflare or the assistant is down,** Kitchen's taps and the shopping list's ticks work as before.
- **Tried on 2026-12-25** ([#258](https://github.com/gariasf/evey/issues/258)): the tunnel reaches evey's listener at the host's own address, and Cloudflare lets the assistant through once Browser Integrity Check is skipped for `/mcp`. The steps are in [`host.md`](../host.md#the-assistants-way-in).
