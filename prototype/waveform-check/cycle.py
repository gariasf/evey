import sys, time, serial
port = serial.Serial()
port.port, port.baudrate, port.timeout = sys.argv[1], 115200, 0.2
port.dtr = port.rts = False
port.open()
presses_per_waveform = 10
seconds_between_presses = 3
waveform_count = 5

def send_and_wait(key, prefix):
    port.write(key.encode())
    deadline = time.time() + 15
    while time.time() < deadline:
        line = port.readline().decode(errors="replace").rstrip()
        if line.startswith(prefix):
            return line
    return None

deadline = time.time() + 15
while time.time() < deadline:
    if port.readline().decode(errors="replace").startswith("full_refresh"):
        break
for waveform in range(1, waveform_count + 1):
    print(f"W{waveform}: clean full refresh", flush=True)
    send_and_wait(str(waveform), "full_refresh")
    time.sleep(seconds_between_presses)
    for press in range(1, presses_per_waveform + 1):
        line = send_and_wait("r", "partial")
        print(f"W{waveform} #{press}  {line}", flush=True)
        time.sleep(seconds_between_presses)
print("done: back to W1, clean", flush=True)
send_and_wait("1", "full_refresh")
