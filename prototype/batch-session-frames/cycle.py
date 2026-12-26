# PROTOTYPE (#296): presses Next over serial so the owner judges from 1 m, hands-free.
# usage: python3 cycle.py <port> <first frame, as 5a> <frame count> [frame_pause_s] [title_pause_s]
import sys
import time
import urllib.request

import serial

port = sys.argv[1]
first_frame = sys.argv[2]
frame_count = int(sys.argv[3])
frame_pause_s = float(sys.argv[4]) if len(sys.argv) > 4 else 20
title_pause_s = float(sys.argv[5]) if len(sys.argv) > 5 else 5

board = serial.Serial()
board.port, board.baudrate, board.timeout = port, 115200, 0.1
board.dtr = board.rts = False
board.open()


def wait_for(prefixes, timeout_s):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        line = board.readline().decode(errors="replace").rstrip()
        if line.startswith(prefixes):
            return line
    return None


# Opening the port usually resets the board, and its boot fetches a frame.
if wait_for(("ESP-ROM",), 3):
    wait_for(("ready",), 60)
show_request = urllib.request.Request(f"http://127.0.0.1:8021/show/{first_frame}", method="POST")
print(urllib.request.urlopen(show_request).read().decode().rstrip(), flush=True)
for press_index in range(frame_count * 2):
    board.write(b"press next\n")
    print(wait_for(("press ", "press_failed", "press_ignored"), 30), flush=True)
    time.sleep(title_pause_s if press_index % 2 == 0 else frame_pause_s)
print("round done", flush=True)
