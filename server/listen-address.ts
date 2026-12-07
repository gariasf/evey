import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";

export function listenAddress(
  setting: string | undefined,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
  readRouteTable = () => readFileSync("/proc/net/route", "utf8"),
): string {
  if (setting === undefined || setting === "localhost" || isIP(setting)) {
    return setting ?? "localhost";
  }
  const interfaceName =
    setting === "default-route" ? defaultRouteInterface(readRouteTable()) : setting;
  const address = interfaces[interfaceName]?.find((entry) => entry.family === "IPv4")?.address;
  if (address === undefined) throw new Error(`No IPv4 address on ${interfaceName}`);
  return address;
}

function defaultRouteInterface(routeTable: string) {
  const defaultRoutes = routeTable
    .split("\n")
    .slice(1)
    .map((line) => line.split("\t"))
    .map(([interfaceName, destination, , , , , metric, mask]) => ({
      interfaceName,
      metric: Number(metric),
      isDefault: destination === "00000000" && mask === "00000000",
    }))
    .filter((route) => route.isDefault)
    .sort((first, second) => first.metric - second.metric);
  if (defaultRoutes.length === 0) throw new Error("No default route");
  return defaultRoutes[0].interfaceName;
}
