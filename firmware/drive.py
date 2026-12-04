import subprocess
import sys
import time
from pathlib import Path

import serial

server_port = 8021
repository_root = Path(__file__).resolve().parent.parent

port = serial.Serial()
port.port, port.baudrate, port.timeout = sys.argv[1], 115200, 0.1
port.dtr = port.rts = False
port.open()


def read_line():
    raw = port.readline()
    return raw.decode(errors="replace").rstrip() if raw else None


def wait_for(prefixes, timeout_s=30, echo=False):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        line = read_line()
        if line is None:
            continue
        if echo:
            print(f"  board: {line}", flush=True)
        if line.startswith(prefixes):
            return line
    return None


def send(line):
    port.write((line + "\n").encode())


def wait_out_reset():
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        line = read_line()
        if line and line.startswith("ESP-ROM"):
            wait_for(("ready",), 60)
            return


def reset():
    port.rts = True
    time.sleep(0.1)
    port.rts = False
    if not wait_for(("ready",), 60, echo=True):
        sys.exit("no ready line after the reset")


def setup(wifi_path, server_name):
    ssid, password = Path(wifi_path).expanduser().read_text().splitlines()[:2]
    token = subprocess.run(
        ["npm", "run", "--silent", "token"], cwd=repository_root, capture_output=True, text=True, check=True
    ).stdout.split()[-1]
    send(f"wifi {ssid}\t{password}")
    print(wait_for(("wifi ", "wifi_usage")), flush=True)
    send(f"server {server_name} {server_port}")
    print(wait_for(("server ", "server_usage")), flush=True)
    send(f"token {token}")
    print(wait_for(("token ",)), flush=True)
    reset()


wait_out_reset()
command = sys.argv[2]
if command == "setup":
    setup(sys.argv[3], sys.argv[4])
elif command == "reset":
    reset()
else:
    send(" ".join(sys.argv[2:]))
    print(wait_for((sys.argv[2], "unknown"), 5))
