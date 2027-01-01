# The terminal fetches a frame per press and keeps its own timers

The terminal is a thin client of the server. Each Next, Grid, Back or long Move press is one HTTP request, and the reply is the next frame as a 1-bit PNG. The server holds the session and renders every pixel. The terminal keeps only what has to answer at once or survive an unreachable server: the Move highlight, the presses not yet answered, and its last frame. The owner decided this on 2026-12-02 in [Terminal–server protocol](https://github.com/gariasf/evey/issues/22), from [`interactive-epaper-clients-esp32.md`](../research/interactive-epaper-clients-esp32.md), TRMNL's pull contract in [`software-prior-art.md`](../research/software-prior-art.md) and the measurements of [Key press to frame on the real board](https://github.com/gariasf/evey/issues/21).

Amended 2026-12-26 ([owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-8090295676), [#283](https://github.com/gariasf/evey/issues/283), [#284](https://github.com/gariasf/evey/issues/284)): a session has no timers. The server holds none, no reply names one, and the firmware has no timer or buzzer code. The title, the next paragraph and the options below keep the words they were decided in.

#21 settled the shape. With Wi-Fi power save off, a Next press showed a server-rendered step screen in 466 ms. The network finished inside the panel's 128 ms power-on: first byte at 10 ms, PNG decoded at 25 ms. While the panel powers off between presses, a frame fetched ahead of time would make no press faster, so prefetching would buy only offline stepping, at the cost of invalidating cached frames whenever a timer or the conductor changes the plan.

## Considered options

- **Prefetched frames, with or without timers on the terminal** (the research note's B and D). The terminal could step through cached frames offline, but every cached frame goes stale when a timer ends or the conductor replans.
- **Rendering on the terminal** (C). Presses would never wait on the network, but a second renderer in C++, with fonts of its own, would have to pass the same 1-bit checks as the server's.
- **A timer strip rendered by the server every minute.** The simplest firmware, but the countdown freezes when the server is unreachable. **Finish times** ("ready 18:42") stay true without redrawing, but leave the arithmetic to the cook.
- **Move as a round trip.** Any highlight style, but 466 ms a press, and none offline.
- **TRMNL's two calls,** a JSON reply naming an image and then a fetch: a second round trip and a JSON parser in the firmware. **A binary envelope** can't be read with `curl -i`. **WebSocket or MQTT** push what nothing needs pushed: every change the terminal shows follows a press, a timer it holds, or a wake it scheduled.
- **PlatformIO.** Its official ESP32 platform 8.0.0 carries Arduino core 3.3.12, and 9.0.0 moves to core 4.0.0, which Seeed_GFX2 does not compile on ([`terminal-over-usb.md`](../terminal-over-usb.md)). arduino-cli is what the board's documentation and #21 use. **Bare ESP-IDF** loses Seeed_GFX2, which is an Arduino library.
- **A captive portal, Improv, or credentials compiled in** for setup: a portal is firmware for a one-off, and compiled-in Wi-Fi means a reflash. **A DHCP reservation** for finding the server is router configuration, on two access points.
- **TLS with a pinned certificate:** a handshake on every reconnect and a certificate to rotate, for traffic that stays on the home network. **No authentication:** anyone on the Wi-Fi reads the owner's data.

## Decisions

### Who holds what

- **The server holds the session:** its recipes, the steps done, each Next of a batch session with its time, the step the conductor chose, those it foresaw, the wait that step follows and the dishes waiting, and the trail that Back and undo walk (amended 2026-12-29, [#303](https://github.com/gariasf/evey/issues/303): it held none of the waits; amended 2026-12-29, [#301](https://github.com/gariasf/evey/issues/301): of a batch session it held when each wait began; amended 2026-12-26, [M5 charting](https://github.com/gariasf/evey/issues/2#issuecomment-8092753373): a session held one recipe and no wait's start; amended 2026-12-26, [owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-8090295676): it also held when each timer started). It renders every pixel the terminal shows.
- **The terminal holds** the Move highlight, an outbox of presses not yet answered, and its last frame with that frame's metadata, all kept across deep sleep. It has no font of its own (amended 2026-12-26, [#284](https://github.com/gariasf/evey/issues/284): it also held running timers and the buzzer).

### Requests and replies

- **One endpoint, `POST /terminal`,** called on a press and a wake. The body lists the outbox's presses, one per line as `key=value` pairs. An empty body asks for the current frame.
- **Request headers:** the device token, the battery voltage in millivolts, RSSI, the firmware version and the wake reason.
- **The reply body is the frame:** a 1-bit PNG at 800×480, about 5 KB, decoded with the ESP32-S3 ROM's inflate.
- **The reply headers carry:**
  - the frame id;
  - full or partial refresh;
  - the next wake, and how long a press keeps the terminal awake (added 2026-12-08, [#115](https://github.com/gariasf/evey/issues/115));
  - the Move stops;
  - the glyph strip's name;
  - the firmware to install, when there is one (see Firmware updates; added 2026-12-30).

  Until 2026-12-26 they also carried each timer slot and the timer that Next starts ([owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-8090295676)).

  The `Date` header sets the terminal's clock, and the RTC keeps it through sleep. The server's UTC offset travels beside it, so the stamp shows the server's local time (added 2026-12-08, [#112](https://github.com/gariasf/evey/issues/112)).
- **Whole frames only,** never changed regions. The server asks for a full refresh when home answers a wake the terminal scheduled, and a partial one otherwise, so no press flashes the panel. A terminal with no frame of its own, after a flash or a reset, draws its first with a full refresh whatever the reply asks (amended 2026-12-23, [#212](https://github.com/gariasf/evey/issues/212); it was "a full refresh at a session's start and end, and a partial one otherwise").
- **The glyph strip** holds the digits, a colon, "as of", the weekday names and the unit " min", drawn by the server's renderer (amended 2026-12-08, [#158](https://github.com/gariasf/evey/issues/158); it was "the digits, a colon, "as of" and the weekday names", and the frame drew the unit after the slot). Nothing draws " min" any more; it stays in the strip so that the server and the firmware need no shared release (added 2026-12-26, [#284](https://github.com/gariasf/evey/issues/284)). The terminal fetches it with a `GET`, keeps it in flash under its name, and fetches it again only when the name changes.
- **Low battery** shows on home and in the backoffice, from the voltage header.

### Presses

- **Each press carries:**
  - a sequence number, kept across deep sleep;
  - the id of the frame it acted on;
  - the highlighted Move stop;
  - its time on the terminal's clock.
- **The server applies each sequence number once.** A replay gets the current frame back, so a Next sent twice never marks two steps done.
- **A press means what the cook saw.** The server reads it against the frame it names. An action that is no longer possible, such as a step already done or a recipe no longer planned, changes nothing.

  Next with nothing picked on home means "open session start" for the plan as it is now, even when that home was drawn before the plan was set or replaced. Session start is where the cook sees the plan, and only Next there starts it: Next on a session start drawn for a recipe the plan no longer names starts nothing and answers home (added 2026-12-08, [#140](https://github.com/gariasf/evey/issues/140); amended 2026-12-20, [#193](https://github.com/gariasf/evey/pull/193): the plan was one recipe, and it answered that one's session start).
- **Move is Back on a frame with no Move stops.** The terminal sends it as `key=back` (added 2026-12-26, [#277](https://github.com/gariasf/evey/issues/277): such a Move was ignored).
- **Move never leaves the terminal on a frame with Move stops.** Each frame lists its Move stops as rectangles, and Move inverts the next one with a partial refresh. A highlight is always an inverted rectangle.
- **Long Move undoes.** A press still in the outbox is dropped there. Otherwise the undo goes to the server.

### Timers and the buzzer

None (amended 2026-12-26, [owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-8090295676), [#284](https://github.com/gariasf/evey/issues/284)). Until then the terminal started a walk-away timer at its Next press, drew the minutes left into a slot the server laid out, or the end time while it slept, and rang at the timer's end, with or without Wi-Fi.

### When the server is unreachable

- **One pending press at a time.** While a Next, Grid or Back is unanswered, further ones are ignored. Move and undo still work.
- **The "as of" stamp** ("as of Tue 14:02", the frame's time) is composed from the glyph strip in a fixed corner. It appears when a scheduled refresh fails or a press stays unanswered for about 3 s, and goes with the next frame.

### Waking and sleeping

- **Between sessions the terminal deep-sleeps.** Each reply names the next wake: 1 h ahead (amended 2026-12-22, [#202](https://github.com/gariasf/evey/issues/202): it was home's next change, midnight for a leftover's dates, at most 1 h ahead). A wake redraws only if what the panel shows would change: the terminal compares the new frame to the one it shows (amended 2026-12-08, [#115](https://github.com/gariasf/evey/issues/115); it was "only if the frame id changed", which misses the stamp). The exception is cleaning: when home asks for a full refresh, the terminal runs it on an unchanged frame too if it has drawn a partial refresh since its last full one (added 2026-12-23, [#212](https://github.com/gariasf/evey/issues/212)). A named wake that passes while the terminal is awake asks for the current frame then.
- **A key wake** handles the press that woke the terminal once it is awake. It then stays awake, Wi-Fi associated with power save off, until 30 s pass without a press.
- **In a session it stays awake with power save off** for 10 minutes after a press. Then it deep-sleeps until a key or the next named wake (amended 2026-12-26, [#284](https://github.com/gariasf/evey/issues/284): a timer near its end, or one that had just rung, also kept it awake, and it woke 2 minutes before a timer ended). The session lives on the server, so it survives the sleep.
- **The reply says which rule holds.** The terminal does not know whether a session is open, so each reply carries the seconds a press keeps it awake: 600 in a session, 30 otherwise. Its last frame is kept in flash (added 2026-12-08, [#115](https://github.com/gariasf/evey/issues/115)).

### Network, setup and authentication

- **Setup over USB serial.** A script in the repo sends the Wi-Fi SSID and password, the server's mDNS hostname and port, and a device token. The terminal stores them in flash. No captive portal and no BLE.
- **Finding the server:** the host's `.local` name, looked up each time Wi-Fi comes up, falling back to the last address that answered. No BSSID pinning, so the terminal roams between access points that share an SSID.
- **Authentication:** the device token in a header on every request, its hash stored on the server. Plain HTTP on the home network only. The terminal's endpoints are not served over Tailscale ([ADR 0004](0004-the-server-runs-at-home-in-a-container.md)).
- **Reconnecting is the firmware's job.** Arduino-ESP32 3.3.13 stops reconnecting after one AUTH_FAIL (#21), so the firmware retries whatever the reason: after 1 s, then doubling to 30 s.
- **The network runs in its own task,** with short timeouts (about 1 s to connect, 3 s for a reply), so the keys never wait on it.

### Firmware updates

Added 2026-12-30 ([M7 charting](https://github.com/gariasf/evey/issues/2#issuecomment-8227202490)). The first firmware that installs the next one is flashed over USB ([#340](https://github.com/gariasf/evey/issues/340)).

- **The terminal installs its own firmware from the server.** The server's image carries it, so the owner presses Update on the Umbrel and nothing else. The firmware's version is worked out from what it is built from, and the terminal sends its own with every request.
- **Only when nobody is cooking.** The server names new firmware only in its reply to a wake the terminal scheduled, with home showing, no session open and the battery not low. A key pressed during the download cancels it and does its usual job, and the next scheduled wake tries again.
- **A firmware that can't reach the server goes back** to the one before. It has 5 minutes to get a reply. The bootloader goes back by itself when an unconfirmed firmware resets, but not when it wakes from deep sleep (`CONFIG_BOOTLOADER_SKIP_VALIDATE_IN_DEEP_SLEEP` in core 3.3.13), so the firmware goes back itself before it would sleep. One that went back is not tried again; the next release replaces it.
- **The server keeps working with the firmware before the one it carries,** because the terminal updates later than the server, or not at all.
- **The terminal shows nothing about it.** Home flashes once as it restarts. When the terminal is still on the old firmware a day later, Week says so.
- **Firmware is not signed.** Someone on the home network who poses as the server could install firmware of their own. That network already reaches a backoffice with no login. Signing would add a private key to keep in CI and never lose; it comes back if people the owner doesn't trust use the network.
- *Not chosen:* installing only at night, which would hold every fix back until morning.

### Firmware

- **Our own, MIT, on Seeed_GFX2** ([ADR 0005](0005-the-terminal-is-a-reterminal-e1001.md)), built with arduino-cli on Arduino-ESP32 core 3.3.13. The core and the library are pinned. PNG decoding uses the ROM's inflate, and no other firmware library is added.
- **The core is LGPL-2.1.** Publishing the firmware's MIT source lets anyone relink it.
- **`npm run verify` builds the firmware** with arduino-cli, in the stage that evey's image takes it from ([ADR 0009](0009-the-server-is-typescript-on-node-rendering-with-headless-chromium.md); amended 2026-12-30, [#338](https://github.com/gariasf/evey/issues/338)).

## Consequences

- **No auto light sleep.** Stock core 3.3.13 ships without `CONFIG_PM_ENABLE` (#21), so an awake session runs with power save off. Suppose the days between charges in real use miss ADR 0005's week per charge (amended 2026-12-30, [M7 charting](https://github.com/gariasf/evey/issues/2#issuecomment-8227202490): [#40](https://github.com/gariasf/evey/issues/40) was to measure the current). ADR 0005's fallback comes first: a cable or a larger battery. After that comes a core rebuilt with power management on, through pioarduino's hybrid compile or ESP-IDF with Arduino as a component. Neither was checked here.
- **Feedback after a wake:**
  - **A Move that wakes the terminal on home** should answer in under a second, with no network involved (estimated from #21's stage times, not measured).
  - **A Next, Grid or Back that wakes it** waits for Wi-Fi: 3.1 s at the median from deep sleep to first frame on the owner's network, up to 16 s when the first fetch stalled (#21).
  - **Once awake,** presses take about 0.47 s.
- **Amended alongside this ADR:**
  - [ADR 0002](0002-terminal-concept-card-led-step-screen-on-three-keys.md): the server holds the session.
  - [ADR 0005](0005-the-terminal-is-a-reterminal-e1001.md): a session sleeps through long waits.

  ADR 0004's question of what the terminal shows while the host is down is answered above.
- **Screens are drawn for this protocol.** Highlights are inverted rectangles, and the "as of" stamp's corner stays clear.
- **Reconnect time after a router power-cycle is not measured** (amended 2026-12-30, [M7 charting](https://github.com/gariasf/evey/issues/2#issuecomment-8227202490): the network layer's ticket was to measure it, and the owner waived it in [#56](https://github.com/gariasf/evey/issues/56)). `drive.py <port> reconnect` times it if the terminal is ever slow or stuck after a router restart.
- **Not decided here:**
  - Firmware updates without USB. Decided since: see Firmware updates (amended 2026-12-30, [M7 charting](https://github.com/gariasf/evey/issues/2#issuecomment-8227202490)).
  - When an abandoned session ends. Decided since (amended 2026-12-20, [#169](https://github.com/gariasf/evey/issues/169)): after 12 h with no press, counted from when a walk-away step's minutes are over (amended 2026-12-26, [owner's decision](https://github.com/gariasf/evey/issues/2#issuecomment-8090295676): a running timer held it open), and the session still takes the fresh ingredients it used out of the pantry ([ADR 0002](0002-terminal-concept-card-led-step-screen-on-three-keys.md), [ADR 0007](0007-the-pantry-is-on-hand-or-not-and-leftovers-age-out.md)).
  - The screens themselves.
