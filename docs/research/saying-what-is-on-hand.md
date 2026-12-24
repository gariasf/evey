# Turning a spoken or typed sentence into what is on hand

Checked 2026-12-24, for [#188](https://github.com/gariasf/evey/issues/188), before M3 is charted. Facts come from the providers' API documentation, pricing and data pages, Apple's support and privacy pages, WebKit source at `eef21451`, umbrelOS source at `d6fc0362`, model cards and llama.cpp's documentation, all opened that day. "Run" marks a test made that day on this repo's fixture ingredients plus invented names, "computed" marks arithmetic on sourced prices, and "my reading" marks interpretation. What no primary source or run settles is under UNVERIFIED.

**In short.** The prototype should try the iPhone keyboard's dictation into a plain text field first, with the server sending the sentence to a provider's cheapest model and showing the answer as taps to confirm. Dictation needs no code and works on the `http://` address. The call needs no SDK and uses about $0.01 a month, out of credit bought $5 at a time that expires after a year. The sentence and the ingredient names leave the home and are kept for up to 30 days. No provider was called for this note, so how well and how fast they answer is the prototype's question. In a small run, a 4-billion-parameter model on four cores of an Apple M4 Pro found 30 of 31 foods with nothing leaving the home, using 3.4 GiB of memory, and matching words with no model found 13. Neither was run on the owner's Umbrel.

## What every option shares

- **The line with voice control.** Map [#2](https://github.com/gariasf/evey/issues/2) keeps voice control out of scope. Here one sentence, on the phone's Kitchen page, becomes taps the owner confirms. Nothing listens, nothing is spoken to the terminal, and no sentence changes the pantry by itself.
- **The answer has two parts.** One is a list of ingredient keys, which a request can restrict to the known ones, so a model cannot invent an ingredient. It can still pick the wrong one, which is why the owner confirms. The other is free text: the words that matched nothing. In the run both local models filled that second part badly, listing words they had matched and once a food nobody named, so the server should not rely on it alone.
- **Confirming.** The matches come back as a list that looks like Kitchen's lines, each one selected, with one button that puts the selected ones on hand: one tap when all are right, one more per wrong match. The selecting is new, because Kitchen's own buttons post as soon as they are tapped. The store's `applyTaps` already takes a list, though Kitchen's route posts one tap at a time. It skips an ingredient with no shop, which is always on hand, so a match on one is shown as such, with nothing to confirm.
- **A word that matched nothing** is shown in the owner's own words beside the matches, and nothing is stored for it. Tapping it can open Kitchen's name filter.
- **"Half a cabbage"** means the cabbage is on hand. The amount is dropped ([ADR 0007](../adr/0007-the-pantry-is-on-hand-or-not-and-leftovers-age-out.md)), and as a fresh ingredient it leaves when a session uses it or its shelf life ends. The shelf life counts from the day it is confirmed, unless the cabbage was already on hand (open question 3).
- **Down.** The sentence stays in its field, the page says it could not be read, and Kitchen's taps and the shopping list's ticks work as they do today.
- **Skipped.** Nothing breaks and nothing is asked again. The pantry knows only what ticks and taps told it, as today, so a dish may be missing from can cook now.

## Options

A to C get the sentence, D to H turn it into ingredients. One of each is needed, except that H does both. Cost is what one 10-second sentence a day uses, before the $5 minimum purchase. C adds to the cost of D or E.

| Option | Owner does each time | What leaves the home, to whom | Kept | Cost a month | Time per sentence | When it is down | What it adds |
|---|---|---|---|---|---|---|---|
| **A. Keyboard dictation** into a text field | Taps the field, then the microphone, speaks; or types | No speech where dictation runs on the iPhone, otherwise the audio; data about the request either way, to Apple | Audio: not kept unless opted in. Request data: up to 2 years | $0 | As spoken | Types | Nothing |
| **B. Web Speech API** in the page | Taps a button, speaks | As A | As A (my reading) | $0 | As spoken | Types | Page script; the `https://` address |
| **C. Audio recorded in the page**, transcribed by a provider | Taps a button, speaks, taps again | The recording, to the provider | OpenAI: not kept | $0.02 (computed) | UNVERIFIED | Types | Page script, a paid call; the `https://` address |
| **D. Claude API**, Haiku 5.5 | Confirms | The sentence and every ingredient name, to Anthropic | Up to 30 days; the schema up to 24 hours after its last use | $0.01 (computed) | UNVERIFIED | Kitchen's taps | A key, an account, an ADR |
| **E. OpenAI API**, GPT-6 Luna | Confirms | The sentence and every ingredient name, to OpenAI | Up to 30 days, with `store: false` | $0.01 (computed) | UNVERIFIED | Kitchen's taps | A key, an account, an ADR |
| **F. A model on the host** | Confirms | Nothing | At home | $0, plus power | About 2 s warm and 11 s cold (run, on a faster machine) | Kitchen's taps | A second container, 3 GB of disk, 3.4 GiB of memory |
| **G. No model**: names, shelf names and aliases | Confirms; teaches an alias for each new word | Nothing | At home | $0 | Instant | Only when evey is down too | An alias list |
| **H. The owner's own agent** writes to evey ([#210](https://github.com/gariasf/evey/issues/210)) | Tells the agent | The sentence and whatever evey answers, to the agent's provider | That provider's terms | $0 from evey | The agent's | Kitchen's taps | An authenticated endpoint, and a way for the agent to reach it |

**A. Keyboard dictation.** Apple says you "can dictate text anywhere you can type it", and that dictation "is processed on your iPhone in many languages, and no internet connection is required" [APL-dictate]. The phone's Keyboard settings say whether speech stays on the device; "otherwise, the things you say are sent to and processed by Apple". Audio is not stored unless the owner opted in to improving Siri and Dictation. Apple does store data about each request, such as its category, whether it succeeded and the device's details, and may keep it for up to two years under a rotating identifier [APL-privacy]. On-device support depends on the language [APL-avail]. The page only sees text, so this works on `http://` and is the same field for typing.

**B. Web Speech API.** Safari has had speech recognition since 14.1, "powered by the same speech engine as Siri", and it needs Siri enabled [WK-141]. WebKit marks the interface `SecureContext` [WK-idl] and asks for on-device recognition whenever the recogniser supports it [WK-task]. The `http://` home address is not a secure context, and the `https://` one is, by that note's reading, once the owner has passed Safari's certificate warning ([offline shopping list](./offline-shopping-list-ios.md)), so this can work only there. It saves one tap over A and adds script, a permission prompt and a second engine to test.

**C. Recorded audio.** `getUserMedia` is also limited to secure contexts [WK-media]. Safari records MP4 with AAC [WK-recorder], which OpenAI's transcription takes as it is [OAI-stt]. GPT-Transcribe costs $0.0045 a minute and accepts keyword and language hints [OAI-transcribe], so ingredient names could steer it. The endpoint's audio is not retained [OAI-data]. It is the only option that sends the owner's voice to a provider by design, and it still needs D to G afterwards.

**D. Claude API.** One `POST /v1/messages` with `output_config.format` holding a JSON schema whose `enum` lists the ingredient keys [ANT-structured], [ANT-schema]. The documentation shows the call as plain `curl`, with three headers [ANT-structured], [ANT-overview], so Node's `fetch` is enough and ADR 0009's list does not grow. Haiku 5.5 costs $0.10 per million input tokens and $0.50 per million output [ANT-pricing]. At an assumed 2,000 in and 300 out, with thinking off or at low effort, a sentence costs $0.00035 (computed); Opus 5.6, at $4 and $20, would come to $0.42 a month (computed). Credits are bought in advance, $5 at least, or claimed with a Claude Max, Ultra or Team plan [ANT-pricing], and bought ones expire after a year [ANT-credits], so the real cost is about $5 a year. Inputs and outputs are deleted within 30 days, except content flagged as breaking the usage policy, kept up to 2 years [ANT-privacy]. The API's own page goes further, saying they are "not retained by default" outside a few models, Opus 5.6 among them, that require 30 days; it also rules out training without permission [ANT-retention]. This note counts on the 30 days. The schema, which holds the ingredient keys, is cached for up to 24 hours after its last use [ANT-structured], so daily use may keep it there. On Haiku 5.5 an `enum` value can come back with different capitals, so keys are compared without case [ANT-earlier]. A refusal or the token limit can end an answer early [ANT-structured].

**E. OpenAI API.** One `POST /v1/responses` with `text.format` set to a strict JSON schema, also shown as plain `curl` [OAI-structured]. A schema may hold 1,000 `enum` values, and the first request with a new schema is slower [OAI-structured]. GPT-6 Luna has the same prices as Haiku 5.5 and can have its reasoning set to `none` or `low` [OAI-luna], so the same tokens cost the same. Credit also costs $5 at least and expires after a year [OAI-credits]. API data is not used for training unless opted in, and abuse logs keep prompts and answers for up to 30 days. The Responses API also stores each response for at least 30 days unless the request says `store: false` [OAI-data].

**F. A model on the host.** llama.cpp serves a model over HTTP and constrains its answer to a JSON schema [LL-server]. In the run (12 sentences, 85 names, 4 cores of an Apple M4 Pro), Qwen3.5-4B, Apache-2.0 [QWEN], a 3.0 GB file at 4 bits [QWEN-gguf], found 30 of 31 foods with 1 wrong, taking 1.8 s at the median, 11 s for the first sentence, and 3.4 GiB. LFM3-1.7B, a 1.1 GB file [LFM-gguf], found 22 with 5 wrong, in 0.6 s, 5 s and 2.3 GiB. With one sentence a day, every sentence is a first one unless the model stays loaded. **This contradicts ADR 0004,** whose host contract is one container on a machine with at least 2 GB of RAM: it needs a second container and more memory, so choosing it amends that ADR. The container would sit either in evey's own app or the Umbrel App Store's Ollama app, whose API "has no password, so any device on your network can use it" [UMB-ollama].

**G. No model.** The run compared words with accents and plurals removed. Matching the whole ingredient name or shelf name found 13 of 31 foods with 2 wrong; matching any word of the name found 21 with 13 wrong. It missed synonyms ("spuds", "zucchini"), short forms ("mince", "salmon", "soy") and every French word ("poireaux"). It put milk on hand from "we're out of milk", and any-word matching put rice vinegar on hand from "rice". Each of the 18 misses would need an alias. An alias can be taught by tapping the ingredient for an unmatched word, but the owner has to keep doing it until the list is good. This was the recommendation the owner did not take on 2026-12-12 ([decision](https://github.com/gariasf/evey/issues/2#issuecomment-7654944733)), and it is also what remains when D, E or F is down.

**H. The owner's own agent.** #210 turns the call around: an agent the owner already talks to sends evey the changes. evey needs no model, provider key or bill. But the backoffice has no login today and this needs one, and an agent running outside the home cannot reach the backoffice, which answers on the home network only ([ADR 0004](../adr/0004-the-server-runs-at-home-in-a-container.md)). #210 suggests Tailscale, which that ADR dropped on 2026-12-09. Confirming moves into the agent's conversation, out of evey's control.

## The key, and calling out from a home-only server

- **Calling out is not new.** ADR 0004 limits who can reach the server, not what it reaches, and the server already pushes its dump to a private GitHub repo ([ADR 0008](../adr/0008-the-private-store-is-one-sqlite-file-backed-up-to-a-private-repo.md)). What is new is a company that reads the owner's words (my reading). ADR 0004 also counts keeping the owner's data "off third-party disks" as a reason for a home server, so the ADR has to say why a sentence and the ingredient names may leave.
- **Where the key lives.** Either as a custom environment variable in evey's Settings on the Umbrel, as `TZ` is ([host.md](../host.md)), or as a file beside `data/backup-key`. umbrelOS saves custom variables in the app's `settings.yml` [UMB-app] and hides them from accounts that are not the owner's [UMB-routes]. It must not go in the SQLite store, because the nightly dump would carry it to GitHub.
- **Who can spend.** The backoffice has no login, so anyone on the Wi-Fi could send sentences. Prepaid credit and a daily limit in the server bound that.
- **What is sent.** Only the sentence and the ingredient names: no recipes, shops, plan or pantry state. The names are the corpus's, which ADR 0001 keeps out of the public repo; a provider is a third party, not the public (my reading).

## One decision for this and M5's import

One ADR could cover both if it reads: *the server may send text or a picture the owner submits to one named provider, over HTTPS with a key kept on the host; the answer follows a schema, is checked by the server, and changes nothing until the owner confirms; and everything still works without it.* Both providers' cheapest models take images as well as text [ANT-models], [OAI-luna], and import already ends in a review (ADR 0008).

The ADR would leave three things to M5: which model reads a recipe, since that is harder than matching names; that a recipe sends another author's text or photo, not only the owner's words; and how a URL is fetched. At an assumed 5,000 tokens in and 5,000 out, one recipe on Opus 5.6 costs $0.12 (computed); that model requires 30-day retention [ANT-retention]. F would cover import only if a small model can transcribe a recipe, which was not run. G and H cover none of it.

## What to prototype first

**A with D and E side by side**, on fixture ingredients only, so no owner data leaves during the test. The two requests differ by a few lines, and price and retention do not separate the providers, so the prototype decides on answers and time. It should answer:

1. How many foods each finds, on the run's 12 sentences (below) and on ones the owner dictates in the kitchen.
2. The seconds from sending to seeing the taps, first sentence of the day included.
3. Whether dictation stays on the phone in the owner's language, and how it copes with ingredient names from another one.
4. Whether pressing the matches in advance is trusted, or wrong ones slip through.

F is the one to try next if the owner does not want the sentence to leave the home, starting with its speed and memory on the real host.

## Open questions

For the owner, at M3's charting:

1. May the sentence and the ingredient names go to a provider that keeps them for up to 30 days? A yes leads to D or E, a no to F.
2. Does "we're out of milk" also take milk out, or does the sentence only ever put food in?
3. Does saying a food that is already on hand restart its shelf life? Today `applyTaps` skips an ingredient whose state does not change.
4. Does #210 replace the sentence on Kitchen, or come after it?

## The run's sentences

85 ingredients: the 35 in `fixtures/store/ingredients.json` and 50 invented common ones. After each sentence, what was expected.

1. "eggs, half a cabbage and some rice": egg, cabbage, rice
2. "two carrots, an onion and a bit of ginger": carrot, onion, ginger
3. "I've got spuds, mince and a tin of tomatoes": potato, beef mince, chopped tomatoes
4. "scallions, zucchini and eggplant": spring onion, courgette, aubergine
5. "we're out of milk but there's butter and cheddar": butter, cheddar
6. "tofu, miso and a cucumber": tofu, miso, cucumber
7. "des œufs, un demi-chou et des carottes": egg, cabbage, carrot
8. "poireaux, pommes de terre and some bacon": leek, potato, bacon
9. "a jar of pickled walnuts and some salmon": salmon fillet
10. "chicken thighs, mushrooms and leftover rice": chicken thigh, mushrooms, cooked rice
11. "corn flour, soy and rice vinegar": cornflour, soy sauce, rice vinegar
12. "nothing much, just bread": bread

## UNVERIFIED

- **Time per call for D and E, and for C's transcription.** Neither provider publishes seconds; Anthropic ranks Haiku 5.5 "Fastest" of its own models [ANT-models]. No call was made, for want of a key.
- **Token counts for D and E** are assumed, rounded up from the 675 to 728 prompt tokens the local models counted, to leave room for the schema. The local models answered in 14 to 67 tokens without thinking; 300 leaves room for a little.
- **How well D and E match.** Only the local models and the matcher were run.
- **The run is small.** 12 invented sentences in English and French, with the expected answers not written independently of the run. It ranks the options; it does not measure them.
- **F on the owner's Umbrel.** The run used faster cores than a small home server is likely to have. The host's free memory was not checked.
- **On an iPhone.** Nothing was run on one: neither dictation in Kitchen's field, nor Web Speech or recording past the certificate warning.
- **Other providers**, Google and Mistral among them, were not compared.

<!-- Sources, all read 2026-12-24 -->

[APL-dictate]: https://support.apple.com/guide/iphone/dictate-text-iph2c0651d2/ios
[APL-privacy]: https://www.apple.com/legal/privacy/data/en/ask-siri-dictation/
[APL-avail]: https://www.apple.com/ios/feature-availability/
[WK-141]: https://webkit.org/blog/11648/new-webkit-features-in-safari-14-1/
[WK-recorder]: https://webkit.org/blog/11353/mediarecorder-api/
[WK-idl]: https://github.com/WebKit/WebKit/blob/eef21451d55a43369ef041dabd2a9f4e91402b37/Source/WebCore/Modules/speech/SpeechRecognition.idl#L30
[WK-task]: https://github.com/WebKit/WebKit/blob/eef21451d55a43369ef041dabd2a9f4e91402b37/Source/WebCore/Modules/speech/cocoa/WebSpeechRecognizerTask.mm#L104-L105
[WK-media]: https://github.com/WebKit/WebKit/blob/eef21451d55a43369ef041dabd2a9f4e91402b37/Source/WebCore/Modules/mediastream/MediaDevices.idl#L36-L43
[ANT-structured]: https://platform.claude.com/docs/en/build-with-claude/structured-outputs
[ANT-schema]: https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules
[ANT-earlier]: https://platform.claude.com/docs/en/build-with-claude/structured-outputs/earlier-models#enum-value-casing
[ANT-overview]: https://platform.claude.com/docs/en/api/overview
[ANT-models]: https://platform.claude.com/docs/en/models/overview
[ANT-pricing]: https://platform.claude.com/docs/en/about-claude/pricing
[ANT-retention]: https://platform.claude.com/docs/en/manage-claude/api-and-data-retention
[ANT-privacy]: https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data
[ANT-credits]: https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage
[OAI-structured]: https://developers.openai.com/api/docs/guides/structured-outputs
[OAI-luna]: https://developers.openai.com/api/docs/models/gpt-6-luna
[OAI-data]: https://developers.openai.com/api/docs/guides/your-data
[OAI-credits]: https://help.openai.com/en/articles/8264644-what-is-prepaid-billing
[OAI-stt]: https://developers.openai.com/api/docs/guides/speech-to-text
[OAI-transcribe]: https://developers.openai.com/api/docs/models/gpt-transcribe
[LL-server]: https://github.com/ggml-org/llama.cpp/blob/d5805a310531ead22814f7be4c148252bb0bcb4b/tools/server/README.md
[QWEN]: https://huggingface.co/Qwen/Qwen3.5-4B
[QWEN-gguf]: https://huggingface.co/ggml-org/Qwen3.5-4B-GGUF/tree/8d43d974efc48399cb58957ad49c8b26bf5a109c
[LFM-gguf]: https://huggingface.co/ggml-org/LFM3-1.7B-GGUF/tree/cd9c33738657dc76400006d225cf198afef8bfc9
[UMB-ollama]: https://github.com/getumbrel/umbrel-apps/blob/c3260d92daf420cc63e5af09adc577bb9e3fb0e6/ollama/umbrel-app.yml
[UMB-app]: https://github.com/getumbrel/umbrel/blob/d6fc036223c499763b2e0b3963be49bedf3e7466/packages/umbreld/source/modules/apps/app.ts#L573
[UMB-routes]: https://github.com/getumbrel/umbrel/blob/d6fc036223c499763b2e0b3963be49bedf3e7466/packages/umbreld/source/modules/apps/routes.ts#L100-L105
