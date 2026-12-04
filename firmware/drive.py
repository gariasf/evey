import statistics
import subprocess
import sys
import time
from pathlib import Path

import serial

server_port = 8021
rom_banner_window_s = 3
repository_root = Path(__file__).resolve().parent.parent

board = serial.Serial()
board.port, board.baudrate, board.timeout = sys.argv[1], 115200, 0.1
board.dtr = board.rts = False
board.open()


def read_line():
    line_bytes = board.readline()
    return line_bytes.decode(errors="replace").rstrip() if line_bytes else None


def wait_for(prefixes, timeout_s, echo=False):
    deadline = time.monotonic() + timeout_s
    lines = []
    while time.monotonic() < deadline:
        line = read_line()
        if line is None:
            continue
        lines.append(line)
        if echo:
            print(f"  board: {line}", flush=True)
        if line.startswith(prefixes):
            return lines
    return lines


def send(line):
    board.write((line + "\n").encode())


def last_line_if(lines, prefixes):
    return lines[-1] if lines and lines[-1].startswith(prefixes) else None


def ask(line, answer_prefix, success_prefix, timeout_s=30):
    send(line)
    answer = last_line_if(wait_for((answer_prefix,), timeout_s), answer_prefix)
    print(answer, flush=True)
    if not answer or not answer.startswith(success_prefix):
        sys.exit(f"setup stopped: expected {success_prefix!r}")


def wait_out_reset():
    deadline = time.monotonic() + rom_banner_window_s
    while time.monotonic() < deadline:
        line = read_line()
        if line and line.startswith("ESP-ROM"):
            wait_for(("ready",), timeout_s=60)
            return


def reset():
    board.rts = True
    time.sleep(0.1)
    board.rts = False
    lines = wait_for(("ready",), timeout_s=60, echo=True)
    if not last_line_if(lines, "ready"):
        sys.exit("no ready line after the reset")
    return lines


def setup(wifi_path, server_name):
    ssid, password = Path(wifi_path).expanduser().read_text().splitlines()[:2]
    token = subprocess.run(
        ["npm", "run", "--silent", "token"], cwd=repository_root, capture_output=True, text=True, check=True
    ).stdout.split()[-1]
    ask(f"wifi {ssid}\t{password}", "wifi", "wifi stored connected=1")
    ask(f"server {server_name} {server_port}", "server", "server name=")
    ask(f"token {token}", "token", "token stored")
    if not any(line.startswith("shown ") for line in reset()):
        sys.exit("setup stopped: the board showed no frame")


def latency(press_count, pause_s):
    visible_ms = []
    for _ in range(press_count):
        time.sleep(pause_s)
        send("press next")
        line = last_line_if(wait_for(("press ", "press_failed"), timeout_s=30), ("press ", "press_failed"))
        print(line, flush=True)
        if line and line.startswith("press "):
            fields = dict(pair.split("=", 1) for pair in line.split()[1:])
            visible_ms.append(float(fields["visible_ms"]))
    if not visible_ms:
        sys.exit("latency stopped: no press showed a frame")
    print(f"latency presses={press_count} shown={len(visible_ms)} median_visible_ms={statistics.median(visible_ms):.0f}")


wait_out_reset()
command = sys.argv[2]
if command == "setup":
    setup(sys.argv[3], sys.argv[4])
elif command == "reset":
    reset()
elif command == "latency":
    latency(int(sys.argv[3]), float(sys.argv[4]) if len(sys.argv) > 4 else 1)
else:
    send(" ".join(sys.argv[2:]))
    print(last_line_if(wait_for((command, "unknown"), timeout_s=25), (command, "unknown")))
