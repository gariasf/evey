import hashlib
import statistics
import subprocess
import sys
import time
from pathlib import Path

import serial
import socket

port = serial.Serial()
port.port, port.baudrate, port.timeout = sys.argv[1], 115200, 0.1
port.dtr = port.rts = False
port.open()
seconds_between_presses = 3


def wait_out_reset():
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        raw = port.readline()
        if raw.startswith(b"ESP-ROM"):
            while not port.readline().startswith(b"full_refresh"):
                pass
            return


def fields(line):
    return dict(part.split("=", 1) for part in line.split()[1:] if "=" in part)


def read_line():
    raw = port.readline()
    if not raw:
        return None, None
    return raw.decode(errors="replace").rstrip(), time.monotonic()


def wait_for(prefixes, timeout_s=30, echo=False):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        line, arrived = read_line()
        if line is None:
            continue
        if echo:
            print(f"  board: {line}", flush=True)
        if line.startswith(prefixes):
            return line, arrived
    return None, None


def send(line):
    port.write((line + "\n").encode())


def setup(credentials_path):
    ssid, password = Path(credentials_path).expanduser().read_text().splitlines()[:2]
    mac_ip = subprocess.run(["ipconfig", "getifaddr", "en0"], capture_output=True, text=True).stdout.strip()
    send(f"wifi {ssid}\t{password}")
    print(wait_for(("wifi connected",), 30)[0])
    pairwise_master_key = hashlib.pbkdf2_hmac("sha1", password.encode(), ssid.encode(), 4096, 32).hex()
    send(f"psk {pairwise_master_key}")
    print(wait_for(("psk",))[0])
    send(f"server {mac_ip} 8021")
    print(wait_for(("server",))[0])
    send("status")
    print(wait_for(("status",))[0])


def matrix(presses_per_case):
    stages = ["request_out_ms", "first_byte_ms", "last_byte_ms", "decoded_ms", "power_ready_ms", "visible_ms", "second_pass_ms"]
    print("| Power save | Format | Region | Server delay | Bytes | " + " | ".join(stages) + " | Failed |")
    print("|---" * (len(stages) + 6) + "|")
    for power_save in ["none", "min", "max"]:
        send(f"ps {power_save}")
        wait_for(("ps",))
        for image_format in ["bin", "png"]:
            for region in ["full", "timer"]:
                for delay_ms in [0, 100]:
                    results, failures = [], 0
                    for _ in range(presses_per_case):
                        time.sleep(seconds_between_presses)
                        send(f"press {image_format} {region} {delay_ms}")
                        line, _ = wait_for(("press", "press_failed"))
                        if line and line.startswith("press "):
                            results.append(fields(line))
                        else:
                            failures += 1
                    if not results:
                        print(f"| {power_save} | {image_format} | {region} | {delay_ms} | | all failed |")
                        continue
                    medians = [statistics.median(float(result[stage]) for result in results) for stage in stages]
                    print(f"| {power_save} | {image_format} | {region} | {delay_ms} | {results[0]['bytes']} | "
                          + " | ".join(f"{median:.0f}" for median in medians) + f" | {failures} |", flush=True)
                    for result in results:
                        print("    " + " ".join(f"{stage}={result[stage]}" for stage in stages), file=sys.stderr)


def deep_sleep(runs_per_mode):
    for mode in ["psk", "fast", "plain"]:
        for run in range(runs_per_mode):
            send(f"sleep 3 {mode}")
            wait_for(("sleeping",))
            _, rom_arrived = wait_for(("ESP-ROM",), 20)
            line, wake_arrived = wait_for(("wake ",), 40)
            if not line or rom_arrived is None:
                print(f"{mode} run {run + 1}: no wake line")
                continue
            values = fields(line)
            boot_offset_ms = (wake_arrived - rom_arrived) * 1000 - float(values["printed_ms"])
            visible_after_rom_ms = boot_offset_ms + float(values["visible_ms"])
            print(f"{mode} run {run + 1}: rom_to_visible_ms={visible_after_rom_ms:.0f} rom_to_app_clock_zero_ms={boot_offset_ms:.0f} {line}", flush=True)
            time.sleep(seconds_between_presses)


def router_answers(gateway):
    try:
        socket.create_connection((gateway, 80), timeout=0.5).close()
        return True
    except OSError:
        return False


