# PROTOTYPE · the process grid as session start (#76, throwaway)

Answers [Does the process grid work as session start on the 7.5″ panel?](https://github.com/gariasf/evey/issues/76). This branch is never merged. It measures how much of the store's corpus fits as a full-screen grid, and serves fixture frames to the terminal for the owner to judge from 1 m.

Type sizes are font sizes at 124 px per inch: 15 px is 3.1 mm, 17 px is 3.5 mm, 12 px is 2.5 mm, as in #21.

| Command, from the repo root after `npm run image` | What it does |
|---|---|
| `docker run --rm -v "$PWD/prototype:/app/prototype:ro" -v <dir holding a copy of the store>:/app/data -e EVEY_LIVE_STORE_PATH=/app/data/<copy> evey node prototype/grid-session-start/measure.ts` | Prints counts: how many recipes fit at 3.5, 3.1 and 2.5 mm, and the shape of each one that doesn't. No names. |
| `docker run --rm -p 8021:8021 -v "$PWD/prototype:/app/prototype" evey node prototype/grid-session-start/serve.ts` | Renders the frames to `frames/` and serves them one per press, each after a title card. `POST /show/<n>` sets the next one. |
| `python3 prototype/grid-session-start/cycle.py <port> [frame_pause_s] [title_pause_s]` | Presses Next over serial, so the frames cycle hands-free. |

Frames, all fixture recipes: A today's session start; B the grid as session start; C1 and C2 the grid mid-session, with done steps struck through or shaded; D1 and D2 what a recipe that doesn't fit falls back to.
