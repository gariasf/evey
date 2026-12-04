import socket
import statistics
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path

import serial

server_port = 8021
rom_banner_window_s = 3
mdns_group = "224.0.0.251"
mdns_port = 5353
server_mdns_name = "evey.local"
router_silence_s = 2
cue_plug_in_after_s = 20
outage_press_interval_s = 2
reconnect_timeout_s = 900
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
    ask(f"wifi {ssid}\t{password}", "wifi_up", "wifi_up")
    ask(f"server {server_name} {server_port}", "server ", "server name=")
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


def mac_address():
    return subprocess.run(["ipconfig", "getifaddr", "en0"], capture_output=True, text=True).stdout.strip()


def gateway_address():
    route = subprocess.run(["route", "-n", "get", "default"], capture_output=True, text=True).stdout
    return next(line.split()[-1] for line in route.splitlines() if line.strip().startswith("gateway:"))


def router_answers(gateway):
    try:
        socket.create_connection((gateway, 80), timeout=0.5).close()
    except ConnectionRefusedError:
        return True
    except OSError:
        return False
    return True


def mdns_listener(address):
    listener = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
    listener.bind(("", mdns_port))
    membership = socket.inet_aton(mdns_group) + socket.inet_aton(address)
    listener.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, membership)
    listener.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(address))
    listener.settimeout(1)
    return listener


def answer_mdns(name):
    encoded_name = b"".join(bytes([len(label)]) + label.encode() for label in name.split(".")) + b"\0"
    question = encoded_name + b"\0\1"

    def serve():
        listener, address, checked_at = None, "", 0.0
        while True:
            if time.monotonic() - checked_at > 2:
                checked_at = time.monotonic()
                current_address = mac_address()
                if current_address != address:
                    if listener:
                        listener.close()
                    listener, address = None, ""
                    try:
                        listener = mdns_listener(current_address) if current_address else None
                        address = current_address
                    except OSError:
                        pass
            if not listener:
                time.sleep(1)
                continue
            try:
                query = listener.recv(9000)
                if len(query) > 12 and not query[2] & 0x80 and question in query.lower():
                    record = struct.pack(">HHIH", 1, 0x8001, 120, 4) + socket.inet_aton(address)
                    header = struct.pack(">6H", 0, 0x8400, 0, 1, 0, 0)
                    listener.sendto(header + encoded_name + record, (mdns_group, mdns_port))
            except OSError:
                pass

    threading.Thread(target=serve, daemon=True).start()


def cue(words):
    print(words, flush=True)
    subprocess.Popen(["say", words])


def reconnect():
    answer_mdns(server_mdns_name)
    gateway = gateway_address()
    address_before = mac_address()
    ask(f"server {server_mdns_name} {server_port}", "server ", "server name=")
    start = time.monotonic()

    def log(message):
        print(f"{time.monotonic() - start:7.1f}s {message}", flush=True)

    send("press next")
    line = last_line_if(wait_for(("press ", "press_failed"), timeout_s=30), ("press ", "press_failed"))
    if not line or not line.startswith("press "):
        sys.exit(f"reconnect stopped: no frame before the outage: {line}")
    last_reply = time.monotonic()
    log(f"board: {line}")
    cue("Unplug now")
    last_router_answer = time.monotonic()
    router_lost = router_back = first_frame = None
    plug_in_cued = False
    next_check = next_press = 0.0
    retries_ms = []
    outage_presses = outage_frames = 0
    deadline = time.monotonic() + reconnect_timeout_s
    while first_frame is None and time.monotonic() < deadline:
        line = read_line()
        now = time.monotonic()
        if line and line.startswith(("wifi_", "server_address", "request_failed", "press")):
            log(f"board: {line}")
            if line.startswith("wifi_retry"):
                retries_ms.append(line.split()[1].split("=")[1])
            if line.startswith("press ") and router_back:
                first_frame = now
            elif line.startswith("press ") and router_lost:
                outage_frames += 1
        if now >= next_check:
            next_check = now + 0.5
            if router_answers(gateway):
                last_router_answer = now
                if router_lost and not router_back:
                    router_back = now
                    log("mac: router answers again")
            elif not router_lost and now - last_router_answer > router_silence_s:
                router_lost = last_router_answer
                log("mac: router stopped answering")
        if router_lost and not plug_in_cued and now - router_lost > cue_plug_in_after_s:
            plug_in_cued = True
            cue("Plug it back in now")
        if router_lost and now >= next_press:
            next_press = now + outage_press_interval_s
            outage_presses += 1
            send("press next")
    if first_frame is None:
        sys.exit(f"reconnect stopped: no frame after the router came back (lost={router_lost} back={router_back})")
    print(
        f"reconnect last_reply_to_frame_s={first_frame - last_reply:.1f} "
        f"router_back_to_frame_s={first_frame - router_back:.1f} router_off_s={router_back - router_lost:.1f} "
        f"presses={outage_presses} frames_while_router_off={outage_frames} retries_ms={','.join(retries_ms) or 'none'} "
        f"mac_address_before={address_before} after={mac_address()}"
    )


wait_out_reset()
command = sys.argv[2]
if command == "setup":
    setup(sys.argv[3], sys.argv[4])
elif command == "reset":
    reset()
elif command == "latency":
    latency(int(sys.argv[3]), float(sys.argv[4]) if len(sys.argv) > 4 else 1)
elif command == "reconnect":
    reconnect()
else:
    send(" ".join(sys.argv[2:]))
    print(last_line_if(wait_for((command, "unknown"), timeout_s=25), (command, "unknown")))
