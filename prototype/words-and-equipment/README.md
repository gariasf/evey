# PROTOTYPE · shelf names, explanations and equipment on the panel (#77, throwaway)

Answers [How do shelf names, explanations, equipment and pictures read on the panel?](https://github.com/gariasf/evey/issues/77). This branch is never merged. It serves fixture frames to the terminal for the owner to judge from about 1 m, in three rounds: words, equipment, and how our additions are told apart from the source's words.

The recipe is #76's fixture rice bowl, with step 8 reworded to carry a word for each kind of explanation; step frames show step 8. Pictograms are drawn here on a 24-unit grid (`icons.ts`), with no third-party files. The local-language word comes from a file outside the repo, and that frame is shown on the panel but never written to `frames/`.

| Command, from the repo root after `npm run image` | What it does |
|---|---|
| `docker run --rm -p 8021:8021 -v "$PWD/prototype:/app/prototype" -v "$PWD/data/local-words-77.json:/local-words.json:ro" -e LOCAL_WORDS_PATH=/local-words.json evey node prototype/words-and-equipment/serve.ts` | Renders the frames to `frames/` and serves them one per press, each after a title card. `POST /show/<frame>` sets the next one. Without the words file, frame 6 shows a placeholder. |
| `python3 firmware/drive.py <port> server <mac address> 8021` | Points the board at the prototype server. |
| `python3 prototype/words-and-equipment/cycle.py <port> <first frame> <frame count> [frame_pause_s] [title_pause_s]` | Presses Next over serial, so a round cycles hands-free. Round 1 is frames 0 to 7, round 2 is 8 to 13, round 3 is 14 and 15. |
| `docker run --rm -v "$PWD/prototype:/app/prototype" evey node prototype/words-and-equipment/preview-icons.ts` | Writes the pictograms at 24 to 64 px, to check the drawing. |
