# Talking to the terminal over USB

How a Mac reaches the reTerminal E1001 through its USB-C port: find the port, read the chip, back up and restore the flash, flash a sketch, and read its serial log. Use it for bring-up and whenever firmware is flashed by hand. Every command here was run against the real board on 2026-12-02, except where marked untested.

## What is on the other end

- **A USB-to-serial bridge, not native USB.** The USB-C port goes to a WCH CH340 (USB ID `1a86:7523`) wired to the ESP32-S3's UART0. esptool resets the chip into its bootloader through the bridge's RTS and DTR lines.
- **No driver to install.** macOS 27 binds its own CH340 driver (`com.apple.DriverKit-AppleUSBCHCOM`) and serves the board as `/dev/cu.usbserial-<n>`. Seeed's wiki suggests the WCH driver; it is not needed.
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
2. Use a USB-C data cable, straight into the Mac, not through a hub. A charge-only cable shows no device at all.
3. Press the green key (right) to wake the board. Seeed: "It is not possible to flash the firmware properly when the device is in the shutdown or sleep state" ([getting started](https://wiki.seeedstudio.com/getting_started_with_reterminal_e1001/)).

## Tools, once

```sh
brew install esptool arduino-cli
arduino-cli config init
arduino-cli config add board_manager.additional_urls \
  https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json
arduino-cli core update-index
arduino-cli core install esp32:esp32@3.3.13
git clone https://github.com/Seeed-Studio/Seeed_GFX2.git \
  "$(arduino-cli config get directories.user)/libraries/Seeed_GFX2"
```

Use core 3.3.13, not 4.0.0: Seeed_GFX2 at `b8436b2` does not compile on 4.0.0 (`invalid conversion from 'int8_t' {aka 'signed char'} to 'gpio_num_t'` in `Bus_ESP32RGB.cpp`). Tested with esptool 5.7.0 and arduino-cli 1.6.0.

## Find the port

```sh
ls /dev/cu.usbserial-*
```

The commands below use `/dev/cu.usbserial-10`; the number depends on the Mac's USB port.

## Read the chip

```sh
esptool --port /dev/cu.usbserial-10 flash-id
```

Expect `ESP32-S3`, `Embedded PSRAM 8MB` and `Detected flash size: 32MB`.

## Back up the flash

Do this once, before the first flash overwrites Seeed's firmware. Keep the image outside the repo: it is Seeed's firmware, not ours, and the repo is public.

A single 32 MB read fails at 921600 and at 460800 baud with `Invalid head of packet ... Possible serial noise or corruption`, and the same 1 MB at `0x300000` failed four times at 460800. So read 1 MB at a time and fall back to slower speeds; 115200 never failed.

```sh
port=/dev/cu.usbserial-10
backup_dir=~/reterminal-e1001-factory
chunk_dir="$backup_dir/chunks"
chunk_bytes=$((1024 * 1024))
mkdir -p "$chunk_dir"
for chunk_index in $(seq 0 31); do
  chunk_file=$(printf '%s/chunk-%02d.bin' "$chunk_dir" "$chunk_index")
  [ -s "$chunk_file" ] && continue
  for baud in 460800 230400 115200 115200; do
    esptool --port "$port" --baud "$baud" read-flash \
      $((chunk_index * chunk_bytes)) "$chunk_bytes" "$chunk_file" >/dev/null 2>&1 && break
    rm -f "$chunk_file"
  done
  [ -s "$chunk_file" ] || { echo "chunk $chunk_index failed"; break; }
done
cat "$chunk_dir"/chunk-*.bin > "$backup_dir/factory-flash-32mb.bin"
shasum -a 256 "$backup_dir/factory-flash-32mb.bin"
```

A run that stops part way resumes where it left off. At 460800 a chunk takes about 27 s; at 115200, 94 s. On 2026-12-02, 23 chunks read at 460800, 7 at 230400 and 2 at 115200, in about 22 minutes.

## Restore the flash

Untested. Writing the image back puts the board as it was when backed up:

```sh
esptool --port /dev/cu.usbserial-10 write-flash 0 ~/reterminal-e1001-factory/factory-flash-32mb.bin
```

Seeed's web Firmware Flasher, linked from the [getting started](https://wiki.seeedstudio.com/getting_started_with_reterminal_e1001/) page, also reinstalls their firmware without a backup; its "Full Flash" wipes the board to the factory state.

## Flash a sketch

```sh
arduino-cli compile --upload -p /dev/cu.usbserial-10 \
  --fqbn esp32:esp32:XIAO_ESP32S3:PSRAM=opi,CDCOnBoot=cdc,UploadSpeed=460800 <sketch-folder>
```

- **The board is XIAO_ESP32S3 with OPI PSRAM**, as Seeed's [Arduino page](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino/) says. Its only flash size is 8 MB, so a sketch sees 8 of the 32 MB.
- **`CDCOnBoot=cdc` sends `Serial` to the USB-C port.** The option's ids read backwards: `cdc` is labelled Disabled, which puts `Serial` on UART0, where the CH340 is. The default, Enabled, puts it on the chip's native USB, which nothing is wired to, and the log stays silent.
- **esptool checks what it wrote:** each region ends with `Hash of data verified.`
- **A sketch picks the panel by product:** `Seeed_GFX display(Seeed_Product::reTerminal_E1001);`, then `display.begin()`. Seeed_GFX2's example is `examples/ePaper Displays/reTerminal E Series/reTerminal E1001/reTerminal_E1001_HelloWorld`.
- **The bring-up sketch** (keys, buzzer, partial refresh timings) is `prototype/bringup` on branch `prototype/21-key-press-to-frame`.

## Read the serial log

```sh
arduino-cli monitor -p /dev/cu.usbserial-10 --config baudrate=115200,dtr=off,rts=off
```

- **DTR and RTS off.** The monitor holds both on by default, and that keeps the chip in reset: one line of garbage, then nothing.
- **Boot messages print before the monitor attaches**, so the log starts with whatever the sketch prints next. The bring-up sketch prints a line per key press: `key=3 count=1 partial_ms=1306 key_to_frame_ms=1455 ok=1`.
- Quit with Ctrl-C.

## When it goes wrong

| Symptom | Cause | Fix |
|---|---|---|
| No `/dev/cu.usbserial-*` | Charge-only cable, a hub, or the switch off | Data cable straight into the Mac; switch ON |
| `Invalid head of packet` | Serial errors at high baud | Lower `--baud`; read in chunks as above |
| esptool cannot connect | Board asleep | Press the green key and retry |
| Monitor shows garbage, then nothing | DTR and RTS on hold the chip in reset | `--config baudrate=115200,dtr=off,rts=off` |
| Monitor silent while the screen works | `Serial` on native USB | Rebuild with `CDCOnBoot=cdc` |
| `invalid conversion ... gpio_num_t` when compiling | ESP32 core 4.0.0 | `arduino-cli core install esp32:esp32@3.3.13` |
