import assert from "node:assert/strict";
import type { NetworkInterfaceInfo } from "node:os";
import { test } from "node:test";
import { listenAddress } from "./listen-address.ts";

const entry = (address: string, family: "IPv4" | "IPv6"): NetworkInterfaceInfo =>
  ({ address, family }) as NetworkInterfaceInfo;

const interfaces = {
  lo: [entry("127.0.0.1", "IPv4")],
  enp1s0: [entry("fe80::1", "IPv6"), entry("192.168.1.20", "IPv4")],
  tailscale0: [entry("100.101.102.103", "IPv4")],
  wlan0: [entry("192.168.1.21", "IPv4")],
};

const routeTable = `Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT
docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0
wlan0\t00000000\t0101A8C0\t0003\t0\t0\t600\t00000000\t0\t0\t0
enp1s0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0
enp1s0\t0001A8C0\t00000000\t0001\t0\t0\t100\t00FFFFFF\t0\t0\t0
`;

const resolve = (setting: string | undefined) =>
  listenAddress(setting, interfaces, () => routeTable);

test("an unset address listens on localhost, and a literal address is kept", () => {
  assert.equal(resolve(undefined), "localhost");
  assert.equal(resolve("localhost"), "localhost");
  assert.equal(resolve("10.0.0.5"), "10.0.0.5");
  assert.equal(resolve("::1"), "::1");
});

test("an interface name listens on that interface's IPv4 address", () => {
  assert.equal(resolve("tailscale0"), "100.101.102.103");
  assert.equal(resolve("enp1s0"), "192.168.1.20");
});

test("default-route listens on the IPv4 address of the lowest-metric default route's interface", () => {
  assert.equal(resolve("default-route"), "192.168.1.20");
});

test("an interface that is not up yet fails, so the container restarts and tries again", () => {
  assert.throws(() => resolve("wg0"), /No IPv4 address on wg0/);
  assert.throws(
    () => listenAddress("default-route", interfaces, () => routeTable.split("\n")[0]),
    /No default route/,
  );
});
