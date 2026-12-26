# PROTOTYPE · the batch session's frames on the panel (#296, throwaway)

Answers [How do the batch session's frames read on the panel?](https://github.com/gariasf/evey/issues/296). This branch is never merged. It draws home with the batch row, the batch start, a step with dishes waiting and the step after a wait, and serves them to the terminal for the owner to judge from about 1 m.

- `screens.ts` draws the four frames with the styles of `server/screens.ts`, which exports a few more names on this branch.
- `frames.ts` lists the frames in the order they are judged. The recipes are the fixture recipes plus an invented fifth dish, `fixture-simmered-tofu.json`. The order of the steps and the session times are written by hand: the conductor (#299) doesn't exist yet.
- `frames/` holds each frame as an 800×480 1-bit PNG.

Run from the repo root:

```sh
docker build --quiet --target runtime --tag evey-296 .
mounts=(--mount "type=bind,source=$PWD/server,target=/app/server,readonly" --mount "type=bind,source=$PWD/prototype,target=/app/prototype")
docker run --rm --user root "${mounts[@]}" evey-296 node prototype/batch-session-frames/render.ts
docker run --rm "${mounts[@]}" --publish 8021:8021 evey-296 node prototype/batch-session-frames/serve.ts
```

## Showing them on the terminal

1. Plug the terminal in and find its port (`docs/terminal-over-usb.md`). `drive.py <port> status` prints `server=`: note the name, to set it back at the end.
2. Start `serve.ts` as above. It serves one frame per press, each after a title card with its number.
3. Point the terminal at this computer: `drive.py <port> server <this computer's address> 8021`.
4. Run a round: `cycle.py <port> <first frame> <frame count>`, with the same Python as `drive.py`. It presses Next, so nobody touches the terminal. The rounds are `1 4` (home), `3 2` (batch start), `5a 3` (dishes waiting) and `7a 5` (after a wait). A frame stays for 20 s; a fourth argument changes that.
5. Set the server's name back with `drive.py <port> server <name> 8021`.
