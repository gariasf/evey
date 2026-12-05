# PROTOTYPE (#76): presses Next over serial so the owner judges from 1 m, hands-free.
# usage: python3 cycle.py <port> [frame_pause_s] [title_pause_s] [presses]
import sys
import time
import urllib.request

import serial

port = sys.argv[1]
frame_pause_s = float(sys.argv[2]) if len(sys.argv) > 2 else 30
title_pause_s = float(sys.argv[3]) if len(sys.argv) > 3 else 5
presses = int(sys.argv[4]) if len(sys.argv) > 4 else 12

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
urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8021/show/0", method="POST"))
for press in range(presses):
    board.write(b"press next\n")
    print(wait_for(("press ", "press_failed", "press_ignored"), 30), flush=True)
    time.sleep(title_pause_s if press % 2 == 0 else frame_pause_s)
