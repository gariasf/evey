# evey

A kitchen terminal for the fridge door, and the backoffice behind it. You plan the week's dishes on the phone, and the terminal walks you through cooking them, one step per screen, with three keys and nothing to type.

<table><tr><td><img src="fixtures/golden/step-fixture-chicken-vegetable-curry-4.png" alt="The terminal on a step of a curry: what to do in large type, then the pot and its heat, 20 minutes, what to look for, the amounts, and the next two steps"></td></tr></table>

evey is built for one kitchen and runs in it. The code is public; the recipes and everything about that kitchen are not, so every picture here shows an invented recipe.

## The terminal

A 7.5″ e-paper screen, 800×480 in black and white, that reads from across the kitchen. Each key is labelled on screen where it does something.

<table>
  <tr>
    <td width="50%"><img src="fixtures/golden/home-four-planned.png" alt="Home, with four planned dishes, two of them at ×2 and ×3, and a last row that cooks three of them together"></td>
    <td width="50%"><img src="fixtures/golden/session-start-fixture-chicken-vegetable-curry.png" alt="A session's start, with the ingredients of a curry and what to get out"></td>
  </tr>
  <tr>
    <td><b>Home</b> is the plan. Its last row cooks the dishes together in one session, except those best cooked fresh or with a long wait.</td>
    <td><b>Session start</b> says what to get out before you begin.</td>
  </tr>
  <tr>
    <td><img src="fixtures/golden/step-fixture-chicken-cabbage-pancake-x2-4-round-2.png" alt="A step at ×2, on round 2 of 2"></td>
    <td><img src="fixtures/golden/grid-fixture-chicken-vegetable-curry-5.png" alt="The process grid of a curry, with the steps done shaded and the current one inverted"></td>
  </tr>
  <tr>
    <td><b>A step</b> at ×2 that overflows its pan is done in rounds.</td>
    <td><b>The process grid</b> is the whole recipe on one screen: done, now and still to come.</td>
  </tr>
</table>

Back takes back the last step. After a wrong last press, a long press on the same key reopens the session.

## The backoffice

Web pages for the phone, on the home network only.

<table>
  <tr>
    <td width="33%"><img src="docs/images/backoffice-week.png" alt="Week: three planned dishes with their multipliers, a time filter, and the recipes that can be cooked now"></td>
    <td width="33%"><img src="docs/images/backoffice-shopping.png" alt="Shopping: what to buy, by shop, with amounts and tick boxes"></td>
    <td width="33%"><img src="docs/images/backoffice-recipe.png" alt="A recipe: its amounts at ×2, what is on hand, and its steps"></td>
  </tr>
  <tr valign="top">
    <td><b>Week</b> plans dishes, each with a multiplier, from what can be cooked now, what is one item away, and the rest.</td>
    <td><b>Shopping</b> is what the plan still needs, by shop. It opens and keeps its ticks with no signal, and a tick puts the food on hand.</td>
    <td><b>A recipe</b> has its amounts at the planned multiplier, and what is on hand. New ones join by pasting them and approving them in review, or from your AI assistant.</td>
  </tr>
</table>

A fourth page, Kitchen, says what is on hand and what equipment there is. Fresh food ages out by itself, so a forgotten tap doesn't leave the list wrong for long.

## How it fits together

```mermaid
---
config:
  htmlLabels: false
  flowchart:
    wrappingWidth: 320
---
flowchart TD
  terminal["Terminal<br/>on the fridge door"] -->|press| server["Server<br/>at home, in a container"]
  phone["Phone<br/>on the home Wi-Fi"] -->|pages| server
  assistant["AI assistant<br/>with a key"] -->|/mcp| server
  server --> store["Private store<br/>one SQLite file"]
  store -->|nightly| backup["Private<br/>backup repo"]
  classDef accent fill:#0f6b4f,stroke:#0a4a37,color:#ffffff
  class server accent
```

*The server holds everything. The terminal sends each press and gets the next screen back as a picture.*

- **Server:** TypeScript on Node 24 with Hono. Headless Chromium draws the terminal's screens.
- **Terminal:** a [Seeed reTerminal E1001](https://wiki.seeedstudio.com/getting_started_with_reterminal_e1001/) running evey's own firmware, in `firmware/`.
- **Assistant:** can say and change what is on hand, say that two ingredients are the same food, give ingredients their Catalan and Spanish names, say what can be cooked, plan a recipe, and add new ones. Nothing else is reachable from the internet.

## Try it

You need Docker, and Node 24 for its `npm`. No hardware, and no recipes of your own: without a store, evey uses the invented ones.

```sh
npm run serve
```

Then open <http://localhost:8022> and plan something. To see what the terminal would show, make it a token and ask for its screen from another shell:

```sh
token=$(npm run --silent token)
curl --request POST --header "Authorization: Bearer $token" \
  --output frame.png http://localhost:8021/terminal
```

`npm run verify` runs every check in Docker: types, lint, tests and the firmware's build. The tests fail if one pixel of the terminal's screens differs from `fixtures/golden/`, which is where the terminal's pictures above come from.

## Status

As of 2026-12-27, everything above works, and the server runs at home. [M4 Can cook now](https://github.com/gariasf/evey/milestone/4) waits on a real shop and dinner. [M5 Batch](https://github.com/gariasf/evey/milestone/7) is being built: several planned dishes in one session, where one dish's wait is another's work.

## Read more

- [`GLOSSARY.md`](GLOSSARY.md): what each word means here
- [`docs/adr/`](docs/adr/): the decisions that are hard to reverse, and why
- [`docs/research/`](docs/research/): what they rest on, from e-paper boards to how people cook from a screen
- [`docs/host.md`](docs/host.md): running the server on an Umbrel
- [`docs/terminal-over-usb.md`](docs/terminal-over-usb.md): flashing the terminal from a Mac or a Windows PC
- [`docs/agents/workflow.md`](docs/agents/workflow.md): how work moves

## Credit

The first recipes were Shota Horii's *Aisle to Tokyo* series (TikTok @aisletotokyo), transcribed for personal use in japanese-batch-kitchen, the project evey grew out of, and kept out of this repo. Each recipe credits its author, and links to its source when it has one.

The code is under the [MIT licence](LICENSE).