def wifi_loss(gateway):
    mac_ip = subprocess.run(["ipconfig", "getifaddr", "en0"], capture_output=True, text=True).stdout.strip()
    send(f"server {mac_ip} 8021")
    wait_for(("server",))
    send("pin")
    print(wait_for(("pinned",), 30)[0], flush=True)
    send("ticks 600")
    wait_for(("ticks",))
    print("Switch the access point off now, wait about 60 s, then switch it back on.", flush=True)
    last_gateway_reply = None
    gateway_back = None
    gateway_lost = False
    last_ping = 0
    events = []
    last_tick_wifi = None
    deadline = time.monotonic() + 540
    while time.monotonic() < deadline:
        line, arrived = read_line()
        if line and line.startswith(("wifi_event", "ticks_done")):
            events.append((arrived, line))
            print(f"  {arrived:.1f} board: {line}", flush=True)
        if line and line.startswith("tick "):
            tick = fields(line)
            if int(tick["late_ms"]) > 50 or tick["wifi"] != last_tick_wifi:
                print(f"  {arrived:.1f} board: {line}", flush=True)
            last_tick_wifi = tick["wifi"]
        now = time.monotonic()
        if now - last_ping >= 0.25:
            last_ping = now
            reachable = router_answers(gateway)
            if reachable and not gateway_lost:
                last_gateway_reply = now
            if not reachable and not gateway_lost and last_gateway_reply and now - last_gateway_reply > 2:
                gateway_lost = True
                print(f"  {last_gateway_reply:.1f} mac: last gateway reply before the outage", flush=True)
            if reachable and gateway_lost and gateway_back is None:
                gateway_back = now
                print(f"  {now:.1f} mac: gateway reachable again", flush=True)
        if gateway_back and any(line.startswith("wifi_event got_ip") and arrived > last_gateway_reply for arrived, line in events):
            break
    time.sleep(2)
    mac_ip = subprocess.run(["ipconfig", "getifaddr", "en0"], capture_output=True, text=True).stdout.strip()
    send(f"server {mac_ip} 8021")
    wait_for(("server",))
    send("press png full 0")
    print("  first press after reconnect: " + str(wait_for(("press", "press_failed"))[0]))
    send("ticks 0")


def ghost(presses):
    checkpoints = {5, 10, 30, 60}
    send("label clean")
    wait_for(("label",))
    send("clean")
    wait_for(("full_refresh",))
    time.sleep(10)
    for press_number in range(1, presses + 1):
        is_checkpoint = press_number in checkpoints
        send(f"label #{press_number}{' LOOK' if is_checkpoint else ''}")
        wait_for(("label",))
        send("press png full 0")
        line, _ = wait_for(("press", "press_failed"))
        print(f"#{press_number} visible_ms={fields(line).get('visible_ms') if line else None}", flush=True)
        time.sleep(20 if is_checkpoint else seconds_between_presses)
    send("label after clean")
    wait_for(("label",))
    send("clean")
    wait_for(("full_refresh",))
    print("done: full refresh after the last press", flush=True)


def legibility(hold_s):
    for name, caption in [("grid-12", "grid 2.5 mm"), ("grid-15", "grid 3.1 mm"), ("grid-17", "grid 3.5 mm"), ("step-a", "step screen")]:
        send(f"label {caption}")
        wait_for(("label",))
        send(f"show {name}")
        print(wait_for(("shown", "show_failed"))[0], flush=True)
        print(f"showing {caption} for {hold_s} s", flush=True)
        time.sleep(hold_s)
    send("label ")
    wait_for(("label",))


wait_out_reset()
command = sys.argv[2]
if command == "setup":
    setup(sys.argv[3])
elif command == "matrix":
    matrix(int(sys.argv[3]) if len(sys.argv) > 3 else 6)
elif command == "sleep":
    deep_sleep(int(sys.argv[3]) if len(sys.argv) > 3 else 3)
elif command == "wifi-loss":
    wifi_loss(sys.argv[3])
elif command == "ghost":
    ghost(int(sys.argv[3]) if len(sys.argv) > 3 else 60)
elif command == "legibility":
    legibility(int(sys.argv[3]) if len(sys.argv) > 3 else 45)
else:
    send(" ".join(sys.argv[2:]))
    for _ in range(50):
        line, _ = read_line()
        if line:
            print(line)
