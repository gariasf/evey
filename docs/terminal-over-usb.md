# Talking to the terminal over USB

How a Mac or a Windows PC reaches the reTerminal E1001 through its USB-C port: find the port, read the chip, back up and restore the flash, flash a sketch, and read its serial log. Use it for bring-up and whenever firmware is flashed by hand.

Every command here was run against the real board on 2026-12-02, the firmware setup on 2026-12-04, and the Windows commands on Windows 11 on 2026-12-07, except where marked untested. Each section gives the Mac's commands; a Windows note follows where they differ. Running the npm scripts on Windows is in `docs/windows.md`. evey's own firmware, in `firmware/`, is built with the same arduino-cli and core (ADR 0010).

## What is on the other end

- **A USB-to-serial bridge, not native USB.** The USB-C port goes to a WCH CH340 (USB ID `1a86:7523`) wired to the ESP32-S3's UART0. esptool resets the chip into its bootloader through the bridge's RTS and DTR lines.
- **No driver to install on the Mac.** macOS 27 binds its own CH340 driver (`com.apple.DriverKit-AppleUSBCHCOM`) and serves the board as `/dev/cu.usbserial-<n>`. Seeed's [getting started](https://wiki.seeedstudio.com/getting_started_with_reterminal_e1001/) page asks for WCH's driver; it is not needed.
- **Windows needs WCH's driver.** Windows 11 found none for the CH340 by itself: Device Manager shows the board under Other devices as `USB Serial`, with an error. Install `CH341SER.EXE` from [WCH's download page](https://www.wch-ic.com/downloads/CH341SER_EXE.html) and replug; the board then shows under Ports as `USB-SERIAL CH340 (COM<n>)`. Driver 4.0.2026.2 was tested.
- **The chip.** ESP32-S3 revision v0.2, 8 MB embedded PSRAM, 32 MB flash.
- **The factory flash.** Seeed's partition table fills it up to `0x1E90000`:

  | Partition | Kind | Start | Size |
  |---|---|---|---|
  | nvs | data | `0x9000` | 500 KB |
  | otadata | data | `0x86000` | 8 KB |
  | phy_init | data | `0x88000` | 4 KB |
  | app0 | app | `0x90000` | 12 MB |
  | app1 | app | `0xC90000` | 12 MB |
  | spiffs | data | `0x1890000` | 6 MB |

## Before plugging in

1. Slide the power switch on the back to ON.
2. Use a USB-C data cable, straight into the computer, not through a hub. A charge-only cable shows no device at all.
3. Press the green key (right) to wake the board. Seeed: "It is not possible to flash the firmware properly when the device is in the shutdown or sleep state" ([getting started](https://wiki.seeedstudio.com/getting_started_with_reterminal_e1001/)).

## Tools, once

```sh
brew install esptool arduino-cli
arduino-cli config init
arduino-cli config add board_manager.additional_urls \
  https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json
arduino-cli core update-index
arduino-cli core install esp32:esp32@3.3.13
library_directory="$(arduino-cli config get directories.user)/libraries/Seeed_GFX2"
git clone https://github.com/Seeed-Studio/Seeed_GFX2.git "$library_directory"
git -C "$library_directory" checkout b8436b2
```

- `config init` fails if a config already exists; carry on.
- **Core 3.3.13, not 4.0.0:** Seeed_GFX2 at `b8436b2` does not compile on 4.0.0 (`invalid conversion from 'int8_t' {aka 'signed char'} to 'gpio_num_t'` in `Bus_ESP32RGB.cpp`).
- Tested with esptool 5.7.0 and arduino-cli 1.6.0.

On Windows, install the two tools with winget and pip, then run the `arduino-cli` and `git` lines above in Git Bash:

```sh
winget install --id ArduinoSA.CLI --version 1.6.0 --exact
python -m venv ~/esptool
~/esptool/Scripts/python -m pip install esptool==5.7.0
```

- winget puts `arduino-cli` in `C:\Program Files\Arduino CLI`, on the PATH of shells opened afterwards.
- **esptool gets its own virtual environment**, as Homebrew gives it one on the Mac. It brings pyserial, which `firmware/drive.py` uses. `python -I`, which the scripts below use, ignores packages installed with `pip install --user`, so an esptool installed that way leaves `drive.py` with `No module named 'serial'`.
- **Add `-X utf8`** wherever the commands below run Python on Windows. Python 3.14 and earlier otherwise write piped or redirected output in cp1252, and the replacement character that the boot's garbage decodes to stops the script with `UnicodeEncodeError`.

## Find the port

```sh
ls /dev/cu.usbserial-*
```

The commands below use `/dev/cu.usbserial-10`; the number depends on the Mac's USB port.

On Windows, the port is `COM<n>`; `~/esptool/Scripts/python -m serial.tools.list_ports -v` names it `USB-SERIAL CH340 (COM<n>)`, with `VID:PID=1A86:7523`. The Windows commands below use `COM3`.

## Read the chip

```sh
esptool --port /dev/cu.usbserial-10 flash-id
```

Expect `ESP32-S3`, `Embedded PSRAM 8MB` and `Detected flash size: 32MB`.

On Windows: `~/esptool/Scripts/esptool --port COM3 flash-id`.

## Back up the flash

The owner's board was backed up on 2026-12-02, before its first flash: 33,554,432 bytes, SHA-256 `8d1f59b016cb82ad087681a041a8a3d883b49c3e9ebcd141383a5437c8d64d33`. The image is kept off the repo, because it is Seeed's firmware and the repo is public. Repeat this only for a new board, before flashing it.

A single 32 MB read fails at 921600 and at 460800 baud with `Invalid head of packet ... Possible serial noise or corruption`, and the same 1 MB at `0x300000` failed four times running at 460800. So read 1 MB at a time and fall back to slower speeds; 115200 never failed.

```sh
port=/dev/cu.usbserial-10
backup_directory=~/reterminal-e1001-factory
chunk_directory="$backup_directory/chunks"
chunk_bytes=$((1024 * 1024))
mkdir -p "$chunk_directory"
for chunk_index in $(seq 0 31); do
  chunk_file=$(printf '%s/chunk-%02d.bin' "$chunk_directory" "$chunk_index")
  [ -s "$chunk_file" ] && continue
  for baud in 460800 230400 115200; do
    esptool --port "$port" --baud "$baud" read-flash \
      $((chunk_index * chunk_bytes)) "$chunk_bytes" "$chunk_file" >/dev/null 2>&1 && break
    rm -f "$chunk_file"
  done
  if [ -s "$chunk_file" ]; then echo "chunk $chunk_index/31 read at $baud baud"; else echo "chunk $chunk_index failed at every speed"; break; fi
done
if [ "$(ls "$chunk_directory" | wc -l)" -eq 32 ]; then
  cat "$chunk_directory"/chunk-*.bin > "$backup_directory/factory-flash-32mb.bin"
  shasum -a 256 "$backup_directory/factory-flash-32mb.bin"
fi
```

It prints a line per chunk, and the image and its hash only once all 32 chunks are read. On Windows, untested: run it in Git Bash with `esptool` as `~/esptool/Scripts/esptool` and `shasum -a 256` as `sha256sum`. A run that stops part way resumes where it left off. At 460800 a chunk takes about 27 s; at 115200, 94 s.

## Restore the flash

Untested. Writing the image back puts the board as it was when backed up:

```sh
esptool --port /dev/cu.usbserial-10 write-flash 0 ~/reterminal-e1001-factory/factory-flash-32mb.bin
```

Also untested: Seeed's web Firmware Flasher, linked from the [getting started](https://wiki.seeedstudio.com/getting_started_with_reterminal_e1001/) page, installs Seeed's demo firmware without a backup, and its "Full Flash" resets the board "to factory state".

## Flash a sketch

```sh
arduino-cli compile --upload -p /dev/cu.usbserial-10 \
  --fqbn esp32:esp32:XIAO_ESP32S3:PSRAM=opi,CDCOnBoot=cdc,UploadSpeed=460800 <sketch-folder>
```

- **The board is XIAO_ESP32S3 with OPI PSRAM**, as Seeed's [Arduino page](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino/) says. Its only flash size is 8 MB, so a sketch sees 8 of the 32 MB.
- **`CDCOnBoot=cdc` sends `Serial` to the USB-C port.** The option's ids read backwards: `cdc` is labelled Disabled, which puts `Serial` on UART0, where the CH340 is. The default, Enabled, puts it on the chip's native USB, which nothing is wired to, and the log stays silent.
- **esptool checks what it wrote:** each region ends with `Hash of data verified.`
- **On Windows**, the same command with `-p COM3` and `UploadSpeed=512000` (tested in #156); the core offers 460800 only on Linux and macOS (see the next section).
- **The bring-up sketch** (keys, buzzer, partial refresh timings) is `prototype/bringup` on branch `prototype/21-key-press-to-frame`.

## Flash and set up evey's firmware

```sh
npm run firmware -- --upload -p /dev/cu.usbserial-10
"$(brew --prefix esptool)/libexec/bin/python" -I firmware/drive.py /dev/cu.usbserial-10 \
  setup ~/.config/evey/wifi "$(scutil --get LocalHostName).local"
```

- **Start the server first** (`npm run serve`): setup mints the terminal's token with `npm run token`, then resets the board, which fetches its first frame.
- **The Wi-Fi file** sits outside the repo: the SSID on line 1, the password on line 2, mode 600. The script sends it to the board and never prints it.
- **The fourth argument is the server's name.** A name ending in `.local` is looked up over mDNS each time Wi-Fi comes up and after a request fails to connect (ADR 0010); anything else is used as an address or a DNS name. When the lookup fails, the board uses the last address that answered for that name. A Mac whose `/Library/Preferences/com.apple.mDNSResponder.plist` sets `NoMulticastAdvertisements` never answers for its own name, so pass its address instead, `"$(ipconfig getifaddr en0)"`, and run setup again when the router reboots and the address changes.
- **A server on the Umbrel:** pass the token as a fifth argument instead of minting one with `npm run token`. The host wizard runs setup this way, with a token from the evey app's terminal (`docs/host.md`).
- **NVS keeps** the Wi-Fi credentials, the name, the port, the token, the last address that answered and its name, the last press's sequence number and the glyph strip across resets and reflashes; a full erase means setup again.
- **What a good run prints:** `wifi stored`, `wifi_up ip=… channel=… rssi=…`, `server name=… port=8021`, `token stored length=43`, then the boot: `wifi_up …`, `server_address name=… address=… source=…`, `request …`, `reply status=200 … refresh=partial …`, `shown frame_id=… refresh=full …` (a board with no frame of its own always starts with a full refresh), `ready`. A `reply status=401` means the token is stale: run setup again. The board keeps its last frame.
- **Other commands:** `drive.py <port> reset` resets the board and prints its boot; `drive.py <port> status` prints the board's state without secrets; any other line is sent to the board as typed.
- **Latency:** `drive.py <port> latency <presses> [pause_s]` sends `press next` that many times, `pause_s` apart (1 s by default), prints each press's timing line, then `latency … median_visible_ms=…`. `press next` acts exactly like the green key, Next. A timing line's times are ms from the key edge; `visible_ms` is when the new frame shows. A Next sent while one is unanswered logs `press_ignored`.
- **The three keys:** left is Move (GPIO5), middle is Grid (GPIO4), and the green one on the right is Next (GPIO3), as Seeed's [peripherals page](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino_peripherals/) numbers them. `press move`, `press grid` and `press next` as serial lines act exactly like the keys, and `press long-move` like Move held down.
- **Move** acts when the key comes up. It inverts the next of the frame's Move stops on the board, with no request, and logs `move stop=… stops=… visible_ms=… second_pass_ms=…`, timed from the key coming up. After the last stop it shows none highlighted, as `stop=-1`. A new frame starts with none highlighted.
- **Back** is Move on a frame with no stops, which is every frame but home with a plan. It sends a press with `key=back` as the key comes up, and logs a press line like Next's. `press move` does the same.
- **Grid and Next** each send a press that names the highlighted stop, as `stop=<index>`, or `stop=` when none is. Next starts the frame's timer only when no stop is highlighted.
- **A long Move,** Move held for 0.8 s, undoes the last press as soon as the 0.8 s pass, and the key coming up afterwards does nothing.
  - **A press whose request never reached the server** is dropped from the outbox, an undo press included: the board logs `press_dropped sequence=…`, then `timer_dropped ends_unix_s=…` for the timer a Next started, and the frame stays as it was.
  - **A press that is out to the server**, or whose request went out and got no answer, may already be applied. The long Move waits until the server answers that press, then undoes it there; after a Back, which nothing undoes, it undoes the step done before.
  - **Otherwise** the board sends a press with `key=undo`; the server walks back its last press and answers with the frame that leaves.
  - Next, Grid and Back are ignored while the undo waits. A second long Move meanwhile, or one before the first frame has shown, logs `press_ignored key=undo reason=unanswered`. Each press line ends with `timers=…`, the timers the board runs once that frame is shown.
- **Driven presses:** `drive.py <port> press <key>…` presses each key in turn in one serial session and prints each outcome: `drive.py <port> press move move next`. An argument that ends in `.png` saves the frame shown at that point, so `press move first.png next detail.png` records a highlight and what Next opened from it.
- **Wi-Fi loss:** the board retries 1 s after Wi-Fi drops, for any reason, and doubles the wait after each failed attempt up to 30 s. An attempt that hasn't connected after 15 s counts as failed (`ATTEMPT_TIMEOUT`). Each retry logs `wifi_retry in_ms=… reason=…`. A request fails after 1 s without a connection or 3 s without a reply, and keys keep working meanwhile.
- **An unanswered press** logs `press_failed` and is sent again every 2 s, or as soon as Wi-Fi is back, until the server answers it. Next, Grid and Back are ignored meanwhile, and Move still works on home (ADR 0010). A Move pressed while the request is still out waits for its outcome: it moves the highlight after `press_failed`, and is dropped when the reply brings a new frame.
- **Timers:** Next on a frame that names a timer logs `timer_started seconds=… ends_unix_s=…`. Each minute drawn into a slot logs `timer_shown minutes=… ends_unix_s=…`. Just before a deep sleep, each running timer's slot shows its end time instead, in the server's time zone, and logs `timer_shown ends_at=14:45 ends_unix_s=…`; the wake draws the minutes again. At the end the board logs `timer_rung ends_unix_s=…`, inverts the reading, and asks for the current frame with `wake_reason=timer`. It beeps for 30 s or until the next key, then logs `ring_done`. A Move that stops the ring leaves the highlight where it was (`press_ignored key=move reason=ring`, `key=back` on a frame with no stops, or `key=undo` for `press long-move`), and undoes nothing however long it is held. `ring` as a serial line rings without a timer; `ring <percent>` does it at that PWM duty, up to 50, for trying a volume, and `ring 0` stops it. The firmware's own is 12.
- **The stamp:** when that request fails (`refresh_failed`), or a press has gone 3 s unanswered, the board draws the stamp in the bottom right corner and logs `stamp as_of="Tue 14:02"`: the time the shown frame arrived, in the server's time zone.
- **The glyph strip:** the boot logs `glyph_strip name=… source=flash`. A reply that names another strip is followed by a `wake_reason=strip` request and `glyph_strip name=… source=server`.
- **Sleep:** the board deep-sleeps once nothing keeps it awake, and logs `deep_sleep seconds=… frame_saved=1 unix=…`. What keeps it awake: a press or a serial line, for the reply's `Stay-Awake-Seconds` (10 min in a session, 30 s otherwise, 10 min from a server that sends none; a reset counts as one); a request, for 60 s while it is unanswered; a timer, for the 2 min before it ends; the buzzer, and the 5 min after it stops. A scheduled wake 2 min before a timer's end stays awake until that timer ends, even when the reply's clock puts the end further off: the board's sleep clock ran 1.3% fast in #115's run, 22 s over a 28 min sleep. It sleeps until the reply's `Next-Wake-Seconds`, or 2 min before the next timer ends, 1 h at most. A wake prints the ROM's boot lines, then `wake cause=schedule` or `wake cause=key`. A scheduled wake asks for the current frame with `wake_reason=refresh` and logs `unchanged frame_id=… refresh=none` when there is nothing to redraw, or `refresh=full` when it cleaned the panel after partial refreshes, which only home asks for; a key's wake acts as that key, so on home Move answers without a request, and elsewhere it sends Back, when the key comes up, or it is a long Move when it is held. A long Move still waiting for a press's answer waits on through a sleep. A named wake that passes while the board is awake sends the same request. An asleep board answers no serial line: `drive.py <port> reset` wakes it, as a first boot.
- **A sleep run:** `drive.py <port> timer 1500` after `npm run plan -- fixture-chicken-vegetable-curry` (20 min). The board sleeps 10 min after the last press or serial line, wakes 2 min before the timer ends, then logs `timer_rung` and `ring_done`, and sleeps again 5 min after `ring_done`. Any wait over 12 min sleeps: the 10 min after the press, then the 2 min before the timer's end. A directory as a last argument adds frame dumps, which are serial lines: the last, at `ring_done`, keeps the board awake 10 min rather than 5.
- **A timer run:** `drive.py <port> timer <timeout_s>` presses Next until one starts a timer, then prints the board's log with the seconds since the start, until the board sleeps after `ring_done`. Plan a fixture recipe with a walk-away step first: `npm run plan -- fixture-chicken-vegetable-curry` (20 min). A directory as a last argument gets `timer-started.png` and `ring-done.png`. When the board sleeps and wakes before the ring, it also gets, once the wake's frame is shown, `asleep.png`, what the panel showed while asleep, and `woken.png`.
- **An undo run:** `drive.py <port> undo` checks both kinds of long Move against a fixture recipe with a walk-away step, planned as for a timer run. It presses Next until one starts a timer, then a long Move, and checks that the frame is the one from before that Next with one timer fewer. It then sets the board's port to 1, where nothing answers, presses Next again, and checks that a long Move drops it and its timer. It sets the port back and checks that Next on the same frame starts the timer again, then prints `undo frame_id=… server=undone outbox=dropped`. It stops with the reason on the first check that fails.
- **A scripted run:** `drive.py <port> console` sends each line of its standard input to the board and prints the board's log with the seconds since the start, until the input closes. A shell block that echoes `press next`, waits and stops the server drives a whole scenario in one serial session.
- **What the panel shows:** `drive.py <port> frame <file.png>` saves the frame the board last drew, with the minutes and the stamp it added, as an 800×480 1-bit PNG. `drive.py <port> frame <file.png> saved` saves the frame the board kept in flash at its last sleep, which is what the panel showed while it slept. From a reset until the next sleep the board has none to send, and logs `frame_failed reason=unsaved`. The dump takes about 9 s, and the board does nothing else meanwhile; log lines that land between its rows are printed. Opening the port usually resets the board, so a frame that depends on what came before is saved by the command that made it, as `timer` does.
- **Reconnect:** `drive.py <port> reconnect` times a router power-cycle. It runs on the Mac only: it asks `ipconfig getifaddr` and `route` for addresses and speaks with `say`. While it runs, the board's server name is `evey.local`, and the driver answers mDNS for that name with the Mac's current address, for a Mac that sets `NoMulticastAdvertisements`. It shows one frame, then says "Unplug now" aloud and in its output. After the router stops answering it presses Next every 2 s, which the board ignores while one press is unanswered, and says "Plug it back in now" 20 s later. It ends at the first frame after a failed press or after the router answers again, and prints `reconnect last_reply_to_frame_s=… router_back_to_frame_s=… presses=… failed=… retries_ms=… host_address_before=… after=… changed=yes|no`. `changed=no` means the Mac kept its address, so the run didn't show a lookup of a new one. On the way out it sets the server name back to the Mac's address.

On Windows, in Git Bash. Untested on Windows: `setup`, `latency` and sending other lines. Tested: the compile, the upload at 512000 baud, `status`, `reset` and `timer` (#156).

```sh
arduino-cli compile --upload -p COM3 \
  --fqbn esp32:esp32:XIAO_ESP32S3:PSRAM=opi,CDCOnBoot=cdc,UploadSpeed=512000 firmware
~/esptool/Scripts/python -I -X utf8 firmware/drive.py COM3 setup ~/.config/evey/wifi <server-address> "$(npm run --silent token)"
```

- **Not `npm run firmware`.** Its board names `UploadSpeed=460800`, which the ESP32 core offers only on Linux and macOS, so on Windows it stops with `invalid value '460800' for option 'UploadSpeed'`. Windows offers 115200, 230400, 256000, 512000 and 921600. Verify compiles the firmware in Linux, so this touches only an upload from Windows. The first compile on Windows took 6.5 minutes.
- **Pass the token** as the fifth argument. `drive.py` mints one by running `npm` without a shell, and Windows finds no `npm` that way.
- **The server's address** for a server on the PC is in `docs/windows.md`.

## Read the serial log

```sh
arduino-cli monitor -p /dev/cu.usbserial-10 --config baudrate=115200,dtr=off,rts=off
```

- **DTR and RTS off.** The monitor holds both on by default, and that keeps the chip in reset: one line of garbage, then nothing.
- The log starts with whatever the sketch prints next. The bring-up sketch prints a line per key press: `key=3 count=1 partial_ms=1306 key_to_frame_ms=1455 ok=1`.
- Quit with Ctrl-C.
- **On Windows**, the same command with `-p COM3` holds the port while it runs; a line printing there is untested. Windows lets one program at a time open a COM port, so quit the monitor before running esptool or `drive.py`.

## Read the boot log

Boot messages print before the monitor attaches. To read them, reset the board from the Mac with a pulse on RTS and listen for 15 s, using the pyserial that Homebrew's esptool carries:

```sh
"$(brew --prefix esptool)/libexec/bin/python" -I - /dev/cu.usbserial-10 <<'EOF'
import sys, time, serial
port = serial.Serial()
port.port, port.baudrate, port.timeout = sys.argv[1], 115200, 0.5
port.dtr = port.rts = False
port.open()
port.rts = True
time.sleep(0.1)
port.rts = False
deadline = time.time() + 15
while time.time() < deadline:
    line = port.readline()
    if line:
        print(line.decode(errors="replace").rstrip(), flush=True)
EOF
```

It prints the ROM's boot lines (`ESP-ROM:esp32s3-20210327`, `rst:0x1 (POWERON)`) and then the sketch's first output.

On Windows, run it with `~/esptool/Scripts/python -I -X utf8 - COM3`.

## When it goes wrong

| Symptom | Cause | Fix |
|---|---|---|
| No `/dev/cu.usbserial-*` | Charge-only cable, a hub, or the switch off | Data cable straight into the Mac; switch ON |
| Windows: no COM port, and no `USB Serial` under Other devices | Charge-only cable, a hub, or the switch off | Data cable straight into the PC; switch ON |
| Windows: `USB Serial` with an error under Other devices | No CH340 driver | Install WCH's `CH341SER.EXE` and replug |
| Windows: `could not open port 'COM3': PermissionError(13, 'Access is denied.'` | Another program holds the port | Quit the monitor or other serial program |
| `Invalid head of packet` | Serial errors at high baud | Lower `--baud`; read in chunks as above |
| esptool cannot connect | Board asleep | Press the green key and retry |
| Monitor shows garbage, then nothing | DTR and RTS on hold the chip in reset | `--config baudrate=115200,dtr=off,rts=off` |
| Monitor silent while the screen works | `Serial` on native USB | Rebuild with `CDCOnBoot=cdc` |
| `invalid conversion ... gpio_num_t` when compiling | ESP32 core 4.0.0 | `arduino-cli core install esp32:esp32@3.3.13` |
| `request_failed stage=resolve` | The server's machine does not announce its `.local` name | Run setup with its address |
