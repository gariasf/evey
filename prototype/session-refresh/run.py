# PROTOTYPE (#141): serves fixture frames to the terminal and presses Next over serial, hands-free.
# usage: run.py <port> look <letters>          title card, home, then session start by that waveform
#        run.py <port> sessions <letter> <n>   n whole sessions by that waveform, then home cleaned to compare
#        run.py <port> clean                   the frame on the panel again, by today's full refresh
#        run.py check                          every frame is one the firmware decodes; needs no board
import re
import subprocess
import sys
import threading
import time
from email.utils import formatdate
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

here = Path(__file__).resolve().parent
golden = here.parent.parent / "fixtures" / "golden"
server_port = 8021
title_pause_s, home_pause_s, look_pause_s, session_pause_s, compare_pause_s = 2, 3, 8, 0.3, 15
refresh_kinds = {"A": "full", "B": "seeed-fast", "C": "otp-90", "D": "otp-110", "E": "partial"}
home_png = golden / "home-two-planned.png"
recipes = {"fixture-ginger-pork-bowl": 4, "fixture-chicken-cabbage-pancake": 5, "fixture-plain-rice": 3}
shown = {"png": home_png, "kind": "full", "number": 0}


def session_start(recipe):
    return golden / f"session-start-{recipe}.png"


def step(recipe, number):
    return golden / f"step-{recipe}-{number}.png"


class Terminal(BaseHTTPRequestHandler):
    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        png = shown["png"].read_bytes()
        self.send_response_only(200)
        for name, value in {
            "Date": formatdate(usegmt=True), "Content-Length": len(png), "Frame-Id": f"proto-{shown['number']}",
            "Refresh-Kind": shown["kind"], "Next-Wake-Seconds": 3600, "Stay-Awake-Seconds": 600,
        }.items():
            self.send_header(name, str(value))
        self.end_headers()
        self.wfile.write(png)

    def log_message(self, *arguments):
        pass


def check():
    frames = [home_png, *sorted((here / "cards").glob("*.png"))]
    for recipe, steps in recipes.items():
        frames += [session_start(recipe), *(step(recipe, number + 1) for number in range(steps))]
    for frame in frames:
        header = frame.read_bytes()[16:29]
        assert header == bytes([0, 0, 3, 32, 0, 0, 1, 224, 1, 0, 0, 0, 0]), (frame, header)
    print(f"{len(frames)} frames ok")


def open_board(port):
    import serial

    board = serial.Serial()
    board.port, board.baudrate, board.timeout = port, 115200, 0.1
    board.dtr = board.rts = False
    board.open()
    return board


def wait_for(board, prefixes, timeout_s):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        line = board.readline().decode(errors="replace").rstrip()
        if line.startswith(("full_refresh", "request_failed", "wifi_retry")):
            print(f"  {line}", flush=True)
        if line.startswith(prefixes):
            return line
    return None


def show(board, png, kind, pause_s):
    shown.update(png=png, kind=kind, number=shown["number"] + 1)
    board.write(b"press next\n")
    line = wait_for(board, ("press ", "press_failed", "press_ignored"), 20) or "no answer"
    fields = dict(re.findall(r"(\w+)=(\S+)", line))
    if not line.startswith("press "):
        sys.exit(f"stopped at {png.stem}: {line}")
    print(f"{png.stem} kind={kind} visible_ms={fields['visible_ms']} second_pass_ms={fields['second_pass_ms']}", flush=True)
    time.sleep(pause_s)


def look(board, letters):
    for letter in letters:
        subprocess.Popen(["say", letter])
        show(board, here / "cards" / f"{letter}.png", "partial", title_pause_s)
        show(board, home_png, "full", home_pause_s)
        show(board, session_start("fixture-ginger-pork-bowl"), refresh_kinds[letter], look_pause_s)


def sessions(board, letter, count):
    show(board, home_png, "full", home_pause_s)
    names = list(recipes)
    for index in range(count):
        recipe = names[index % len(names)]
        show(board, session_start(recipe), refresh_kinds[letter], session_pause_s)
        for number in range(recipes[recipe]):
            show(board, step(recipe, number + 1), "partial", session_pause_s)
        show(board, home_png, refresh_kinds[letter], session_pause_s)
    subprocess.Popen(["say", "look now"])
    time.sleep(compare_pause_s)
    subprocess.Popen(["say", "clean"])
    show(board, home_png, "full", 0)


def main():
    if sys.argv[1] == "check":
        return check()
    HTTPServer.allow_reuse_address = True
    server = HTTPServer(("", server_port), Terminal)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    board = open_board(sys.argv[1])
    if wait_for(board, ("ESP-ROM",), 3):
        wait_for(board, ("ready",), 60)
        time.sleep(1)
    command = sys.argv[2]
    if command == "look":
        look(board, sys.argv[3])
    elif command == "sessions":
        sessions(board, sys.argv[3], int(sys.argv[4]))
    elif command == "clean":
        show(board, home_png, "full", 0)


main()
