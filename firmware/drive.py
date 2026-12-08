import socket
import statistics
import struct
import subprocess
import sys
import threading
import time
import zlib
from pathlib import Path

import serial

server_port = 8021
rom_banner_window_s = 3
mdns_group = "224.0.0.251"
mdns_port = 5353
server_mdns_name = "evey.local"
router_silence_s = 2
router_probe_timeout_s = 0.2
cue_plug_in_after_s = 20
outage_press_interval_s = 2
reconnect_timeout_s = 900
timer_press_limit = 12
ring_to_sleep_timeout_s = 900
wake_to_frame_timeout_s = 60
closed_port = 1
press_outcomes = ("press ", "press_failed", "press_dropped", "press_ignored", "press_usage", "move ")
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


def setup(wifi_path, server_name, token=None):
    ssid, password = Path(wifi_path).expanduser().read_text().splitlines()[:2]
    token = token or subprocess.run(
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


def host_address():
    return subprocess.run(["ipconfig", "getifaddr", "en0"], capture_output=True, text=True).stdout.strip()


def gateway_address():
    route = subprocess.run(["route", "-n", "get", "default"], capture_output=True, text=True).stdout
    return next(line.split()[-1] for line in route.splitlines() if line.strip().startswith("gateway:"))


def router_answers(gateway):
    try:
        socket.create_connection((gateway, 80), timeout=router_probe_timeout_s).close()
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
    listener.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
    listener.settimeout(1)
    return listener


def answer_mdns(name):
    encoded_name = b"".join(bytes([len(label)]) + label.encode() for label in name.split(".")) + b"\0"
    question = encoded_name + b"\0\1"

    def serve():
        listener, address, checked_at_s = None, "", 0.0
        while True:
            if time.monotonic() - checked_at_s > 2:
                checked_at_s = time.monotonic()
                current_address = host_address()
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
    address_before = host_address()
    ask(f"server {server_mdns_name} {server_port}", "server ", "server name=")
    try:
        time_outage(gateway, address_before)
    finally:
        ask(f"server {host_address()} {server_port}", "server ", "server name=")


def time_outage(gateway, address_before):
    start_s = time.monotonic()

    def log(message):
        print(f"{time.monotonic() - start_s:7.1f}s {message}", flush=True)

    send("press next")
    line = last_line_if(wait_for(("press ", "press_failed"), timeout_s=30), ("press ", "press_failed"))
    if not line or not line.startswith("press "):
        sys.exit(f"reconnect stopped: no frame before the outage: {line}")
    last_reply_s = time.monotonic()
    log(f"board: {line}")
    cue("Unplug now")
    last_router_answer_s = time.monotonic()
    router_lost_s = router_back_s = first_frame_s = None
    plug_in_cued = False
    next_check_s = next_press_s = 0.0
    retries_ms = []
    outage_presses = failed_presses = 0
    deadline_s = time.monotonic() + reconnect_timeout_s
    while first_frame_s is None and time.monotonic() < deadline_s:
        line = read_line()
        now_s = time.monotonic()
        if line and line.startswith(("wifi_", "server_address", "request_failed", "press")):
            log(f"board: {line}")
            if line.startswith("wifi_retry"):
                retries_ms.append(line.split()[1].split("=")[1])
            if line.startswith("press_failed") and router_lost_s:
                failed_presses += 1
            if line.startswith("press ") and (failed_presses or router_back_s):
                first_frame_s = now_s
        if now_s >= next_check_s:
            next_check_s = now_s + 0.5
            if router_answers(gateway):
                last_router_answer_s = now_s
                if router_lost_s and not router_back_s:
                    router_back_s = now_s
                    log("host: router answers again")
            elif not router_lost_s and now_s - last_router_answer_s > router_silence_s:
                router_lost_s = last_router_answer_s
                log("host: router stopped answering")
        if router_lost_s and not plug_in_cued and now_s - router_lost_s > cue_plug_in_after_s:
            plug_in_cued = True
            cue("Plug it back in now")
        if router_lost_s and now_s >= next_press_s:
            next_press_s = now_s + outage_press_interval_s
            outage_presses += 1
            send("press next")
    if first_frame_s is None:
        sys.exit(f"reconnect stopped: no frame after the outage (lost={router_lost_s} back={router_back_s})")
    address_after = host_address()
    router_back_to_frame = f"{first_frame_s - router_back_s:.1f}" if router_back_s else "none"
    print(
        f"reconnect last_reply_to_frame_s={first_frame_s - last_reply_s:.1f} "
        f"router_back_to_frame_s={router_back_to_frame} presses={outage_presses} failed={failed_presses} "
        f"retries_ms={','.join(retries_ms) or 'none'} host_address_before={address_before} "
        f"after={address_after} changed={'yes' if address_after != address_before else 'no'}"
    )


def png_chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def save_frame(png_path, saved=False):
    send("frame saved" if saved else "frame")
    lines = wait_for(("frame ", "frame_failed"), timeout_s=10)
    announcement = last_line_if(lines, "frame ")
    if not announcement:
        sys.exit(f"frame stopped: the board did not start the dump: {lines[-1] if lines else 'no answer'}")
    fields = dict(pair.split("=", 1) for pair in announcement.split()[1:])
    row_count, row_bytes = int(fields["rows"]), int(fields["row_bytes"])
    rows = []
    for line in wait_for(("frame_done",), timeout_s=60):
        try:
            row = bytes.fromhex(line)
        except ValueError:
            row = b""
        if len(row) == row_bytes:
            rows.append(row)
        elif line != "frame_done":
            print(f"  board: {line}", flush=True)
    if len(rows) != row_count:
        sys.exit("frame stopped: the dump was cut short")
    header = struct.pack(">IIBBBBB", row_bytes * 8, row_count, 1, 0, 0, 0, 0)
    pixels = zlib.compress(b"".join(b"\0" + row for row in rows))
    chunks = png_chunk(b"IHDR", header) + png_chunk(b"IDAT", pixels) + png_chunk(b"IEND", b"")
    Path(png_path).write_bytes(b"\x89PNG\r\n\x1a\n" + chunks)
    print(f"frame saved to {png_path}", flush=True)


def press(keys_and_frames):
    for key_or_frame in keys_and_frames:
        if key_or_frame.endswith(".png"):
            save_frame(key_or_frame)
            continue
        send(f"press {key_or_frame}")
        outcome = last_line_if(wait_for(press_outcomes, timeout_s=30), press_outcomes)
        print(f"{key_or_frame}: {outcome}", flush=True)


def timer(timeout_s, frames_directory=None):
    start_s = time.monotonic()

    def log(line):
        print(f"{time.monotonic() - start_s:7.1f}s {line}", flush=True)

    def log_until(prefix, wait_s):
        deadline_s = time.monotonic() + wait_s
        while time.monotonic() < deadline_s:
            line = read_line()
            if line is None:
                continue
            log(line)
            if line.startswith(prefix):
                return line
        return None

    for _ in range(timer_press_limit):
        send("press next")
        lines = wait_for(("press ", "press_failed"), timeout_s=30)
        for line in lines:
            log(line)
        if any(line.startswith("timer_started") for line in lines):
            break
    else:
        sys.exit("timer stopped: no press started a timer")
    frames = Path(frames_directory) if frames_directory else None
    if frames:
        save_frame(frames / "timer-started.png")
    line = log_until(("wake cause=", "ring_done") if frames else "ring_done", timeout_s)
    if line and line.startswith("wake cause="):
        log_until(("shown ", "unchanged ", "refresh_failed"), wake_to_frame_timeout_s)
        save_frame(frames / "asleep.png", saved=True)
        save_frame(frames / "woken.png")
        line = log_until("ring_done", timeout_s)
    if not line:
        sys.exit("timer stopped: the ring did not end before the timeout")
    if frames:
        save_frame(frames / "ring-done.png")
    if not log_until("deep_sleep", ring_to_sleep_timeout_s):
        sys.exit("timer stopped: the board did not sleep after the ring")


def undo():
    start_s = time.monotonic()

    def press_key(key, until):
        send(f"press {key}")
        lines = wait_for(until, timeout_s=30)
        for line in lines:
            print(f"{time.monotonic() - start_s:7.1f}s {line}", flush=True)
        return lines

    def fields(line):
        return dict(pair.split("=", 1) for pair in line.split()[1:])

    def board_status():
        send("status")
        line = last_line_if(wait_for(("status ",), timeout_s=10), "status ")
        if not line:
            sys.exit("undo stopped: the board gave no status")
        return fields(line)

    for _ in range(timer_press_limit):
        frame_before = board_status()["frame_id"]
        lines = press_key("next", ("press ", "press_failed"))
        if not lines or not lines[-1].startswith("press "):
            sys.exit("undo stopped: the server did not answer Next")
        if any(line.startswith("timer_started") for line in lines):
            break
    else:
        sys.exit("undo stopped: no press started a timer")
    timers_after_next = int(fields(lines[-1])["timers"])
    undone = last_line_if(press_key("long-move", ("press ", "press_failed")), "press ")
    if not undone or fields(undone)["frame_id"] != frame_before:
        sys.exit(f"undo stopped: the frame did not go back to {frame_before}")
    if int(fields(undone)["timers"]) != timers_after_next - 1:
        sys.exit("undo stopped: the undone step's timer is still running")

    settings = board_status()
    ask(f"server {settings['server']} {closed_port}", "server ", "server name=")
    try:
        lines = press_key("next", ("press_failed",))
        if not any(line.startswith("timer_started") for line in lines):
            sys.exit("undo stopped: Next in the outbox started no timer")
        lines = press_key("long-move", ("timer_dropped", "press_ignored"))
        if not last_line_if(lines, "timer_dropped") or not any(line.startswith("press_dropped") for line in lines):
            sys.exit("undo stopped: the press in the outbox was not dropped with its timer")
    finally:
        ask(f"server {settings['server']} {settings['port']}", "server ", "server name=")
    lines = press_key("next", ("press ", "press_failed"))
    if not any(line.startswith("timer_started") for line in lines) or not lines[-1].startswith("press "):
        sys.exit("undo stopped: the server did not take Next on the same step after the drop")
    print(f"undo frame_id={frame_before} server=undone outbox=dropped", flush=True)


def console():
    start_s = time.monotonic()
    input_closed = threading.Event()

    def forward():
        for line in sys.stdin:
            send(line.strip())
        input_closed.set()

    threading.Thread(target=forward, daemon=True).start()
    while not input_closed.is_set():
        line = read_line()
        if line is not None:
            print(f"{time.monotonic() - start_s:7.1f}s {line}", flush=True)


wait_out_reset()
command = sys.argv[2]
if command == "setup":
    setup(*sys.argv[3:6])
elif command == "reset":
    reset()
elif command == "latency":
    latency(int(sys.argv[3]), float(sys.argv[4]) if len(sys.argv) > 4 else 1)
elif command == "reconnect":
    reconnect()
elif command == "press":
    press(sys.argv[3:])
elif command == "undo":
    undo()
elif command == "timer":
    timer(float(sys.argv[3]), *sys.argv[4:5])
elif command == "frame":
    save_frame(sys.argv[3], saved=sys.argv[4:5] == ["saved"])
elif command == "console":
    console()
else:
    send(" ".join(sys.argv[2:]))
    print(last_line_if(wait_for((command, "unknown"), timeout_s=25), (command, "unknown")))
