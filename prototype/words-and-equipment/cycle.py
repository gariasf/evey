# PROTOTYPE (#77): presses Next over serial so the owner judges from 1 m, hands-free.
# usage: python3 cycle.py <port> <first_frame> <frame_count> [frame_pause_s] [title_pause_s]
import sys
import time
import urllib.request

import serial

port = sys.argv[1]
first_frame = int(sys.argv[2])
frame_count = int(sys.argv[3])
frame_pause_s = float(sys.argv[4]) if len(sys.argv) > 4 else 30
title_pause_s = float(sys.argv[5]) if len(sys.argv) > 5 else 6

board = serial.Serial()
board.port, board.baudrate, board.timeout = port, 115200, 0.1
board.dtr = board.rts = False
board.open()


def read_line():
    line_bytes = board.readline()
    return line_bytes.decode(errors="replace").rstrip() if line_bytes else None


def wait_for(prefixes, timeout_s):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        line = read_line()
        if line and line.startswith(prefixes):
            return line
    return None


if wait_for(("ESP-ROM",), 3):
    wait_for(("ready",), 60)
    time.sleep(8)
urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:8021/show/{first_frame}", method="POST"))
for press in range(frame_count * 2):
    board.write(b"press next\n")
    print(wait_for(("press ", "press_failed", "press_ignored"), 30), flush=True)
    time.sleep(title_pause_s if press % 2 == 0 else frame_pause_s)
print("round done", flush=True)
